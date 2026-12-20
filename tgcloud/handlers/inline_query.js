// handlers/inline_query.js: Fast cached macro picker + archived message inline search (Owner-only).
import { db, api } from 'sdk';
import { or, desc, sql } from 'sdk/db';
import { businessMessages } from '../schema.js';
import { OWNER_ID } from '../lib/core/config.js';
import {
  escapeHtml,
  formatRtlHtml,
  getMediaIcon,
  getMediaLabelFa,
  ltrToken,
  stripLegacyFromName,
  truncateHtmlSafe,
} from '../lib/core/format.js';
import { formatDateTimeCompact } from '../lib/core/time.js';
import { buildPersianLikePatterns } from '../lib/core/persian.js';
import { ico } from '../lib/core/icons.js';
import { getEnabledMacrosCached } from '../lib/data/rules.js';

export default async function (inlineQuery, ctx) {
  try {
    if (OWNER_ID <= 0 || !inlineQuery?.from?.id || Number(inlineQuery.from.id) !== OWNER_ID) {
      await api.answerInlineQuery({
        inline_query_id: inlineQuery.id,
        results: [],
        cache_time: 1,
        is_personal: true,
      });
      return;
    }

    const query = (inlineQuery.query || '').trim();
    const results = [];
    const macroNeedle = (query.startsWith('!') ? query.slice(1) : query).toLowerCase();

    const macros = await getEnabledMacrosCached();
    let macroCount = 0;
    for (const m of macros) {
      if (macroCount >= 10) break;
      const cleanTrigger = m.trigger.replace(/^!+/, '').toLowerCase();
      const matches = !macroNeedle
        || m.trigger.toLowerCase().includes(macroNeedle)
        || cleanTrigger.includes(macroNeedle)
        || (m.title || '').toLowerCase().includes(macroNeedle)
        || (m.content || '').toLowerCase().includes(macroNeedle);
      if (!matches) continue;

      const mType = (m.mediaType || 'text').toLowerCase();
      const captionHtml = m.content ? truncateHtmlSafe(m.content, 1024) : undefined;
      const capOpts = captionHtml ? { caption: captionHtml, parse_mode: 'HTML' } : {};

      if (mType === 'photo' && m.fileId) results.push({ type: 'photo', id: `macro_${m.id}`, photo_file_id: m.fileId, title: `${m.trigger}: ${m.title}`, ...capOpts });
      else if (mType === 'video' && m.fileId) results.push({ type: 'video', id: `macro_${m.id}`, video_file_id: m.fileId, title: `${m.trigger}: ${m.title}`, ...capOpts });
      else if (mType === 'voice' && m.fileId) results.push({ type: 'voice', id: `macro_${m.id}`, voice_file_id: m.fileId, title: `${m.trigger}: ${m.title}`, ...capOpts });
      else if (mType === 'audio' && m.fileId) results.push({ type: 'audio', id: `macro_${m.id}`, audio_file_id: m.fileId, title: `${m.trigger}: ${m.title}`, ...capOpts });
      else if (mType === 'document' && m.fileId) results.push({ type: 'document', id: `macro_${m.id}`, document_file_id: m.fileId, title: `${m.trigger}: ${m.title}`, ...capOpts });
      else if (mType === 'sticker' && m.fileId) results.push({ type: 'sticker', id: `macro_${m.id}`, sticker_file_id: m.fileId });
      else {
        const textBody = String(m.content || '').trim();
        if (!textBody) continue;
        results.push({
          type: 'article',
          id: `macro_${m.id}`,
          title: `▫️ ${m.trigger}: ${m.title}`,
          description: textBody.replace(/<[^>]+>/g, '').slice(0, 80),
          input_message_content: { message_text: truncateHtmlSafe(textBody, 4096), parse_mode: 'HTML' },
        });
      }
      macroCount++;
    }

    if (query && query.length >= 2 && !query.startsWith('!')) {
      const patterns = buildPersianLikePatterns(query);
      const searchConds = patterns.flatMap(term => [
        sql`${businessMessages.text} LIKE ${term} ESCAPE '\\'`,
        sql`${businessMessages.caption} LIKE ${term} ESCAPE '\\'`,
      ]);
      const matchedMsgs = await db.select({
        id: businessMessages.id,
        messageId: businessMessages.messageId,
        chatId: businessMessages.chatId,
        fromName: businessMessages.fromName,
        mediaType: businessMessages.mediaType,
        text: businessMessages.text,
        caption: businessMessages.caption,
        date: businessMessages.date,
      })
        .from(businessMessages)
        .where(or(...searchConds))
        .orderBy(desc(businessMessages.date), desc(businessMessages.id))
        .limit(10)
        .all();

      for (const msg of matchedMsgs) {
        const mediaLabel = getMediaLabelFa(msg.mediaType);
        const textContent = msg.caption || msg.text || `[${mediaLabel}]`;
        const plainSender = stripLegacyFromName(msg.fromName, 'مخاطب');
        const dateLabel = formatDateTimeCompact(msg.date);
        const header =
          `${ico.search} <b>نتیجه جستجوی آرشیو</b>\n\n` +
          `${ico.user} <b>مخاطب:</b> ${escapeHtml(plainSender)}\n` +
          `${ico.folder} <b>نوع:</b> ${getMediaIcon(msg.mediaType)} ${mediaLabel} · <code>${ltrToken(`#${msg.messageId}`)}</code>\n` +
          `${ico.clock} <b>زمان:</b> ${dateLabel}\n\n`;
        const fullHtml = formatRtlHtml(`${header}<blockquote expandable>${escapeHtml(textContent)}</blockquote>`);
        results.push({
          type: 'article',
          id: `msg_${msg.id}`,
          title: `${getMediaIcon(msg.mediaType)} ${plainSender} · ${formatDateTimeCompact(msg.date, { raw: true })}`,
          description: textContent.slice(0, 90),
          input_message_content: {
            message_text: truncateHtmlSafe(fullHtml, 4096),
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
          },
        });
      }
    }

    await api.answerInlineQuery({
      inline_query_id: inlineQuery.id,
      results: results.slice(0, 20),
      cache_time: 5,
      is_personal: true,
    });
  } catch (err) {
    console.error('inline_query handler error:', err);
  }
}
