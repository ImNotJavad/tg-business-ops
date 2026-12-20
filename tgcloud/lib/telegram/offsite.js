// tgcloud/lib/telegram/offsite.js: Secondary off-site backup mirror via sdk/fetch.
import { fetch, FormData, InputFile } from 'sdk';
import { escapeHtml, formatRtlHtml, truncateHtmlSafe } from '../core/format.js';
import { SECRET_MASK } from '../core/config.js';
import { getSettingsMap } from '../data/settings.js';

const OFFSITE_EVENT_LABELS = {
  timed_media_captured: 'شکار رسانه زمان‌دار',
  deleted_message: 'بازیابی پیام حذف‌شده',
  anti_wipe_alert: 'هشدار سپر ضدحذف',
  full_backup: 'بک‌آپ کامل دیتابیس',
  panic_lockdown: 'فعال‌سازی حالت اضطراری',
  panic_resolved: 'رفع حالت اضطراری',
};

export async function mirrorEventToOffSite(eventType, textPayload, documentBytes = null, fileName = null) {
  try {
    const settings = await getSettingsMap();
    if (settings.offsite_mirror_enabled !== 'true') return;

    const token = settings.offsite_bot_token?.trim();
    const chatId = settings.offsite_chat_id?.trim();
    const webhookUrl = settings.offsite_webhook_url?.trim();
    const labelFa = OFFSITE_EVENT_LABELS[eventType] || escapeHtml(eventType);

    if (token && token !== SECRET_MASK && chatId) {
      if (documentBytes && fileName) {
        const formData = new FormData();
        formData.append('chat_id', chatId);
        formData.append('caption', truncateHtmlSafe(formatRtlHtml(`🛡 <b>نسخه آینه خارجی · ${labelFa}</b>\n${textPayload}`), 1024));
        formData.append('parse_mode', 'HTML');
        formData.append('document', new InputFile(documentBytes, fileName));

        await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
          method: 'POST',
          body: formData,
        });
      } else {
        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text: truncateHtmlSafe(formatRtlHtml(`🛡 <b>نسخه آینه خارجی · ${labelFa}</b>\n\n${textPayload}`), 4096),
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
          }),
        });
      }
    }

    if (webhookUrl) {
      await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventType,
          textPayload,
          hasDocument: Boolean(documentBytes),
          fileName,
          timestamp: Math.floor(Date.now() / 1000),
        }),
      });
    }
  } catch (err) {
    console.warn('mirrorEventToOffSite error:', err.message);
  }
}
