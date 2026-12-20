// handlers/message_reaction.js: Lightweight reaction archival and activity reporter.
import { db } from 'sdk';
import { eq, and, sql } from 'sdk/db';
import { businessMessages, customerProfiles } from '../schema.js';
import { OWNER_ID } from '../lib/core/config.js';
import {
  escapeHtml,
  formatLogParticipant,
  getMediaLabelFa,
  ltrToken,
  parseJsonArray,
} from '../lib/core/format.js';
import { formatDateTimeCompact } from '../lib/core/time.js';
import { ico, safeTruncate } from '../lib/core/icons.js';
import { getSetting } from '../lib/data/settings.js';
import { getLinkedGroup, getLogRenderPrefs, sendToGroupCategory } from '../lib/telegram/forum.js';

export default async function (reactionUpdate, ctx) {
  try {
    if ((await getSetting('reaction_logger_enabled', 'true')) === 'false') return;
    if (!reactionUpdate?.chat?.id || !reactionUpdate.message_id) return;

    const chat = reactionUpdate.chat;
    const messageId = reactionUpdate.message_id;

    const [linked, profile] = await Promise.all([
      getLinkedGroup(),
      db.select({
        chatId: customerProfiles.chatId,
        firstName: customerProfiles.firstName,
        lastName: customerProfiles.lastName,
        username: customerProfiles.username,
        isIgnored: customerProfiles.isIgnored,
      }).from(customerProfiles).where(eq(customerProfiles.chatId, chat.id)).get(),
    ]);
    if (linked?.groupId && String(chat.id) === String(linked.groupId)) return;
    if (profile && profile.isIgnored) return;

    const oldList = Array.isArray(reactionUpdate.old_reaction) ? reactionUpdate.old_reaction : [];
    const newList = Array.isArray(reactionUpdate.new_reaction) ? reactionUpdate.new_reaction : [];
    const getEmoji = (list) => list.map(r => r.emoji || (r.custom_emoji_id ? '✨' : (r.type === 'paid' ? '⭐' : ''))).filter(Boolean).join(' ') || '(خالی)';
    const oldStr = escapeHtml(getEmoji(oldList));
    const newStr = escapeHtml(getEmoji(newList));

    let actionTitle = `${ico.chat} <b>تغییر واکنش</b>`;
    let detailLine = '';
    if (oldList.length === 0 && newList.length > 0) {
      actionTitle = `${ico.chat} <b>واکنش جدید</b>`;
      detailLine = `<b>${newStr}</b>`;
    } else if (oldList.length > 0 && newList.length > 0) {
      actionTitle = `${ico.refresh} <b>ویرایش واکنش</b>`;
      detailLine = `<s>${oldStr}</s> ⬅️ <b>${newStr}</b>`;
    } else if (oldList.length > 0 && newList.length === 0) {
      actionTitle = `${ico.del} <b>حذف واکنش</b>`;
      detailLine = `حذف: <b>${oldStr}</b>`;
    } else {
      return;
    }

    const storedMsg = await db.select({
      id: businessMessages.id,
      reactions: businessMessages.reactions,
      caption: businessMessages.caption,
      text: businessMessages.text,
      mediaType: businessMessages.mediaType,
    })
      .from(businessMessages)
      .where(and(eq(businessMessages.chatId, chat.id), eq(businessMessages.messageId, messageId)))
      .get();

    const reactorId = reactionUpdate.user?.id ?? reactionUpdate.actor_chat?.id ?? null;
    const writes = [];

    if (storedMsg) {
      const existingReactions = parseJsonArray(storedMsg.reactions);
      const others = reactorId != null ? existingReactions.filter(r => r && r.userId !== reactorId) : [];
      const mine = newList.map(r => ({ ...r, ...(reactorId != null ? { userId: reactorId } : {}) }));
      writes.push(
        db.update(businessMessages)
          .set({ reactions: [...others, ...mine] })
          .where(eq(businessMessages.id, storedMsg.id))
          .run()
      );
    }

    const isAdded = oldList.length === 0 && newList.length > 0;
    const isByOwner = OWNER_ID > 0 && reactionUpdate.user?.id != null && Number(reactionUpdate.user.id) === OWNER_ID;
    if (profile && isAdded && !isByOwner) {
      writes.push(
        db.update(customerProfiles)
          .set({ totalReactions: sql`COALESCE(${customerProfiles.totalReactions}, 0) + 1` })
          .where(eq(customerProfiles.chatId, chat.id))
          .run()
      );
    }

    const prefs = await getLogRenderPrefs();
    const participantLine = formatLogParticipant(
      reactionUpdate.user || reactionUpdate.actor_chat,
      chat,
      { profile, showId: prefs.showNumericId }
    );
    const rawPreview = storedMsg
      ? (storedMsg.caption || storedMsg.text || `[${getMediaLabelFa(storedMsg.mediaType)}]`)
      : 'پیام خارج از آرشیو';
    const reactionDate = reactionUpdate.date || Math.floor(Date.now() / 1000);
    const reportHtml =
      `${actionTitle} · ${detailLine}\n\n` +
      `${participantLine} · <code>${ltrToken(`#${messageId}`)}</code>\n` +
      `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(reactionDate, { jalali: prefs.jalali })}\n\n` +
      `<blockquote expandable>${escapeHtml(safeTruncate(rawPreview, 150))}</blockquote>`;

    writes.push(sendToGroupCategory('activity', reportHtml));
    await Promise.allSettled(writes);
  } catch (err) {
    console.error('message_reaction handler error:', err);
  }
}
