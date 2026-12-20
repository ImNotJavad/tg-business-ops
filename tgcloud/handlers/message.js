// handlers/message.js: Owner-only pure Button & Glass Inline Hub DM surface (zero text commands).
import { api } from 'sdk';
import { OWNER_ID, WEB_URL } from '../lib/core/config.js';
import { escapeHtml, formatRtlHtml, getMediaLabelFa, ltrToken } from '../lib/core/format.js';
import { ico, cleanInlineKeyboard } from '../lib/core/icons.js';
import { cacheAdd } from '../lib/data/cache.js';
import { getSetting, setSetting, setSettings } from '../lib/data/settings.js';
import { extractTargetPayload } from '../lib/telegram/media.js';
import { CATEGORIES, ensureCategoryTopics, recordActivity } from '../lib/telegram/forum.js';
import { renderBotControlHub, renderConnectionsPanel, renderUserPanel } from '../lib/telegram/panels.js';
import { runThrottledSweeps } from '../lib/domain/housekeeping.js';

const BTN_STATUS_HUB = '📊 کنترل و وضعیت ربات';
const BTN_CONNECTIONS = '🔌 اتصالات بیزینس';

function buildOwnerReplyKeyboard(hasLinkedGroup = false) {
  const groupPickerBtn = {
    text: hasLinkedGroup ? '🔄 تغییر گروه آرشیو' : '🗂️ اتصال سوپرگروه آرشیو',
    request_chat: {
      request_id: 101,
      chat_is_channel: false,
      request_title: true,
      user_administrator_rights: {
        is_anonymous: false,
        can_manage_chat: true,
      },
    },
  };

  const rows = [
    [
      { text: '🖥️ پنل جامع وب', web_app: { url: `${WEB_URL}?tab=ops` } },
      { text: '💬 صندوق چت وب', web_app: { url: `${WEB_URL}?tab=inbox` } },
    ],
    [
      { text: '👥 مشتریان و CRM', web_app: { url: `${WEB_URL}?tab=ledger` } },
      { text: '🗄️ آرشیو و گاوصندوق', web_app: { url: `${WEB_URL}?tab=archive` } },
    ],
    [
      { text: BTN_STATUS_HUB },
      { text: BTN_CONNECTIONS },
      hasLinkedGroup ? groupPickerBtn : { text: '🛡️ بخش مالک', web_app: { url: `${WEB_URL}?tab=owner` } },
    ],
  ];

  if (!hasLinkedGroup) {
    rows.push([groupPickerBtn]);
  }

  return {
    keyboard: rows,
    resize_keyboard: true,
    is_persistent: true,
  };
}

