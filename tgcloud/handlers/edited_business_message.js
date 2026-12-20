// handlers/edited_business_message.js: Idempotent edited business message archival & diff reporter.
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { businessMessages, messageEdits, customerProfiles } from '../schema.js';
import { OWNER_ID } from '../lib/core/config.js';
import {
  escapeHtml,
  formatLogParticipant,
  formatPlainName,
  getMediaIcon,
  getMediaLabelFa,
  ltrToken,
} from '../lib/core/format.js';
import { formatDateTimeCompact } from '../lib/core/time.js';
import { ico } from '../lib/core/icons.js';
import { cacheAdd } from '../lib/data/cache.js';
import { getSetting } from '../lib/data/settings.js';
import { isOwnedConnection } from '../lib/data/connections.js';
import { matchKeywords } from '../lib/data/rules.js';
import { bumpDailyStats } from '../lib/data/stats.js';
import { isTimedOrProtectedMedia, parseMediaInfo } from '../lib/telegram/media.js';
import { vaultProtectedMedia } from '../lib/telegram/vault.js';
import { getCategoryTopicId, getLinkedGroup, getLogRenderPrefs, sendMediaToGroupCategory, sendToGroupCategory } from '../lib/telegram/forum.js';
import { trackCustomerProfile } from '../lib/domain/identity.js';
import { checkPendingReminders } from '../lib/domain/reminders.js';

