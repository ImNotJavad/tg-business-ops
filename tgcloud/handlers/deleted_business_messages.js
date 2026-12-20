// handlers/deleted_business_messages.js: Idempotent, coalesced deletion & Anti-Wipe handler.
import { db, InputFile } from 'sdk';
import { eq, and, inArray, sql } from 'sdk/db';
import { businessMessages, customerProfiles } from '../schema.js';
import { OWNER_ID } from '../lib/core/config.js';
import {
  escapeHtml,
  formatBytes,
  formatLogParticipant,
  formatPlainName,
  formatPvLink,
  getMediaIcon,
  getMediaLabelFa,
  ltrToken,
  parseJsonArray,
  stripLegacyFromName,
} from '../lib/core/format.js';
import { formatDateTimeCompact } from '../lib/core/time.js';
import { ico } from '../lib/core/icons.js';
import { cacheAdd } from '../lib/data/cache.js';
import { getSettingsMap } from '../lib/data/settings.js';
import { isOwnedConnection } from '../lib/data/connections.js';
import { bumpDailyStats } from '../lib/data/stats.js';
import { getLogRenderPrefs, recordActivity, sendMediaToGroupCategory, sendToGroupCategory } from '../lib/telegram/forum.js';
import { mirrorEventToOffSite } from '../lib/telegram/offsite.js';
import { trackCustomerProfile } from '../lib/domain/identity.js';
import { checkPendingReminders } from '../lib/domain/reminders.js';
import { generateCustomerHtmlExport } from '../lib/export/htmlReport.js';

