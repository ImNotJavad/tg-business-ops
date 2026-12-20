// handlers/business_connection.js: Lightweight business connection lifecycle handler.
import { db, api } from 'sdk';
import { sql } from 'sdk/db';
import { businessConnections } from '../schema.js';
import { OWNER_ID, WEB_URL } from '../lib/core/config.js';
import { isOwner } from '../lib/core/auth.js';
import { escapeHtml, formatRtlHtml, ltrToken } from '../lib/core/format.js';
import { ico } from '../lib/core/icons.js';
import { setSetting } from '../lib/data/settings.js';
import { invalidateConnectionCache } from '../lib/data/connections.js';

export default async function (connection, ctx) {
  if (!connection || typeof connection !== 'object') return;

  if (OWNER_ID === 0) {
    console.warn('business_connection: OWNER_ID is 0 (unconfigured). Running in fail-closed mode; all connection updates will be rejected.');
  }

  const connectionId = connection.id || connection.business_connection_id;
  const user = connection.user;
  const userId = user?.id || connection.user_id;
  const userChatId = connection.user_chat_id || userId || OWNER_ID;
  const canReply = Boolean(connection.rights?.can_reply ?? connection.can_reply);
  const isEnabled = connection.is_enabled !== false;

  if (!userId || !isOwner(userId)) {
    console.warn(`Unauthorized business connection attempt from user ${userId} rejected.`);
    return;
  }
  if (!connectionId) return;

  await db.insert(businessConnections)
    .values({ connectionId, userId, userChatId, canReply, isEnabled })
    .onConflictDoUpdate({
      target: businessConnections.connectionId,
      set: { userId, userChatId, canReply, isEnabled, updatedAt: sql`(unixepoch())` },
    })
    .run();

  await Promise.all([
    invalidateConnectionCache(connectionId),
    setSetting('admin_chat_id', String(userChatId)),
  ]);

  try {
    if (isEnabled) {
      await api.sendMessage({
        chat_id: userChatId,
        text: formatRtlHtml(
          `${ico.link} <b>اتصال اکانت بیزینس برقرار شد</b>\n\n` +
          `${ico.user} <b>مالک:</b> <code>${ltrToken(userId)}</code>\n` +
          `${ico.pin} <b>شناسه اتصال:</b> <code>${ltrToken(escapeHtml(connectionId))}</code>\n` +
          `${ico.shield} <b>وضعیت:</b> فعال و آماده پایش لحظه‌ای`
        ),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: {
          inline_keyboard: [[{ text: '🖥️ ورود به مرکز مدیریت وب', web_app: { url: `${WEB_URL}?tab=ops` } }]],
        },
      });
    } else {
      await api.sendMessage({
        chat_id: userChatId,
        text: formatRtlHtml(
          `${ico.alert} <b>اتصال اکانت بیزینس غیرفعال شد</b>\n\n` +
          `<i>پایش خودکار پیام‌ها متوقف شده است. برای اتصال مجدد از تنظیمات Telegram Business اقدام کنید.</i>`
        ),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
    }
  } catch (notifyErr) {
    console.warn('business_connection notification failed:', notifyErr.message);
  }
}
