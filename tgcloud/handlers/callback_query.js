// handlers/callback_query.js: Owner-only Glass Inline callbacks (Hub, Connections, FAQ, Reminders, Media Vault, Secretary Media).
import { api, db } from 'sdk';
import { eq, sql } from 'sdk/db';
import { businessMessages, businessConnections, customerProfiles, faqRules } from '../schema.js';
import { OWNER_ID, WEB_URL } from '../lib/core/config.js';
import {
  buildDmQuickKeyboard,
  buildGroupQuickKeyboard,
  formatPvLink,
  formatRtlHtml,
  getMediaIcon,
  getMediaLabelFa,
  ltrToken,
} from '../lib/core/format.js';
import { formatDateTimeCompact } from '../lib/core/time.js';
import { ico, cleanInlineKeyboard } from '../lib/core/icons.js';
import { getSetting, getSettingsMap, setSetting, setSettings } from '../lib/data/settings.js';
import {
  deleteBusinessConnectionRecord,
  pruneDisabledBusinessConnections,
  updateBusinessConnectionState,
  verifyBusinessConnectionsLive,
} from '../lib/data/connections.js';
import { extractTargetPayload } from '../lib/telegram/media.js';
import { sendDirectBusinessReply, sendSmartMessage, sendStoredMediaToTarget } from '../lib/telegram/sender.js';
import { recordActivity } from '../lib/telegram/forum.js';
import {
  renderBotControlHub,
  renderConnectionsPanel,
  renderHealthCheckPanel,
  renderQuickModulesPanel,
  renderUserMediaGallery,
  renderUserPanel,
} from '../lib/telegram/panels.js';
import { addCustomerReminder, dismissCustomerReminder, snoozeCustomerReminder } from '../lib/domain/reminders.js';
import { executePanicLockdown, resolvePanicLockdown } from '../lib/domain/panic.js';
import { generateExecutiveBriefing } from '../lib/domain/housekeeping.js';
import { createPvBackupPackage } from '../lib/export/htmlReport.js';

