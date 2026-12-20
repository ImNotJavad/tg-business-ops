// handlers/business_message.js: Thin, high-speed orchestrator for incoming/outgoing Telegram Business messages.
import { db, api } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { businessMessages, savedMacros, faqRules, customerProfiles } from '../schema.js';
import { OWNER_ID, WEB_URL } from '../lib/core/config.js';
import {
  escapeHtml,
  formatLogParticipant,
  formatPlainName,
  formatPvLink,
  getMediaIcon,
  getMediaLabelFa,
  ltrToken,
  parseJsonArray,
} from '../lib/core/format.js';
import { formatDateTimeCompact } from '../lib/core/time.js';
import { ico, cleanInlineKeyboard } from '../lib/core/icons.js';
import { cacheAdd } from '../lib/data/cache.js';
import { getSetting, getSettingsMap } from '../lib/data/settings.js';
import { isOwnedConnection } from '../lib/data/connections.js';
import { getEnabledFaqRulesCached, getEnabledMacrosCached, matchKeywords } from '../lib/data/rules.js';
import { bumpDailyStats } from '../lib/data/stats.js';
import { isTimedOrProtectedMedia, parseMediaInfo } from '../lib/telegram/media.js';
import { sendDirectBusinessReply } from '../lib/telegram/sender.js';
import { vaultProtectedMedia } from '../lib/telegram/vault.js';
import { getCategoryTopicId, getLinkedGroup, getLogRenderPrefs, recordActivity, sendMediaToGroupCategory, sendToGroupCategory } from '../lib/telegram/forum.js';
import { trackCustomerProfile } from '../lib/domain/identity.js';
import { isSecretaryScheduleActive } from '../lib/domain/secretary.js';
import { analyzeMessageThreats, checkSpamFlood } from '../lib/domain/threats.js';
import { runThrottledSweeps } from '../lib/domain/housekeeping.js';

