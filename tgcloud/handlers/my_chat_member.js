// handlers/my_chat_member.js: Lightweight archive supergroup auto-link/unlink handler.
import { api } from 'sdk';
import { OWNER_ID, WEB_URL } from '../lib/core/config.js';
import { isOwner } from '../lib/core/auth.js';
import { escapeHtml, formatRtlHtml, ltrToken } from '../lib/core/format.js';
import { ico } from '../lib/core/icons.js';
import { deleteSettings, getSetting, setSettings } from '../lib/data/settings.js';

export default async function (update, ctx) {
  const { chat, from, new_chat_member: newMember } = update || {};
  if (!chat || !newMember) return;

  if (!isOwner(from?.id)) {
    if (chat.type === 'group' || chat.type === 'supergroup') {
      await api.leaveChat({ chat_id: chat.id }).catch(() => {});
    }
    return;
  }

  if ((chat.type === 'supergroup' || chat.type === 'group') && newMember.status === 'administrator') {
    const isForum = Boolean(chat.is_forum);
    const canManageTopics = Boolean(newMember.can_manage_topics);

    await setSettings({
      log_group_id: String(chat.id),
      log_group_title: chat.title || 'سوپرگروه پایش',
    });

    await Promise.allSettled([
      api.sendMessage({
        chat_id: chat.id,
        text: formatRtlHtml(
          `${ico.group} <b>سوپرگروه آرشیو مرکزی متصل شد</b>\n\n` +
          `${ico.pin} <b>حالت تاپیک‌ها:</b> ${isForum ? `${ico.check} فعال` : `${ico.alert} غیرفعال`}\n` +
          `${ico.shield} <b>دسترسی مدیریت تاپیک:</b> ${canManageTopics ? `${ico.check} فعال` : `${ico.alert} نیازمند فعال‌سازی`}`
        ),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      }),
      api.sendMessage({
        chat_id: OWNER_ID,
        text: formatRtlHtml(
          `${ico.group} <b>سوپرگروه آرشیو با موفقیت ثبت شد</b>\n\n` +
          `${ico.bullet} <b>عنوان گروه:</b> ${escapeHtml(chat.title || 'سوپرگروه آرشیو')}\n` +
          `${ico.bullet} <b>شناسه گروه:</b> <code>${ltrToken(chat.id)}</code>`
        ),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: {
          inline_keyboard: [[{ text: '🗂️ مدیریت گروه و ۸ تاپیک در وب', web_app: { url: `${WEB_URL}?tab=system` } }]],
        },
      }),
    ]);
    return;
  }

  if (newMember.status === 'left' || newMember.status === 'kicked') {
    const currentGroupId = await getSetting('log_group_id', '');
    if (currentGroupId && currentGroupId === String(chat.id)) {
      await deleteSettings(['log_group_id', 'log_group_title']);
      await api.sendMessage({
        chat_id: OWNER_ID,
        text: formatRtlHtml(
          `${ico.alert} <b>اتصال سوپرگروه آرشیو قطع شد</b>\n\n` +
          `${ico.bullet} <b>گروه:</b> ${escapeHtml(chat.title || 'نامشخص')}`
        ),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      }).catch(() => {});
    }
  }
}