export default async function (message, ctx) {
  if (!message || !message.chat || message.message_id == null) return;

  const updateId = ctx?.update?.update_id;
  if (updateId != null) {
    const firstSeen = await cacheAdd(`upd:edit:${updateId}`, 1, 300);
    if (!firstSeen) return;
  }

  const chatId = message.chat.id;
  const messageId = message.message_id;
  const connectionId = message.business_connection_id;
  if (!connectionId) return;

  const owned = await isOwnedConnection(connectionId);
  if (!owned) return;

  const from = message.from;
  const editDate = message.edit_date || Math.floor(Date.now() / 1000);
  const isFromOwner = Boolean(OWNER_ID > 0 && from && Number(from.id) === OWNER_ID);
  const customerId = (!isFromOwner && from?.id) ? from.id : chatId;

  const [preProfile, original, logSelfEdits] = await Promise.all([
    db.select().from(customerProfiles).where(eq(customerProfiles.chatId, customerId)).get(),
    db.select().from(businessMessages).where(and(eq(businessMessages.chatId, chatId), eq(businessMessages.messageId, messageId))).get(),
    isFromOwner ? getSetting('log_owner_self_edits', 'false') : Promise.resolve('true'),
  ]);
  if (preProfile && preProfile.isIgnored) return;

  const newMedia = parseMediaInfo(message);
  const isTimedOrProtected = Boolean(original?.isProtectedOrTimed || newMedia.isProtectedOrTimed || isTimedOrProtectedMedia(message));
  const mediaReplaced = Boolean(original && (original.mediaType !== newMedia.mediaType || (original.fileId && original.fileId !== newMedia.fileId)));

  let backupFileId = mediaReplaced ? null : (original?.backupFileId || null);
  let backupMsgId = mediaReplaced ? null : (original?.backupMsgId || null);

  if (isFromOwner && logSelfEdits !== 'true') {
    if (original) {
      try {
        await db.update(businessMessages)
          .set({
            text: newMedia.text,
            caption: newMedia.caption,
            mediaType: newMedia.mediaType,
            fileId: mediaReplaced ? newMedia.fileId : (newMedia.fileId || original.fileId),
            fileUniqueId: mediaReplaced ? newMedia.fileUniqueId : (newMedia.fileUniqueId || original.fileUniqueId),
            backupFileId,
            backupMsgId,
            fileName: mediaReplaced ? newMedia.fileName : (newMedia.fileName || original.fileName),
            mimeType: mediaReplaced ? newMedia.mimeType : (newMedia.mimeType || original.mimeType),
            fileSize: mediaReplaced ? newMedia.fileSize : (newMedia.fileSize || original.fileSize),
            isProtectedOrTimed: isTimedOrProtected || original.isProtectedOrTimed,
            extraMeta: newMedia.extraMeta,
          })
          .where(eq(businessMessages.id, original.id))
          .run();
      } catch (err) {
        console.error(`Failed to silently sync owner edit for msg ${messageId}:`, err);
      }
    }
    return;
  }

  const oldText = original ? (original.caption || original.text || '(بدون متن)') : '(متن اولیه در دیتابیس ثبت نشده بود)';
  const newText = newMedia.caption || newMedia.text || '(بدون متن)';
  const oldCaption = original?.caption || null;
  const newCaption = newMedia.caption || null;
  const captionChanged = Boolean(original && oldCaption !== newCaption);

  let newlyVaulted = false;

  if (!backupFileId && newMedia.fileId && isTimedOrProtected) {
    const [group, backupsThreadId] = await Promise.all([getLinkedGroup(), getCategoryTopicId('backups')]);
    const vaultTarget = group ? group.groupId : OWNER_ID;
    const vaulted = vaultTarget ? await vaultProtectedMedia(message, newMedia, vaultTarget, backupsThreadId) : null;
    if (vaulted) {
      backupFileId = vaulted.backupFileId;
      backupMsgId = vaulted.backupMsgId;
      newlyVaulted = true;
    }
  }

  const profile = await trackCustomerProfile(
    from,
    message.chat,
    connectionId,
    { edits: 1, timedMedia: newlyVaulted ? 1 : 0 },
    preProfile
  );
  if (profile && profile.isIgnored) return;

  try {
    await db.insert(messageEdits).values({
      chatId,
      messageId,
      userId: from?.id || customerId,
      oldText,
      newText,
      oldCaption,
      newCaption,
      oldFileId: original?.fileId || null,
      newFileId: newMedia.fileId || null,
      mediaType: newMedia.mediaType,
      mediaChanged: mediaReplaced,
      editDate,
    }).run();

    if (original) {
      await db.update(businessMessages)
        .set({
          text: newMedia.text,
          caption: newMedia.caption,
          mediaType: newMedia.mediaType,
          fileId: mediaReplaced ? newMedia.fileId : (newMedia.fileId || original.fileId),
          fileUniqueId: mediaReplaced ? newMedia.fileUniqueId : (newMedia.fileUniqueId || original.fileUniqueId),
          backupFileId: mediaReplaced ? backupFileId : (backupFileId || original.backupFileId),
          backupMsgId: mediaReplaced ? backupMsgId : (backupMsgId || original.backupMsgId),
          fileName: mediaReplaced ? newMedia.fileName : (newMedia.fileName || original.fileName),
          mimeType: mediaReplaced ? newMedia.mimeType : (newMedia.mimeType || original.mimeType),
          fileSize: mediaReplaced ? newMedia.fileSize : (newMedia.fileSize || original.fileSize),
          isProtectedOrTimed: isTimedOrProtected || original.isProtectedOrTimed,
          extraMeta: newMedia.extraMeta,
          editCount: sql`COALESCE(${businessMessages.editCount}, 0) + 1`,
        })
        .where(eq(businessMessages.id, original.id))
        .run();
    } else {
      await db.insert(businessMessages).values({
        connectionId,
        chatId,
        chatType: message.chat?.type || 'private',
        messageId,
        fromId: from ? from.id : null,
        fromName: formatPlainName(from),
        text: newMedia.text,
        caption: newMedia.caption,
        mediaType: newMedia.mediaType,
        fileId: newMedia.fileId,
        fileUniqueId: newMedia.fileUniqueId,
        backupFileId,
        backupMsgId,
        fileName: newMedia.fileName,
        mimeType: newMedia.mimeType,
        fileSize: newMedia.fileSize,
        isProtectedOrTimed: isTimedOrProtected || Boolean(backupFileId),
        editCount: 1,
        extraMeta: newMedia.extraMeta,
        date: message.date || editDate,
      }).onConflictDoNothing().run();
    }
  } catch (err) {
    console.error(`Failed to record message edit for msg ${messageId}:`, err);
  }

  const prefs = await getLogRenderPrefs();
  const participantLine = formatLogParticipant(from, message.chat, {
    profile,
    showId: prefs.showNumericId,
  });
  const mediaLabel = `${getMediaIcon(newMedia.mediaType)} ${getMediaLabelFa(newMedia.mediaType)}`;

  let tag = `${ico.edit} <b>پیام ویرایش شد</b>`;
  if (isTimedOrProtected && captionChanged) tag = `${ico.flame} <b>کپشن رسانه زمان‌دار ویرایش شد</b>`;
  else if (isTimedOrProtected) tag = `${ico.flame} <b>رسانه زمان‌دار ویرایش شد</b>`;
  else if (captionChanged) tag = `${ico.edit} <b>کپشن پیام ویرایش شد</b>`;

  const mediaNote = mediaReplaced ? ` · ${ico.warning} <b>تغییر فایل پیوست</b>` : '';
  const alertHeader =
    `${tag}\n\n` +
    `${participantLine}\n` +
    `${ico.folder} <b>نوع پیام:</b> ${mediaLabel}${mediaNote} · <code>${ltrToken(`#${messageId}`)}</code>\n` +
    `${ico.clock} <b>زمان ویرایش:</b> ${formatDateTimeCompact(editDate, { jalali: prefs.jalali })}\n\n` +
    `🔸 <b>متن قبلی:</b>\n<blockquote expandable>${escapeHtml(oldText)}</blockquote>\n` +
    `🔹 <b>متن جدید:</b>\n<blockquote expandable>${escapeHtml(newText)}</blockquote>`;

  const activeBackupId = mediaReplaced ? backupFileId : (backupFileId || original?.backupFileId);
  const activeBackupMsg = mediaReplaced ? backupMsgId : (backupMsgId || original?.backupMsgId);
  const matchableText = newMedia.caption || message.text || '';

  const deliverReport = async () => {
    if (newMedia.fileId && newMedia.mediaType !== 'text') {
      try {
        await sendMediaToGroupCategory('edited', {
          mediaType: newMedia.mediaType,
          fileId: newMedia.fileId,
          backupFileId: activeBackupId,
          backupMsgId: activeBackupMsg,
          fileName: newMedia.fileName,
          mimeType: newMedia.mimeType,
          fileSize: newMedia.fileSize,
          headerHtml: alertHeader,
          quickActionsChatId: customerId,
        });
      } catch {
        await sendToGroupCategory('edited', alertHeader, { quickActionsChatId: customerId });
      }
    } else {
      await sendToGroupCategory('edited', alertHeader, { quickActionsChatId: customerId });
    }
  };

  const checkWatchlist = async () => {
    if (!matchableText) return;
    const matchedWords = await matchKeywords(matchableText);
    if (matchedWords.length > 0) {
      const keywordAlert =
        `${ico.search} <b>رادار کلمات (پیام ویرایش‌شده)</b>\n\n` +
        `${participantLine}\n` +
        `${ico.pin} <b>کلمات شناسایی‌شده:</b> ${matchedWords.map(w => `<code>${escapeHtml(w)}</code>`).join('، ')}\n` +
        `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(editDate, { jalali: prefs.jalali })}\n\n` +
        `<blockquote expandable>${escapeHtml(matchableText)}</blockquote>`;
      await sendToGroupCategory('notifications', keywordAlert, { quickActionsChatId: customerId });
    }
  };

  await Promise.allSettled([
    bumpDailyStats({ edits: 1, vaulted: newlyVaulted ? 1 : 0 }),
    deliverReport(),
    checkWatchlist(),
    checkPendingReminders(),
  ]);
}