export default async function (input, ctx) {
  const message = input?.message || input;
  if (!message || !message.chat) return;

  const senderId = message.from?.id;
  const chatId = message.chat?.id;
  if (!senderId || OWNER_ID <= 0 || Number(senderId) !== OWNER_ID || message.chat?.type !== 'private') return;

  // Only persist admin_chat_id when it actually changes (avoids redundant SQLite writes)
  const curAdminChat = await getSetting('admin_chat_id', '');
  if (curAdminChat !== String(chatId)) {
    await setSetting('admin_chat_id', String(chatId));
  }

  await runThrottledSweeps(false);

  // 1. Native Group Picker Button Result (message.chat_shared)
  if (message.chat_shared?.chat_id) {
    const targetGroupId = Number(message.chat_shared.chat_id);
    let targetTitle = String(message.chat_shared.title || '').trim() || 'سوپرگروه آرشیو بیزینس';
    try {
      const info = await api.getChat({ chat_id: targetGroupId });
      if (info?.title) targetTitle = info.title;
    } catch {}

    await setSettings({ log_group_id: String(targetGroupId), log_group_title: String(targetTitle) });

    let configuredCount = 0;
    try {
      const res = await ensureCategoryTopics({ verifyExisting: true });
      configuredCount = Object.values(res || {}).filter((r) => r?.isConfigured).length;
    } catch {}

    await recordActivity('system', `اتصال سوپرگروه آرشیو از طریق انتخابگر دکمه‌ای: ${targetTitle} (${targetGroupId})`);

    const topicNote = configuredCount > 0
      ? `\n${ico.check} تاپیک‌های دسته‌بندی آماده شدند (${configuredCount}/${Object.keys(CATEGORIES).length} تاپیک).`
      : `\n${ico.alert} اطمینان حاصل کنید ربات در این گروه ادمین با دسترسی «مدیریت تاپیک‌ها (Manage Topics)» است.`;

    await api.sendMessage({
      chat_id: chatId,
      text: formatRtlHtml(
        `${ico.check} <b>سوپرگروه آرشیو با موفقیت متصل شد</b>\n\n` +
        `${ico.group} <b>عنوان:</b> ${escapeHtml(targetTitle)}\n` +
        `${ico.bullet} <b>شناسه گروه:</b> <code>${ltrToken(targetGroupId)}</code>${topicNote}`
      ),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: cleanInlineKeyboard({
        inline_keyboard: [[{ text: '🖥️ مدیریت گروه و ۸ تاپیک در وب', web_app: { url: `${WEB_URL}?tab=system` } }]],
      }),
    }).catch(() => {});
    return;
  }

  // 2. Forwarded Message from Contact -> Glass User Dossier Card
  const fwdUser = message.forward_origin?.type === 'user'
    ? message.forward_origin.sender_user
    : message.forward_from;

  if (fwdUser?.id) {
    const { textHtml, keyboard } = await renderUserPanel(fwdUser.id);
    await api.sendMessage({
      chat_id: chatId,
      text: textHtml,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard,
    }).catch(() => {});
    return;
  }

  if (message.forward_origin?.type === 'hidden_user') {
    const hiddenName = message.forward_origin.sender_user_name || 'کاربر مخفی';
    await api.sendMessage({
      chat_id: chatId,
      text: formatRtlHtml(
        `${ico.warning} <b>حریم خصوصی فوروارد مخاطب فعال است</b>\n\n` +
        `کاربر <b>${escapeHtml(hiddenName)}</b> نمایش شناسه در فوروارد را بسته است. برای مشاهده پرونده، نام او را در پنل وب جستجو کنید.`
      ),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: cleanInlineKeyboard({
        inline_keyboard: [[{ text: '🖥️ جستجو در CRM وب', web_app: { url: `${WEB_URL}?tab=ledger` } }]],
      }),
    }).catch(() => {});
    return;
  }

  // 3. Direct Media dropped by Owner in DM -> 1-Tap Glass Button to set as Secretary Media
  const directMedia = !message.forward_origin && !message.forward_from
    ? extractTargetPayload({ reply_to_message: message })
    : { hasMedia: false };

  if (directMedia.hasMedia && directMedia.fileId) {
    const mediaLabelFa = getMediaLabelFa(directMedia.mediaType);
    await api.sendMessage({
      chat_id: chatId,
      reply_to_message_id: message.message_id,
      text: formatRtlHtml(
        `${ico.flame} <b>رسانه دریافت شد (${escapeHtml(mediaLabelFa)})</b>\n\n` +
        `با دکمه شیشه‌ای زیر می‌توانید این فایل را به‌عنوان پاسخ رسانه‌ای منشی خودکار ثبت کنید:`
      ),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: cleanInlineKeyboard({
        inline_keyboard: [
          [{ text: '🎙️ ثبت به‌عنوان رسانه منشی خودکار', callback_data: 'sec_setmedia' }],
          [{ text: '🖥️ تنظیمات منشی در وب', web_app: { url: `${WEB_URL}?tab=secretary` } }],
        ],
      }),
    }).catch(() => {});
    return;
  }

  const rawText = String(message.text || message.caption || '').trim();
  const isStart = /^\/start(?:@\w+)?(?:\s|$)/i.test(rawText);

  // 4. Reply-Keyboard Button: Connections Glass Manager
  if (rawText === BTN_CONNECTIONS) {
    const panel = await renderConnectionsPanel();
    await api.sendMessage({
      chat_id: chatId,
      text: panel.textHtml,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: panel.keyboard,
    }).catch(() => {});
    return;
  }

  // 5. /start or Bottom Button / Any Text -> Persistent Reply Buttons + Glass Inline Hub
  if (isStart) {
    const [shouldSyncCmds, linkedGid] = await Promise.all([
      cacheAdd('bot:cmd_menu_synced', 1, 86400),
      getSetting('log_group_id', ''),
    ]);
    if (shouldSyncCmds) {
      await api.setMyCommands({
        commands: [{ command: 'start', description: 'نمایش منوی دکمه‌ای و ورود به پنل وب' }],
      }).catch(() => {});
    }
    const hasLinkedGroup = Boolean(Number(linkedGid));
    await api.sendMessage({
      chat_id: chatId,
      text: formatRtlHtml(`${ico.shield} <b>منوی دکمه‌ای ربات و میانبرهای پنل وب فعال شد.</b>`),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: buildOwnerReplyKeyboard(hasLinkedGroup),
    }).catch(() => {});
  }

  const hub = await renderBotControlHub();
  await api.sendMessage({
    chat_id: chatId,
    text: hub.textHtml,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: hub.keyboard,
  }).catch(() => {});
}