function chunkArray(arr, size = 400) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export default async function (deleted, ctx) {
  if (!deleted || !deleted.chat || deleted.chat.id == null || !Array.isArray(deleted.message_ids) || !deleted.message_ids.length) {
    return;
  }

  const updateId = ctx?.update?.update_id;
  if (updateId != null) {
    const firstSeen = await cacheAdd(`upd:del:${updateId}`, 1, 300);
    if (!firstSeen) return;
  }

  const { business_connection_id: connectionId, chat, message_ids: rawMessageIds } = deleted;
  if (!connectionId) return;

  const owned = await isOwnedConnection(connectionId);
  if (!owned) return;

  const customerId = chat.id;
  if (OWNER_ID > 0 && Number(customerId) === OWNER_ID) return;

  const messageIds = [...new Set(rawMessageIds.map(Number).filter(Number.isFinite))];
  if (!messageIds.length) return;

  const [existingProfile, settings] = await Promise.all([
    db.select().from(customerProfiles).where(eq(customerProfiles.chatId, customerId)).get(),
    getSettingsMap(),
  ]);
  if (existingProfile && existingProfile.isIgnored) return;

  // Fetch matching stored rows first (chunked to stay safely under SQLite variable limit)
  const foundChunks = await Promise.all(
    chunkArray(messageIds, 400).map(chunk =>
      db.select({
        id: businessMessages.id,
        messageId: businessMessages.messageId,
        fromId: businessMessages.fromId,
        fromName: businessMessages.fromName,
        text: businessMessages.text,
        caption: businessMessages.caption,
        mediaType: businessMessages.mediaType,
        fileId: businessMessages.fileId,
        backupFileId: businessMessages.backupFileId,
        backupMsgId: businessMessages.backupMsgId,
        fileName: businessMessages.fileName,
        mimeType: businessMessages.mimeType,
        fileSize: businessMessages.fileSize,
        isProtectedOrTimed: businessMessages.isProtectedOrTimed,
        isDeleted: businessMessages.isDeleted,
        date: businessMessages.date,
      })
        .from(businessMessages)
        .where(and(eq(businessMessages.chatId, customerId), inArray(businessMessages.messageId, chunk)))
        .all()
    )
  );
  const foundRows = foundChunks.flat();
  const newlyDeletedRows = foundRows.filter(r => !r.isDeleted);
  const effectiveDeletedDelta = newlyDeletedRows.length > 0
    ? newlyDeletedRows.length
    : (foundRows.length === 0 ? messageIds.length : 0);

  const now = Math.floor(Date.now() / 1000);
  const panicMode = settings.panic_mode_active === 'true';
  const antiWipeEnabled = panicMode || settings.anti_wipe_enabled !== 'false';
  const parsedCount = parseInt(settings.anti_wipe_count || '5', 10);
  const baseAntiWipeCount = Number.isFinite(parsedCount) && parsedCount > 0 ? parsedCount : 5;
  const antiWipeCount = panicMode ? Math.min(baseAntiWipeCount, 2) : baseAntiWipeCount;
  const parsedWindow = parseInt(settings.anti_wipe_window_sec || '60', 10);
  const antiWipeWindowSec = Number.isFinite(parsedWindow) && parsedWindow > 0 ? parsedWindow : 60;

  const rawTs = parseJsonArray(existingProfile?.recentDeleteTimestamps);
  const windowThreshold = now - antiWipeWindowSec;
  const deleteTimestamps = rawTs.filter(ts => Number(ts) >= windowThreshold);
  for (let i = 0; i < messageIds.length; i++) deleteTimestamps.push(now);

  const isMassWipe = (messageIds.length >= antiWipeCount) || (deleteTimestamps.length >= antiWipeCount);
  const userShieldEnabled = existingProfile?.antiWipeShield !== false;
  const isAntiWipeTriggered = antiWipeEnabled && userShieldEnabled && isMassWipe;
  const shouldAutoVip = isAntiWipeTriggered && (panicMode || settings.anti_wipe_auto_vip === 'true');

  // Coalesce counter bump, sliding window timestamps & auto-VIP into ONE atomic UPDATE
  const profile = await trackCustomerProfile(
    null,
    chat,
    connectionId,
    { deleted: effectiveDeletedDelta },
    existingProfile,
    {
      extraProfileSet: {
        recentDeleteTimestamps: deleteTimestamps.slice(-50),
        ...(shouldAutoVip ? { isVip: true, retentionDays: 0 } : {}),
      },
    }
  );
  if (!profile || profile.isIgnored) return;

  // Mark newly deleted rows in SQLite (chunked)
  if (newlyDeletedRows.length > 0) {
    await Promise.all(
      chunkArray(newlyDeletedRows.map(r => r.id), 400).map(idChunk =>
        db.update(businessMessages)
          .set({ isDeleted: true, deletedAt: sql`(unixepoch())` })
          .where(inArray(businessMessages.id, idChunk))
          .run()
      )
    );
  }

  const prefs = await getLogRenderPrefs();
  const customerLink = formatPvLink(profile || chat, { showId: prefs.showNumericId, fallbackId: customerId });
  const customerPlain = formatPlainName(profile || chat);

  if (isAntiWipeTriggered) {
    const mediaItems = foundRows.filter(m => m.mediaType !== 'text' && (m.backupFileId || m.fileId));
    const wipedTextLines = foundRows
      .filter(m => m.caption || m.text)
      .slice(0, 8)
      .map(m => `${ico.bullet} <code>${ltrToken(`#${m.messageId}`)}</code> · ${escapeHtml((m.caption || m.text || '').slice(0, 60))}`)
      .join('\n');

    const alertText =
      `${ico.shield} <b>هشدار سپر ضدحذف رگباری</b> · <b>${messageIds.length} پیام</b>\n\n` +
      `${ico.user} <b>مخاطب:</b> ${customerLink}\n` +
      `${ico.timer} <b>بازه زمانی:</b> ${antiWipeWindowSec} ثانیه\n` +
      `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(now, { jalali: prefs.jalali })}\n\n` +
      (wipedTextLines ? `<b>نمونه پیام‌های حذف‌شده:</b>\n${wipedTextLines}\n\n` : '') +
      `${ico.vip} <i>پرونده به حالت حفاظت ویژه ارتقا یافت و پشتیبان کامل چت به همراه رسانه‌ها ذخیره شد.</i>`;

    await Promise.allSettled([
      effectiveDeletedDelta > 0 ? bumpDailyStats({ deleted: effectiveDeletedDelta }) : Promise.resolve(),
      recordActivity('security', `سپر ضدحذف رگباری فعال شد: ${messageIds.length} پیام در گفتگوی ${customerPlain} حذف شد.`, {
        customerId,
        messageCount: messageIds.length,
        windowSec: antiWipeWindowSec,
      }),
      sendToGroupCategory('notifications', alertText, { quickActionsChatId: customerId }),
      generateCustomerHtmlExport(customerId, 0).then(async (htmlBytes) => {
        const htmlFile = new InputFile(htmlBytes, `AntiWipe_Snapshot_${customerId}_${Date.now()}.html`, { type: 'text/html;charset=utf-8' });
        await sendToGroupCategory(
          'backups',
          `${ico.folder} <b>نسخه پشتیبان فوری پیش از حذف رگباری</b>\n${ico.user} <b>مخاطب:</b> ${customerLink}`,
          { document: htmlFile, quickActionsChatId: customerId }
        );
      }),
      mirrorEventToOffSite('anti_wipe_alert', alertText),
      ...mediaItems.slice(0, 12).map(m =>
        sendMediaToGroupCategory('deleted', {
          mediaType: m.mediaType,
          fileId: m.fileId,
          backupFileId: m.backupFileId,
          backupMsgId: m.backupMsgId,
          fileName: m.fileName,
          mimeType: m.mimeType,
          fileSize: m.fileSize,
          quickActionsChatId: customerId,
          headerHtml:
            `${ico.flame} <b>رسانه بازیابی‌شده از حذف رگباری</b>\n` +
            `${ico.user} <b>مخاطب:</b> ${customerLink} · <code>${ltrToken(`#${m.messageId}`)}</code>`,
        })
      ),
      checkPendingReminders(),
    ]);
    return;
  }

  // Standard deleted messages notification
  const foundMap = new Map(foundRows.map(r => [Number(r.messageId), r]));
  const deliveries = messageIds.map(async (msgId) => {
    try {
      const found = foundMap.get(Number(msgId));
      if (found) {
        const fromEntity = found.fromId != null
          ? { id: found.fromId, firstName: stripLegacyFromName(found.fromName, '') || undefined }
          : null;
        const participantLine = formatLogParticipant(fromEntity, chat, {
          profile,
          fromId: found.fromId,
          chatId: customerId,
          showId: prefs.showNumericId,
        });
        const contentText = found.caption || found.text || '(بدون متن)';
        const mediaLabel = `${getMediaIcon(found.mediaType)} ${getMediaLabelFa(found.mediaType)}`;
        const sizeInfo = found.fileSize ? ` · ${ltrToken(formatBytes(found.fileSize))}` : '';
        const timedTag = found.isProtectedOrTimed ? ' · زمان‌دار' : '';
        const vaultInfo = found.backupFileId
          ? `\n${ico.shield} <b>گاوصندوق:</b> نسخه امن ذخیره شده است${found.backupMsgId ? ` (<code>${ltrToken(`#${found.backupMsgId}`)}</code>)` : ''}`
          : '';

        const alertHeader =
          `${ico.del} <b>پیام حذف‌شده بازیابی شد</b>\n\n` +
          `${participantLine}\n` +
          `${ico.folder} <b>نوع پیام:</b> ${mediaLabel}${timedTag}${sizeInfo} · <code>${ltrToken(`#${msgId}`)}</code>\n` +
          `${ico.clock} <b>زمان ارسال:</b> ${formatDateTimeCompact(found.date, { jalali: prefs.jalali })}` +
          `${vaultInfo}\n\n` +
          `<blockquote expandable>${escapeHtml(contentText)}</blockquote>`;

        if (found.fileId || found.backupFileId) {
          await sendMediaToGroupCategory('deleted', {
            mediaType: found.mediaType,
            fileId: found.fileId,
            backupFileId: found.backupFileId,
            backupMsgId: found.backupMsgId,
            fileName: found.fileName,
            mimeType: found.mimeType,
            fileSize: found.fileSize,
            headerHtml: alertHeader,
            quickActionsChatId: customerId,
          });
        } else {
          await sendToGroupCategory('deleted', alertHeader, { quickActionsChatId: customerId });
        }
      } else {
        const fallbackText =
          `${ico.del} <b>حذف پیام خارج از آرشیو</b>\n\n` +
          `${ico.inbox} <b>مخاطب:</b> ${customerLink} · <code>${ltrToken(`#${msgId}`)}</code>\n` +
          `${ico.clock} <b>زمان حذف:</b> ${formatDateTimeCompact(now, { jalali: prefs.jalali })}\n\n` +
          `<blockquote expandable>متن این پیام در دیتابیس ثبت نشده بود (ارسال پیش از اتصال ربات یا پاکسازی پیش از دریافت).</blockquote>`;
        await sendToGroupCategory('deleted', fallbackText, { quickActionsChatId: customerId });
      }
    } catch (err) {
      console.error(`Error processing deleted message ${msgId}:`, err);
    }
  });

  await Promise.allSettled([
    effectiveDeletedDelta > 0 ? bumpDailyStats({ deleted: effectiveDeletedDelta }) : Promise.resolve(),
    ...deliveries,
    checkPendingReminders(),
  ]);
}
