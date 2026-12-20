// tgcloud/lib/domain/reminders.js: CRM follow-up reminders CRUD and due-reminder dispatcher.
import { db, api } from 'sdk';
import { and, asc, eq, inArray, lte } from 'sdk/db';
import { customerProfiles, customerReminders } from '../../schema.js';
import { OWNER_ID, WEB_URL } from '../core/config.js';
import { escapeHtml, formatPvLink, formatRtlHtml } from '../core/format.js';
import { formatDateTimeCompact } from '../core/time.js';
import { ico, cleanInlineKeyboard } from '../core/icons.js';
import { getSetting } from '../data/settings.js';
import { getLinkedGroup, getLogRenderPrefs, sendToGroupCategory } from '../telegram/forum.js';

export async function addCustomerReminder(chatId, creatorId, remindAt, text) {
  return db.insert(customerReminders)
    .values({
      chatId: Number(chatId),
      creatorId: Number(creatorId || OWNER_ID),
      remindAt: Number(remindAt),
      text: String(text).trim(),
      status: 'pending',
    })
    .run();
}

export async function dismissCustomerReminder(reminderId, chatId = null) {
  const conds = [eq(customerReminders.id, Number(reminderId))];
  if (chatId !== null && chatId !== undefined) {
    conds.push(eq(customerReminders.chatId, Number(chatId)));
  }
  const rows = await db.update(customerReminders)
    .set({ status: 'dismissed' })
    .where(and(...conds))
    .returning({ id: customerReminders.id, chatId: customerReminders.chatId, status: customerReminders.status });
  return rows?.[0] || null;
}

export async function snoozeCustomerReminder(reminderId, seconds, chatId = null) {
  const newTime = Math.floor(Date.now() / 1000) + Number(seconds);
  const conds = [eq(customerReminders.id, Number(reminderId))];
  if (chatId !== null && chatId !== undefined) {
    conds.push(eq(customerReminders.chatId, Number(chatId)));
  }
  const rows = await db.update(customerReminders)
    .set({ remindAt: newTime, status: 'pending' })
    .where(and(...conds))
    .returning({
      id: customerReminders.id,
      chatId: customerReminders.chatId,
      remindAt: customerReminders.remindAt,
      status: customerReminders.status,
    });
  return rows?.[0] || null;
}

export async function checkPendingReminders() {
  const now = Math.floor(Date.now() / 1000);
  const pending = await db.select()
    .from(customerReminders)
    .where(and(eq(customerReminders.status, 'pending'), lte(customerReminders.remindAt, now)))
    .orderBy(asc(customerReminders.remindAt))
    .limit(10)
    .all();
  if (!pending.length) return;

  const group = await getLinkedGroup();
  const uniqueChatIds = [...new Set(pending.map(r => Number(r.chatId)).filter(Number.isFinite))];
  const [profiles, adminChatSetting, prefs] = await Promise.all([
    uniqueChatIds.length
      ? db.select({
          chatId: customerProfiles.chatId,
          firstName: customerProfiles.firstName,
          lastName: customerProfiles.lastName,
          username: customerProfiles.username,
        })
          .from(customerProfiles)
          .where(inArray(customerProfiles.chatId, uniqueChatIds))
          .all()
      : [],
    getSetting('admin_chat_id', String(OWNER_ID)),
    getLogRenderPrefs(),
  ]);
  const profileMap = new Map(profiles.map(p => [Number(p.chatId), p]));
  const adminChat = Number(adminChatSetting) || OWNER_ID;
  const canSendDm = OWNER_ID > 0 && adminChat > 0;
  const canSendGroup = Boolean(group?.groupId && prefs.deliveryMode !== 'direct_only');
  if (!canSendDm && !canSendGroup) return;

  for (const r of pending) {
    try {
      const claimed = await db.update(customerReminders)
        .set({ status: 'fired' })
        .where(and(eq(customerReminders.id, r.id), eq(customerReminders.status, 'pending')))
        .run();
      if (!claimed?.rowsAffected) continue;

      const prof = profileMap.get(Number(r.chatId)) || { chatId: r.chatId };
      const customerLink = formatPvLink(prof, { showId: prefs.showNumericId, fallbackId: r.chatId });
      const reminderText = formatRtlHtml(
        `${ico.clock} <b>یادآور پیگیری مخاطب</b>\n\n` +
        `${ico.user} <b>مخاطب:</b> ${customerLink}\n` +
        `${ico.timer} <b>زمان موعد:</b> ${formatDateTimeCompact(r.remindAt, { jalali: prefs.jalali })}\n\n` +
        `${ico.note} <b>یادداشت پیگیری:</b>\n<blockquote expandable>${escapeHtml(r.text)}</blockquote>`
      );

      const groupKb = cleanInlineKeyboard({
        inline_keyboard: [
          [
            { text: '✅ انجام شد', callback_data: `u_rem_done:${r.id}` },
            { text: '⏰ ۱ ساعت بعد', callback_data: `u_rem_snooze:${r.id}:3600` },
            { text: '📅 فردا', callback_data: `u_rem_snooze:${r.id}:86400` },
          ],
          [{ text: '📋 پرونده در پی‌وی', callback_data: `grp_dossier:${r.chatId}` }],
        ],
      });
      const dmKb = cleanInlineKeyboard({
        inline_keyboard: [
          [
            { text: '✅ انجام شد', callback_data: `u_rem_done:${r.id}` },
            { text: '⏰ ۱ ساعت بعد', callback_data: `u_rem_snooze:${r.id}:3600` },
            { text: '📅 فردا', callback_data: `u_rem_snooze:${r.id}:86400` },
          ],
          [{ text: '🖥️ باز کردن پرونده در وب', web_app: { url: `${WEB_URL}?tab=ledger&chatId=${r.chatId}` } }],
        ],
      });

      const deliveries = [];
      if (canSendDm) {
        deliveries.push(
          api.sendMessage({
            chat_id: adminChat,
            text: reminderText,
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: dmKb,
          }).catch(() => null)
        );
      }
      if (canSendGroup) {
        deliveries.push(
          sendToGroupCategory('notifications', reminderText, { reply_markup: groupKb }).catch(() => null)
        );
      }

      const results = await Promise.all(deliveries);
      if (!results.some(Boolean)) {
        await db.update(customerReminders)
          .set({ status: 'pending' })
          .where(and(eq(customerReminders.id, r.id), eq(customerReminders.status, 'fired')))
          .run();
      }
    } catch (err) {
      console.warn('Error firing reminder:', err.message);
      await db.update(customerReminders)
        .set({ status: 'pending' })
        .where(and(eq(customerReminders.id, r.id), eq(customerReminders.status, 'fired')))
        .run()
        .catch(() => {});
    }
  }
}