export default async function (message, ctx) {
  if (!message || !message.chat || message.message_id == null) return;

  // 1. Webhook idempotency: skip duplicate Telegram retries cleanly
  const updateId = ctx?.update?.update_id;
  if (updateId != null) {
    const firstSeen = await cacheAdd(`upd:bm:${updateId}`, 1, 300);
    if (!firstSeen) return;
  }

  const connectionId = message.business_connection_id;
  if (!connectionId) return;

  // 2. Cached ownership verification (zero SQLite roundtrip on warm cache)
  const owned = await isOwnedConnection(connectionId);
  if (!owned) return;

  const from = message.from;
  const chat = message.chat;
  const text = message.text || '';
  const isFromOwner = Boolean(OWNER_ID > 0 && from && Number(from.id) === OWNER_ID);
  const customerId = (!isFromOwner && from?.id) ? from.id : chat.id;

  // 3. Owner reply timed-media hunter + opt-in bang macros (default disabled)
  if (isFromOwner) {
    if (message.reply_to_message && isTimedOrProtectedMedia(message.reply_to_message)) {
      const replyMsg = message.reply_to_message;
      try {
        const replyMedia = parseMediaInfo(replyMsg);
        const existingReply = await db.select({
          id: businessMessages.id,
          backupFileId: businessMessages.backupFileId,
        })
          .from(businessMessages)
          .where(and(eq(businessMessages.chatId, chat.id), eq(businessMessages.messageId, replyMsg.message_id)))
          .get();

        if (!existingReply?.backupFileId && replyMedia.fileId) {
          const [group, notifThreadId] = await Promise.all([getLinkedGroup(), getCategoryTopicId('notifications')]);
          const vaultTarget = group ? group.groupId : OWNER_ID;
          const vaulted = vaultTarget ? await vaultProtectedMedia(replyMsg, replyMedia, vaultTarget, notifThreadId) : null;
          if (vaulted) {
            if (existingReply) {
              await db.update(businessMessages)
                .set({ backupFileId: vaulted.backupFileId, backupMsgId: vaulted.backupMsgId, isProtectedOrTimed: true })
                .where(eq(businessMessages.id, existingReply.id))
                .run();
            } else {
              await db.insert(businessMessages).values({
                connectionId,
                chatId: chat.id,
                chatType: chat.type || 'private',
                messageId: replyMsg.message_id,
                fromId: replyMsg.from ? replyMsg.from.id : null,
                fromName: formatPlainName(replyMsg.from),
                text: replyMedia.text,
                caption: replyMedia.caption,
                mediaType: replyMedia.mediaType,
                fileId: replyMedia.fileId,
                fileUniqueId: replyMedia.fileUniqueId,
                backupFileId: vaulted.backupFileId,
                backupMsgId: vaulted.backupMsgId,
                fileName: replyMedia.fileName,
                mimeType: replyMedia.mimeType,
                fileSize: replyMedia.fileSize,
                isProtectedOrTimed: true,
                extraMeta: replyMedia.extraMeta,
                date: replyMsg.date || Math.floor(Date.now() / 1000),
              }).onConflictDoNothing().run();
            }

            const replyPrefs = await getLogRenderPrefs();
            const replyPart = formatLogParticipant(replyMsg.from, chat, { showId: replyPrefs.showNumericId });
            const replyMediaLabel = `${getMediaIcon(replyMedia.mediaType)} ${getMediaLabelFa(replyMedia.mediaType)}`;
            await Promise.allSettled([
              trackCustomerProfile(replyMsg.from, chat, connectionId, { timedMedia: 1 }),
              bumpDailyStats({ vaulted: 1 }),
              sendToGroupCategory(
                'notifications',
                `${ico.flame} <b>شکار رسانه زمان‌دار با ریپلای</b>\n\n` +
                `${replyPart}\n` +
                `${ico.folder} <b>نوع رسانه:</b> ${replyMediaLabel} · <code>${ltrToken(`#${replyMsg.message_id}`)}</code>\n` +
                `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(replyMsg.date || Math.floor(Date.now() / 1000), { jalali: replyPrefs.jalali })}\n\n` +
                `<i>رسانه زمان‌دار از روی پاسخ شما شناسایی و در گاوصندوق ذخیره شد.</i>`,
                { quickActionsChatId: chat.id }
              ),
            ]);
          }
        }
      } catch (repErr) {
        console.warn('Error handling timed media on owner reply:', repErr.message);
      }
    }

    if (text.trimStart().startsWith('!') && (await getSetting('bang_macros_enabled', 'false')) === 'true') {
      const macros = await getEnabledMacrosCached();
      for (const m of macros) {
        if (text.trim() === m.trigger || text.startsWith(`${m.trigger} `)) {
          try {
            if (m.mediaType && m.mediaType !== 'text' && m.fileId) {
              await api.deleteBusinessMessages({ business_connection_id: connectionId, message_ids: [message.message_id] }).catch(() => {});
              await sendDirectBusinessReply(connectionId, chat.id, {
                text: m.content,
                caption: m.content,
                mediaType: m.mediaType,
                fileId: m.fileId,
              });
            } else {
              const newText = text.replace(m.trigger, m.content);
              await api.editMessageText({
                business_connection_id: connectionId,
                chat_id: chat.id,
                message_id: message.message_id,
                text: newText,
                parse_mode: 'HTML',
              }).catch(() => api.editMessageText({
                business_connection_id: connectionId,
                chat_id: chat.id,
                message_id: message.message_id,
                text: newText,
              }));
            }
            await db.update(savedMacros)
              .set({ usageCount: sql`COALESCE(${savedMacros.usageCount}, 0) + 1` })
              .where(eq(savedMacros.id, m.id))
              .run()
              .catch(() => {});
            return;
          } catch (editErr) {
            console.warn('Failed expanding macro:', editErr.message);
          }
        }
      }
    }
  }

  // 4. Privacy check + load settings in parallel BEFORE persisting or vaulting
  const [preProfile, settings] = await Promise.all([
    db.select().from(customerProfiles).where(eq(customerProfiles.chatId, customerId)).get(),
    getSettingsMap(),
  ]);
  if (preProfile && preProfile.isIgnored) {
    return;
  }

  const mediaInfo = parseMediaInfo(message);
  const senderPlain = formatPlainName(from);
  const panicMode = settings.panic_mode_active === 'true';
  const renderPrefs = await getLogRenderPrefs();

  // 5. CRITICAL PATH FIRST: Eager vaulting of timed/protected media BEFORE any slow identity fetch
  let backupFileId = null;
  let backupMsgId = null;
  let isVaulted = false;
  const isTimed = mediaInfo.isProtectedOrTimed || isTimedOrProtectedMedia(message);
  const shouldVaultTimed = isTimed && (panicMode || settings.auto_vault_all_timed !== 'false');

  if (mediaInfo.fileId && shouldVaultTimed) {
    const [group, backupsThreadId] = await Promise.all([getLinkedGroup(), getCategoryTopicId('backups')]);
    const vaultTarget = group ? group.groupId : OWNER_ID;
    const vaulted = vaultTarget ? await vaultProtectedMedia(message, mediaInfo, vaultTarget, backupsThreadId) : null;
    if (vaulted) {
      backupFileId = vaulted.backupFileId;
      backupMsgId = vaulted.backupMsgId;
      isVaulted = true;
    }
  }

  // 6. Persist message FIRST so insertedNewMessage is authoritative before bumping counters
  let insertedNewMessage = true;
  try {
    const insRes = await db.insert(businessMessages)
      .values({
        connectionId,
        chatId: chat.id,
        chatType: chat?.type || 'private',
        messageId: message.message_id,
        fromId: from ? from.id : null,
        fromName: senderPlain,
        text: mediaInfo.text,
        caption: mediaInfo.caption,
        mediaType: mediaInfo.mediaType,
        fileId: mediaInfo.fileId,
        fileUniqueId: mediaInfo.fileUniqueId,
        backupFileId,
        backupMsgId,
        fileName: mediaInfo.fileName,
        mimeType: mediaInfo.mimeType,
        fileSize: mediaInfo.fileSize,
        isProtectedOrTimed: mediaInfo.isProtectedOrTimed || isVaulted,
        extraMeta: mediaInfo.extraMeta,
        date: message.date,
      })
      .onConflictDoNothing()
      .run();
    if (insRes && insRes.rowsAffected === 0) {
      insertedNewMessage = false;
    }
  } catch (err) {
    console.error(`Failed to store business message ${message.message_id}:`, err);
  }

  // 7. Update customer profile & identity (coalescing messages + timedMedia increments accurately)
  const profileStats = {
    messages: insertedNewMessage ? 1 : 0,
    timedMedia: isVaulted ? 1 : 0,
  };
  const profile = await trackCustomerProfile(from, chat, connectionId, profileStats, preProfile);
  if (profile && profile.isIgnored) {
    return;
  }

  const participantLine = formatLogParticipant(from, chat, {
    profile,
    showId: renderPrefs.showNumericId,
  });
  const mediaLabelFa = `${getMediaIcon(mediaInfo.mediaType)} ${getMediaLabelFa(mediaInfo.mediaType)}`;

  // 8. Run all post-persistence tasks concurrently and AWAIT completion before isolate finishes
  const tasks = [];

  if (insertedNewMessage || isVaulted) {
    tasks.push(bumpDailyStats({
      messages: insertedNewMessage ? 1 : 0,
      vaulted: isVaulted ? 1 : 0,
      bytes: insertedNewMessage ? (mediaInfo.fileSize || 0) : 0,
    }));
  }

  if (isVaulted) {
    const vaultAlert =
      `${ico.flame} <b>شکار خودکار رسانه زمان‌دار</b>\n\n` +
      `${participantLine}\n` +
      `${ico.folder} <b>نوع رسانه:</b> ${mediaLabelFa} · <code>${ltrToken(`#${message.message_id}`)}</code>\n` +
      `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(message.date, { jalali: renderPrefs.jalali })}\n` +
      `${ico.shield} <b>گاوصندوق:</b> در تاپیک پشتیبان‌ها ذخیره شد (<code>${ltrToken(`#${backupMsgId}`)}</code>)` +
      (mediaInfo.caption ? `\n\n<blockquote expandable>${escapeHtml(mediaInfo.caption)}</blockquote>` : '');
    tasks.push(sendToGroupCategory('notifications', vaultAlert, { quickActionsChatId: customerId }));
  }

  // Auto-capture unindexed replied-to message
  if (message.reply_to_message?.message_id) {
    const parentMsg = message.reply_to_message;
    tasks.push((async () => {
      try {
        const existingParent = await db.select({ id: businessMessages.id })
          .from(businessMessages)
          .where(and(eq(businessMessages.chatId, chat.id), eq(businessMessages.messageId, parentMsg.message_id)))
          .get();
        if (existingParent) return;

        const parentMedia = parseMediaInfo(parentMsg);
        let parentBackupFileId = null;
        let parentBackupMsgId = null;
        if (parentMedia.fileId && (parentMedia.isProtectedOrTimed || isTimedOrProtectedMedia(parentMsg))) {
          const [group, backupsThreadId] = await Promise.all([getLinkedGroup(), getCategoryTopicId('backups')]);
          const vaultTarget = group ? group.groupId : OWNER_ID;
          const vaulted = vaultTarget ? await vaultProtectedMedia(parentMsg, parentMedia, vaultTarget, backupsThreadId) : null;
          if (vaulted) {
            parentBackupFileId = vaulted.backupFileId;
            parentBackupMsgId = vaulted.backupMsgId;
          }
        }
        await db.insert(businessMessages).values({
          connectionId,
          chatId: chat.id,
          chatType: chat?.type || 'private',
          messageId: parentMsg.message_id,
          fromId: parentMsg.from ? parentMsg.from.id : null,
          fromName: formatPlainName(parentMsg.from),
          text: parentMedia.text,
          caption: parentMedia.caption,
          mediaType: parentMedia.mediaType,
          fileId: parentMedia.fileId,
          fileUniqueId: parentMedia.fileUniqueId,
          backupFileId: parentBackupFileId,
          backupMsgId: parentBackupMsgId,
          fileName: parentMedia.fileName,
          mimeType: parentMedia.mimeType,
          fileSize: parentMedia.fileSize,
          isProtectedOrTimed: parentMedia.isProtectedOrTimed || Boolean(parentBackupFileId),
          extraMeta: parentMedia.extraMeta,
          date: parentMsg.date || Math.floor(Date.now() / 1000),
        }).onConflictDoNothing().run();
      } catch (parentErr) {
        console.warn('Auto-capture replied-to message failed:', parentErr.message);
      }
    })());
  }

  // Incoming customer automation: Spam radar (cache-backed), Secretary, FAQ (cached), Threat radar (zero-SSRF)
  const tagsToAdd = new Set();
  if (!isFromOwner && from) {
    const now = Math.floor(Date.now() / 1000);
    const dndActive = panicMode || now < (Number(settings.dnd_until || 0) || 0);
    const threatEnabled = settings.threat_radar_enabled !== 'false';

    if (threatEnabled) {
      // C0. Cache-backed incoming spam flood radar (0 SQLite ops unless flood triggers!)
      tasks.push((async () => {
        const flood = await checkSpamFlood(chat.id, mediaInfo.text || mediaInfo.caption || '');
        if (flood.triggered) {
          tagsToAdd.add('اسپم');
          const spamAlert =
            `${ico.warning} <b>هشدار رادار اسپم ورودی</b>\n\n` +
            `${participantLine}\n` +
            `${ico.stats} <b>شدت:</b> <b>${flood.count} پیام تکراری</b> در یک دقیقه\n` +
            `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(now, { jalali: renderPrefs.jalali })}\n` +
            `${ico.shield} <i>برچسب «اسپم» به‌صورت خودکار روی پرونده ثبت شد.</i>`;
          await sendToGroupCategory('notifications', spamAlert, { quickActionsChatId: customerId });
        }
      })());

      // C1. Pure zero-network link & attachment threat analysis
      const threatRes = analyzeMessageThreats(message, mediaInfo);
      if (threatRes.isThreat) {
        tagsToAdd.add('مشکوک');
        for (const t of threatRes.threats) {
          const msgDate = message.date || now;
          const threatAlert =
            `${ico.alert} <b>هشدار رادار امنیتی</b> · ${escapeHtml(t.title)}\n\n` +
            `${participantLine}\n` +
            `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(msgDate, { jalali: renderPrefs.jalali })}\n\n` +
            `<blockquote expandable>${t.details}</blockquote>\n` +
            `${ico.shield} <i>رویداد ثبت شد و برچسب «مشکوک» به پرونده مخاطب اضافه گردید.</i>`;
          tasks.push(sendToGroupCategory('notifications', threatAlert, { quickActionsChatId: customerId }));
          tasks.push(recordActivity('security', `رادار تهدیدات: ${t.title} در پیام #${message.message_id} از ${senderPlain}`));
        }
      }
    }

    // A. Out-of-Office Secretary (paused in DND or Panic Mode)
    if (settings.auto_reply_enabled === 'true' && !dndActive) {
      const bypassVip = settings.auto_reply_bypass_vip !== 'false';
      const isVipCustomer = Boolean(profile?.isVip);
      if (!bypassVip || !isVipCustomer) {
        const cooldownRaw = parseInt(settings.auto_reply_cooldown_min || '60', 10);
        const cooldownSec = Math.max(1, Number.isFinite(cooldownRaw) ? cooldownRaw : 60) * 60;
        const lastReply = profile?.lastAutoReplyAt || 0;
        if (isSecretaryScheduleActive(settings) && (now - lastReply >= cooldownSec)) {
          tasks.push((async () => {
            try {
              const replyText = settings.auto_reply_text || 'سلام! پیام شما دریافت شد. در اسرع وقت پاسخگوی شما خواهم بود.';
              await sendDirectBusinessReply(connectionId, chat.id, {
                text: replyText,
                caption: replyText,
                mediaType: settings.auto_reply_media_type || 'text',
                fileId: settings.auto_reply_file_id || null,
              });
              await db.update(customerProfiles).set({ lastAutoReplyAt: now }).where(eq(customerProfiles.chatId, customerId)).run();
            } catch (autoErr) {
              console.warn('Failed sending auto-reply:', autoErr.message);
            }
          })());
        }
      }
    }

    // B. FAQ Rules Assistant (cached, longest keyword first)
    const textToCheck = `${mediaInfo.text || ''} ${mediaInfo.caption || ''}`.toLowerCase();
    if (textToCheck.trim()) {
      tasks.push((async () => {
        const rules = await getEnabledFaqRulesCached();
        for (const rule of rules) {
          if (!textToCheck.includes(String(rule.keyword || '').toLowerCase())) continue;
          if (rule.mode === 'auto' && !dndActive) {
            try {
              await sendDirectBusinessReply(connectionId, chat.id, {
                text: rule.replyText,
                caption: rule.replyText,
                mediaType: rule.mediaType || 'text',
                fileId: rule.fileId || null,
              });
              await db.update(faqRules)
                .set({ usageCount: sql`COALESCE(${faqRules.usageCount}, 0) + 1` })
                .where(eq(faqRules.id, rule.id))
                .run();
            } catch (faqAutoErr) {
              console.warn('Failed sending auto FAQ reply:', faqAutoErr.message);
            }
          } else if (rule.mode === 'ask') {
            const mediaBadge = (rule.mediaType && rule.mediaType !== 'text')
              ? ` · ${getMediaLabelFa(rule.mediaType)}`
              : '';
            const proposalText =
              `${ico.help} <b>پیشنهاد پاسخ هوشمند</b>\n\n` +
              `${participantLine}\n` +
              `${ico.pin} <b>کلیدواژه:</b> <code>${escapeHtml(rule.keyword)}</code>${mediaBadge}\n\n` +
              `<blockquote expandable>${escapeHtml(rule.replyText || `[${getMediaLabelFa(rule.mediaType)}]`)}</blockquote>`;
            const keyboard = cleanInlineKeyboard({
              inline_keyboard: [[
                { text: '✅ ارسال پاسخ', callback_data: `faq_send:${chat.id}:${rule.id}` },
                { text: '📋 پرونده در پی‌وی', callback_data: `grp_dossier:${chat.id}` },
              ]],
            });
            await sendToGroupCategory('activity', proposalText, { reply_markup: keyboard });
          }
          break;
        }
      })());
    }
  }

  // Keyword Watchlist Radar (cached!)
  const rawMatchText = message.text ? mediaInfo.text : (mediaInfo.caption || '');
  if (rawMatchText) {
    tasks.push((async () => {
      const matchedWords = await matchKeywords(rawMatchText);
      if (matchedWords.length > 0) {
        const msgDate = message.date || Math.floor(Date.now() / 1000);
        const keywordAlert =
          `${ico.search} <b>رادار کلمات دیده‌بان</b>\n\n` +
          `${participantLine}\n` +
          `${ico.pin} <b>کلمات شناسایی‌شده:</b> ${matchedWords.map(w => `<code>${escapeHtml(w)}</code>`).join('، ')}\n` +
          `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(msgDate, { jalali: renderPrefs.jalali })}\n\n` +
          `<blockquote expandable>${escapeHtml(rawMatchText)}</blockquote>`;
        await sendToGroupCategory('notifications', keywordAlert, { quickActionsChatId: customerId });
      }
    })());
  }

  // Mirror Mode (VIP or explicit mirrorMode)
  if (profile && (profile.mirrorMode || profile.isVip)) {
    const custLink = formatPvLink(profile, { showId: renderPrefs.showNumericId, fallbackId: customerId });
    const mirrorHead = isFromOwner
      ? `${ico.send} <b>شما</b> ← ${custLink}`
      : `${ico.inbox} ${custLink}`;
    const mirrorHeader =
      `${mirrorHead}\n` +
      `${escapeHtml(mediaInfo.caption || mediaInfo.text || `[${getMediaLabelFa(mediaInfo.mediaType)}]`)}`;

    if (mediaInfo.fileId && mediaInfo.mediaType !== 'text') {
      tasks.push(sendMediaToGroupCategory('activity', {
        mediaType: mediaInfo.mediaType,
        fileId: mediaInfo.fileId,
        backupFileId,
        backupMsgId,
        fileName: mediaInfo.fileName,
        mimeType: mediaInfo.mimeType,
        fileSize: mediaInfo.fileSize,
        headerHtml: mirrorHeader,
      }));
    } else {
      tasks.push(sendToGroupCategory('activity', mirrorHeader));
    }
  }

  // Distributed cross-isolate throttled sweeps (never storms on cold start)
  tasks.push(runThrottledSweeps(true));

  await Promise.allSettled(tasks);

  // Coalesce any security/spam auto-tags into ONE single profile update
  if (profile && tagsToAdd.size > 0) {
    const curTags = parseJsonArray(profile.tags);
    let changed = false;
    for (const tag of tagsToAdd) {
      if (!curTags.includes(tag)) {
        curTags.push(tag);
        changed = true;
      }
    }
    if (changed) {
      await db.update(customerProfiles)
        .set({ tags: curTags })
        .where(eq(customerProfiles.chatId, profile.chatId))
        .run()
        .catch(() => {});
    }
  }
}