export default async function (input, ctx) {
  const cq = input?.callback_query || input;
  if (!cq || !cq.id) return;

  const senderId = cq.from?.id;
  if (!senderId || OWNER_ID <= 0 || Number(senderId) !== OWNER_ID) {
    await api.answerCallbackQuery({
      callback_query_id: cq.id,
      text: 'دسترسی غیرمجاز',
      show_alert: false,
    }).catch(() => {});
    return;
  }

  const data = String(cq.data || '').trim();
  const msgChatId = cq.message?.chat?.id;
  const msgId = cq.message?.message_id;

  const answer = async (text, showAlert = false) => {
    await api.answerCallbackQuery({
      callback_query_id: cq.id,
      text,
      show_alert: showAlert,
    }).catch(() => {});
  };

  // 0. Quick Inline Actions from Supergroup Log Cards (never fails BUTTON_TYPE_INVALID)
  if (data.startsWith('grp_dossier:')) {
    const targetUid = Number(data.split(':')[1]);
    if (!Number.isSafeInteger(targetUid) || targetUid <= 0) {
      await answer('شناسه مخاطب نامعتبر است.');
      return;
    }
    const panel = await renderUserPanel(targetUid);
    await api.sendMessage({
      chat_id: OWNER_ID,
      text: panel.textHtml,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: panel.keyboard,
    }).catch(() => {});
    await answer('پرونده مخاطب به پی‌وی شما ارسال شد ✅');
    return;
  }

  if (data.startsWith('grp_vip:') || data.startsWith('grp_mute:')) {
    const [kind, uidStr] = data.split(':');
    const targetUid = Number(uidStr);
    const prof = await db.select({
      chatId: customerProfiles.chatId,
      isVip: customerProfiles.isVip,
      isIgnored: customerProfiles.isIgnored,
    }).from(customerProfiles).where(eq(customerProfiles.chatId, targetUid)).get();
    if (!prof) {
      await answer('پرونده مخاطب یافت نشد.', true);
      return;
    }
    let nextVip = Boolean(prof.isVip);
    let nextIgnored = Boolean(prof.isIgnored);
    if (kind === 'grp_vip') {
      nextVip = !prof.isVip;
      await db.update(customerProfiles).set({ isVip: nextVip }).where(eq(customerProfiles.chatId, targetUid)).run();
      await answer(nextVip ? 'مخاطب به لیست VIP اضافه شد ⭐' : 'وضعیت VIP مخاطب لغو شد', true);
    } else {
      nextIgnored = !prof.isIgnored;
      await db.update(customerProfiles).set({ isIgnored: nextIgnored }).where(eq(customerProfiles.chatId, targetUid)).run();
      await answer(nextIgnored ? 'مخاطب بی‌صدا شد 🔕' : 'پایش مخاطب دوباره فعال شد 🔔', true);
    }
    if (msgChatId && msgId) {
      await getSetting('custom_button_icons', 'true');
      const nextState = { isVip: nextVip, isIgnored: nextIgnored };
      const updatedKb = cq.message?.chat?.type === 'private'
        ? buildDmQuickKeyboard(targetUid, nextState)
        : buildGroupQuickKeyboard(targetUid, nextState);
      if (updatedKb) {
        await api.editMessageReplyMarkup({ chat_id: msgChatId, message_id: msgId, reply_markup: updatedKb }).catch(() => {});
      }
    }
    return;
  }

  // 1. Live Alert Action: 1-Click FAQ Proposal Send (ask mode)
  if (data.startsWith('faq_send:')) {
    const [, targetChatIdStr, ruleIdStr] = data.split(':');
    const targetChatId = Number(targetChatIdStr);
    const ruleId = Number(ruleIdStr);

    const [rule, prof] = await Promise.all([
      db.select({
        id: faqRules.id,
        replyText: faqRules.replyText,
        mediaType: faqRules.mediaType,
        fileId: faqRules.fileId,
      }).from(faqRules).where(eq(faqRules.id, ruleId)).get(),
      db.select({ connectionId: customerProfiles.connectionId })
        .from(customerProfiles)
        .where(eq(customerProfiles.chatId, targetChatId))
        .get(),
    ]);

    if (rule && prof?.connectionId) {
      try {
        await sendDirectBusinessReply(prof.connectionId, targetChatId, {
          text: rule.replyText,
          caption: rule.replyText,
          mediaType: rule.mediaType || 'text',
          fileId: rule.fileId || null,
        });
        await getSetting('custom_button_icons', 'true');
        await Promise.allSettled([
          db.update(faqRules).set({ usageCount: sql`COALESCE(${faqRules.usageCount}, 0) + 1` }).where(eq(faqRules.id, rule.id)).run(),
          answer('پاسخ آماده با موفقیت به مخاطب ارسال شد ✅', true),
          msgChatId && msgId
            ? api.editMessageReplyMarkup({
                chat_id: msgChatId,
                message_id: msgId,
                reply_markup: cleanInlineKeyboard({
                  inline_keyboard: [[
                    cq.message?.chat?.type === 'private'
                      ? { text: '🖥️ مشاهده پرونده در وب', web_app: { url: `${WEB_URL}?tab=ledger&chatId=${targetChatId}` } }
                      : { text: '📋 پرونده در پی‌وی', callback_data: `grp_dossier:${targetChatId}` },
                  ]],
                }),
              })
            : Promise.resolve(),
        ]);
      } catch (err) {
        await answer(`خطا در ارسال: ${err.message}`, true);
      }
    } else {
      await answer('ارسال انجام نشد: اتصال بیزینس فعال یافت نشد.', true);
    }
    return;
  }

  // 2. CRM Reminder Done
  if (data.startsWith('u_rem_done:')) {
    const remId = Number(data.replace('u_rem_done:', '').trim());
    if (remId) {
      await dismissCustomerReminder(remId);
      await answer('یادآور پیگیری انجام و بسته شد ✅', true);
      if (msgChatId && msgId) {
        await api.editMessageReplyMarkup({ chat_id: msgChatId, message_id: msgId, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      }
    } else {
      await answer('شناسه یادآور نامعتبر است.');
    }
    return;
  }

  // 3. CRM Reminder Snooze
  if (data.startsWith('u_rem_snooze:')) {
    const parts = data.split(':');
    const remId = Number(parts[1]);
    const secStr = parts[2] || '3600';
    let sec = secStr === 'tomorrow' ? 86400 : parseInt(secStr, 10);
    if (Number.isNaN(sec) || sec < 60) sec = 3600;

    if (remId) {
      await snoozeCustomerReminder(remId, sec);
      const label = sec >= 86400 ? '۲۴ ساعت' : `${Math.round(sec / 60)} دقیقه`;
      await answer(`یادآور به مدت ${label} به تعویق افتاد ⏰`, true);
      if (msgChatId && msgId) {
        await api.editMessageReplyMarkup({ chat_id: msgChatId, message_id: msgId, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      }
    } else {
      await answer('شناسه یادآور نامعتبر است.');
    }
    return;
  }

  // 4. Media Gallery
  if (data === 'media_close') {
    if (msgChatId && msgId) await api.deleteMessage({ chat_id: msgChatId, message_id: msgId }).catch(() => {});
    await answer('گالری بسته شد.');
    return;
  }

  if (data.startsWith('media_page:')) {
    const [, chatIdStr, pageStr] = data.split(':');
    const page = Math.max(1, Number(pageStr) || 1);
    const { textHtml, keyboard } = await renderUserMediaGallery(Number(chatIdStr), page);
    if (msgChatId && msgId) {
      await api.editMessageText({
        chat_id: msgChatId,
        message_id: msgId,
        text: textHtml,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: keyboard,
      }).catch(async (editErr) => {
        if (/message is not modified/i.test(editErr?.message || '')) return;
        await sendSmartMessage(msgChatId, textHtml, null, null).catch(() => {});
        await api.editMessageReplyMarkup({ chat_id: msgChatId, message_id: msgId, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      });
    }
    await answer();
    return;
  }

  if (data.startsWith('media_show:')) {
    const rowId = Number(data.split(':')[1]);
    const row = await db.select({
      id: businessMessages.id,
      chatId: businessMessages.chatId,
      messageId: businessMessages.messageId,
      mediaType: businessMessages.mediaType,
      fileId: businessMessages.fileId,
      backupFileId: businessMessages.backupFileId,
      backupMsgId: businessMessages.backupMsgId,
      fileName: businessMessages.fileName,
      mimeType: businessMessages.mimeType,
      fileSize: businessMessages.fileSize,
      date: businessMessages.date,
    }).from(businessMessages).where(eq(businessMessages.id, rowId)).get();
    if (!row) {
      await answer('رسانه یافت نشد', true);
      return;
    }
    await answer('در حال ارسال رسانه...');
    try {
      const prof = await db.select({
        chatId: customerProfiles.chatId,
        firstName: customerProfiles.firstName,
        lastName: customerProfiles.lastName,
        username: customerProfiles.username,
      }).from(customerProfiles).where(eq(customerProfiles.chatId, row.chatId)).get();
      const contactLink = formatPvLink(prof || { chatId: row.chatId }, { fallbackId: row.chatId });
      await sendStoredMediaToTarget({
        chatId: msgChatId || OWNER_ID,
        mediaType: row.mediaType,
        fileId: row.fileId,
        backupFileId: row.backupFileId,
        backupMsgId: row.backupMsgId,
        fileName: row.fileName,
        mimeType: row.mimeType,
        fileSize: row.fileSize,
        headerHtml:
          `${ico.flame} <b>رسانه گاوصندوق</b>\n\n` +
          `${ico.user} <b>مخاطب:</b> ${contactLink}\n` +
          `${ico.folder} <b>نوع:</b> ${getMediaIcon(row.mediaType)} ${getMediaLabelFa(row.mediaType)} · <code>${ltrToken(`#${row.messageId}`)}</code>\n` +
          `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(row.date)}`,
      });
    } catch (showErr) {
      await answer(`خطا در ارسال: ${showErr.message}`, true);
    }
    return;
  }

  // 5. Business Connections Management
  if (
    data === 'conn_refresh' ||
    data === 'conn_verify' ||
    data === 'conn_prune' ||
    data.startsWith('conn_primary:') ||
    data.startsWith('conn_toggle:') ||
    data.startsWith('conn_del:')
  ) {
    let verifyResults = null;
    let feedback = 'به‌روزرسانی شد.';
    if (data === 'conn_verify') {
      verifyResults = await verifyBusinessConnectionsLive();
      feedback = `بررسی زنده: ${verifyResults.activeCount} فعال، ${verifyResults.disabledCount} غیرفعال/منقضی`;
    } else if (data === 'conn_prune') {
      const removed = await pruneDisabledBusinessConnections();
      feedback = removed > 0 ? `${removed} اتصال غیرفعال حذف شد.` : 'اتصال غیرفعالی وجود نداشت.';
    } else if (data.startsWith('conn_primary:')) {
      const updated = await updateBusinessConnectionState(Number(data.split(':')[1]), { setPrimary: true });
      feedback = updated ? 'به‌عنوان اتصال پیش‌فرض تنظیم شد ⭐' : 'اتصال یافت نشد';
    } else if (data.startsWith('conn_toggle:')) {
      const id = Number(data.split(':')[1]);
      const row = await db.select({ isEnabled: businessConnections.isEnabled }).from(businessConnections).where(eq(businessConnections.id, id)).get();
      if (row) {
        await updateBusinessConnectionState(id, { isEnabled: !row.isEnabled });
        feedback = !row.isEnabled ? 'اتصال فعال شد ✅' : 'اتصال غیرفعال شد ⏸';
      } else {
        feedback = 'اتصال یافت نشد';
      }
    } else if (data.startsWith('conn_del:')) {
      const removed = await deleteBusinessConnectionRecord(Number(data.split(':')[1]), true);
      feedback = removed ? 'اتصال حذف شد 🗑' : 'اتصال یافت نشد';
    }

    const panel = await renderConnectionsPanel(verifyResults);
    await answer(feedback, data === 'conn_verify' || data === 'conn_prune');
    if (msgChatId && msgId) {
      await api.editMessageText({
        chat_id: msgChatId,
        message_id: msgId,
        text: panel.textHtml,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: panel.keyboard,
      }).catch(async (editErr) => {
        if (/message is not modified/i.test(editErr?.message || '')) return;
        await sendSmartMessage(msgChatId, panel.textHtml, null, null).catch(() => {});
      });
    }
    return;
  }

  // 5b. Quick Modules Sub-Panel & Health Check
  if (data === 'bot_panel:quick' || data.startsWith('bot_quick:')) {
    let feedback = 'تنظیمات بارگذاری شد.';
    if (data.startsWith('bot_quick:')) {
      const key = data.split(':')[1];
      const cur = await getSettingsMap();
      if (key === 'vault') {
        const next = cur.auto_vault_all_timed === 'false';
        await setSetting('auto_vault_all_timed', next ? 'true' : 'false');
        feedback = next ? 'گاوصندوق خودکار روشن شد 🔒' : 'گاوصندوق خودکار خاموش شد 🔓';
      } else if (key === 'reactions') {
        const next = cur.reaction_logger_enabled === 'false';
        await setSetting('reaction_logger_enabled', next ? 'true' : 'false');
        feedback = next ? 'ثبت واکنش‌ها روشن شد ❤️' : 'ثبت واکنش‌ها خاموش شد';
      } else if (key === 'radar') {
        const next = cur.threat_radar_enabled === 'false';
        await setSetting('threat_radar_enabled', next ? 'true' : 'false');
        feedback = next ? 'رادار تهدیدات روشن شد 🛡' : 'رادار تهدیدات خاموش شد';
      } else if (key === 'jalali') {
        const next = cur.bot_calendar_jalali === 'false';
        await setSetting('bot_calendar_jalali', next ? 'true' : 'false');
        feedback = next ? 'تقویم پیام‌ها شمسی شد 📅' : 'تقویم پیام‌ها میلادی شد 🌍';
      } else if (key === 'buttons') {
        const next = cur.log_inline_buttons === 'false';
        await setSetting('log_inline_buttons', next ? 'true' : 'false');
        feedback = next ? 'دکمه‌های سریع زیر کارت گروه فعال شد' : 'دکمه‌های سریع زیر کارت گروه مخفی شد';
      } else if (key === 'showid') {
        const next = cur.log_show_numeric_id !== 'true';
        await setSetting('log_show_numeric_id', next ? 'true' : 'false');
        feedback = next ? 'نمایش شناسه عددی در گروه فعال شد' : 'شناسه عددی در گروه مخفی شد (فقط لینک پی‌وی)';
      } else if (key === 'delivery') {
        const order = ['group_prefer', 'direct_only', 'both'];
        const normalizedCur = cur.delivery_mode === 'dm_only' ? 'direct_only' : (cur.delivery_mode || 'group_prefer');
        const curIdx = order.indexOf(normalizedCur);
        const nextMode = order[(curIdx + 1) % order.length];
        await setSetting('delivery_mode', nextMode);
        feedback = 'مسیر ارسال گزارش‌ها تغییر کرد 📨';
      }
    }
    await answer(feedback);
    const qp = await renderQuickModulesPanel();
    if (msgChatId && msgId) {
      await api.editMessageText({
        chat_id: msgChatId,
        message_id: msgId,
        text: qp.textHtml,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: qp.keyboard,
      }).catch(() => {});
    }
    return;
  }

  if (data === 'bot_panel:health') {
    await answer('در حال بررسی سلامت اتصال و سوپرگروه...');
    const hp = await renderHealthCheckPanel();
    if (msgChatId && msgId) {
      await api.editMessageText({
        chat_id: msgChatId,
        message_id: msgId,
        text: hp.textHtml,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: hp.keyboard,
      }).catch(() => {});
    }
    return;
  }

  // 6. Glass Control Hub, Quick Toggles (including REAL Panic Lockdown!), Customer Card & Secretary Media
  if (data === 'bot_panel:home' || data === 'bot_panel:stats' || data.startsWith('bot_toggle:')) {
    let feedback = 'وضعیت به‌روزرسانی شد.';
    if (data.startsWith('bot_toggle:')) {
      const targetKey = data.split(':')[1];
      const curSettings = await getSettingsMap();
      if (targetKey === 'secretary') {
        const next = curSettings.auto_reply_enabled !== 'true';
        await setSetting('auto_reply_enabled', next ? 'true' : 'false');
        await recordActivity('secretary_update', `تغییر وضعیت منشی از دکمه شیشه‌ای ربات: ${next ? 'روشن' : 'خاموش'}`);
        feedback = next ? 'منشی خودکار روشن شد 🤖' : 'منشی خودکار خاموش شد ⏸';
      } else if (targetKey === 'dnd') {
        const nowSec = Math.floor(Date.now() / 1000);
        const turnOff = (Number(curSettings.dnd_until || 0) || 0) > nowSec;
        await setSetting('dnd_until', turnOff ? '0' : String(nowSec + 3600));
        await recordActivity('update', turnOff ? 'خاموشی DND از دکمه ربات' : 'فعال‌سازی DND یک‌ساعته از دکمه ربات');
        feedback = turnOff ? 'حالت سکوت (DND) خاموش شد 🔔' : 'حالت سکوت (DND) برای ۱ ساعت فعال شد 🌙';
      } else if (targetKey === 'antiwipe') {
        const next = curSettings.anti_wipe_enabled === 'false';
        await setSetting('anti_wipe_enabled', next ? 'true' : 'false');
        await recordActivity('security', `تغییر وضعیت سپر ضدحذف از دکمه ربات: ${next ? 'روشن' : 'خاموش'}`);
        feedback = next ? 'سپر ضدحذف فعال شد 🛡️' : 'سپر ضدحذف خاموش شد ⚠️';
      } else if (targetKey === 'panic') {
        const next = curSettings.panic_mode_active !== 'true';
        if (next) {
          await executePanicLockdown();
          feedback = 'حالت اضطراری (Lockdown) فعال و مخاطبان حفاظت شدند 🚨';
        } else {
          await resolvePanicLockdown();
          feedback = 'حالت اضطراری غیرفعال و وضعیت قبلی بازگردانی شد ✅';
        }
      }
    }

    await answer(feedback);

    if (data === 'bot_panel:stats') {
      const [briefing] = await Promise.all([
        generateExecutiveBriefing(),
        getSetting('custom_button_icons', 'true'),
      ]);
      const statsKb = cleanInlineKeyboard({
        inline_keyboard: [[
          { text: '🔙 بازگشت به پنل کنترل', callback_data: 'bot_panel:home' },
          { text: '🖥️ داشبورد کامل وب', web_app: { url: `${WEB_URL}?tab=ops` } },
        ]],
      });
      if (msgChatId && msgId) {
        await api.editMessageText({
          chat_id: msgChatId,
          message_id: msgId,
          text: briefing,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          reply_markup: statsKb,
        }).catch(async (editErr) => {
          if (/message is not modified/i.test(editErr?.message || '')) return;
          await sendSmartMessage(msgChatId, briefing, null, null).catch(() => {});
        });
      }
      return;
    }

    const hub = await renderBotControlHub();
    if (msgChatId && msgId) {
      await api.editMessageText({
        chat_id: msgChatId,
        message_id: msgId,
        text: hub.textHtml,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: hub.keyboard,
      }).catch(() => {});
    }
    return;
  }

  if (data.startsWith('bot_cust:')) {
    const [, op, uidStr] = data.split(':');
    const targetUid = Number(uidStr);
    if (op === 'open') {
      await answer();
      const panel = await renderUserPanel(targetUid);
      if (msgChatId && msgId) {
        await api.editMessageText({
          chat_id: msgChatId,
          message_id: msgId,
          text: panel.textHtml,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          reply_markup: panel.keyboard,
        }).catch(() => {});
      }
      return;
    }

    const prof = await db.select({
      chatId: customerProfiles.chatId,
      isVip: customerProfiles.isVip,
      isIgnored: customerProfiles.isIgnored,
      mirrorMode: customerProfiles.mirrorMode,
    }).from(customerProfiles).where(eq(customerProfiles.chatId, targetUid)).get();
    if (!prof) {
      await answer('مخاطب یافت نشد', true);
      return;
    }

    if (op === 'backup') {
      await answer('در حال ساخت و ارسال بسته پشتیبان چت...', false);
      try {
        const pkg = await createPvBackupPackage(targetUid, 0);
        await api.sendMessage({
          chat_id: msgChatId || OWNER_ID,
          text: formatRtlHtml(`${ico.check} بسته پشتیبان چت مخاطب (<b>${pkg.total}</b> پیام) با موفقیت صادر شد.`),
          parse_mode: 'HTML',
        }).catch(() => {});
      } catch (bkErr) {
        await api.sendMessage({
          chat_id: msgChatId || OWNER_ID,
          text: formatRtlHtml(`${ico.alert} خطا در صدور بسته پشتیبان چت: ${bkErr?.message || 'نامشخص'}`),
          parse_mode: 'HTML',
        }).catch(() => {});
      }
      return;
    }

    if (op === 'rem1h') {
      const remindAt = Math.floor(Date.now() / 1000) + 3600;
      await addCustomerReminder(targetUid, OWNER_ID, remindAt, 'پیگیری سریع مخاطب (ثبت‌شده از کارت ربات)');
      await answer('یادآور پیگیری برای ۱ ساعت دیگر ثبت شد ⏰', true);
      return;
    }

    let feedback = 'به‌روزرسانی شد ✅';
    if (op === 'vip') {
      const next = !prof.isVip;
      await db.update(customerProfiles).set({ isVip: next }).where(eq(customerProfiles.chatId, targetUid)).run();
      feedback = next ? 'VIP فعال شد ⭐' : 'VIP لغو شد';
    } else if (op === 'mute') {
      const next = !prof.isIgnored;
      await db.update(customerProfiles).set({ isIgnored: next }).where(eq(customerProfiles.chatId, targetUid)).run();
      feedback = next ? 'مخاطب بی‌صدا شد 🔕' : 'پایش مخاطب فعال شد 🔔';
    } else if (op === 'mirror') {
      const next = !prof.mirrorMode;
      await db.update(customerProfiles).set({ mirrorMode: next }).where(eq(customerProfiles.chatId, targetUid)).run();
      feedback = next ? 'حالت آینه‌ای روشن شد 🪞' : 'حالت آینه‌ای خاموش شد';
    }
    await answer(feedback);
    const panel = await renderUserPanel(targetUid);
    if (msgChatId && msgId) {
      await api.editMessageText({
        chat_id: msgChatId,
        message_id: msgId,
        text: panel.textHtml,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: panel.keyboard,
      }).catch(() => {});
    }
    return;
  }

  if (data === 'sec_setmedia' || data === 'sec_clearmedia') {
    if (data === 'sec_clearmedia') {
      await setSettings({ auto_reply_media_type: 'text', auto_reply_file_id: '' });
      await answer('رسانه منشی پاک شد (بازگشت به متن) ✅', true);
      if (msgChatId && msgId) {
        await getSetting('custom_button_icons', 'true');
        await api.editMessageText({
          chat_id: msgChatId,
          message_id: msgId,
          text: formatRtlHtml(`${ico.check} پاسخ رسانه‌ای منشی غیرفعال شد و به پیام متنی بازگشت.`),
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          reply_markup: cleanInlineKeyboard({
            inline_keyboard: [[{ text: '🖥️ تنظیمات منشی در وب', web_app: { url: `${WEB_URL}?tab=secretary` } }]],
          }),
        }).catch(() => {});
      }
      return;
    }

    const payload = extractTargetPayload({ reply_to_message: cq.message?.reply_to_message });
    if (!payload.hasMedia || !payload.fileId) {
      await answer('پیام رسانه‌ای مبدا در دسترس نیست. رسانه را در پنل وب یا دوباره بفرستید.', true);
      return;
    }
    const labelFa = getMediaLabelFa(payload.mediaType);
    await setSettings({ auto_reply_media_type: payload.mediaType, auto_reply_file_id: payload.fileId });
    await recordActivity('secretary_update', `تنظیم رسانه منشی (${labelFa}) از دکمه شیشه‌ای ربات`);
    await answer(`پاسخ رسانه‌ای منشی (${labelFa}) ذخیره شد ✅`, true);
    if (msgChatId && msgId) {
      await getSetting('custom_button_icons', 'true');
      await api.editMessageText({
        chat_id: msgChatId,
        message_id: msgId,
        text: formatRtlHtml(`${ico.check} <b>پاسخ خودکار منشی روی این ${labelFa} تنظیم شد.</b>`),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: cleanInlineKeyboard({
          inline_keyboard: [
            [{ text: '🗑️ حذف رسانه و بازگشت به متن', callback_data: 'sec_clearmedia' }],
            [{ text: '🖥️ باز کردن منشی در وب', web_app: { url: `${WEB_URL}?tab=secretary` } }],
          ],
        }),
      }).catch(() => {});
    }
    return;
  }

  await answer('این گزینه دیگر فعال نیست. برای مدیریت کامل از پنل وب استفاده کنید.');
}
