// tgcloud/lib/telegram/sender.js: Safe RTL message chunking, stored media delivery, and direct business replies.
import { api, InputFile } from 'sdk';
import { OWNER_ID, MAX_FILE_DOWNLOAD_BYTES } from '../core/config.js';
import { formatRtlHtml, ltrToken, truncateHtmlSafe } from '../core/format.js';
import { ico } from '../core/icons.js';
import { resolveBestConnectionId } from '../data/connections.js';
import { insertActivityLog } from '../data/activity.js';

const NO_PREVIEW = { is_disabled: true };

export async function callWithEntityFallback(fn, payload, captionField = 'caption') {
  try {
    return await fn(payload);
  } catch (err) {
    if (err?.message && /can't parse entities|ENTITY_PARSE_FAILED/i.test(err.message) && payload[captionField]) {
      const limit = captionField === 'text' ? 4096 : 1024;
      return await fn({
        ...payload,
        [captionField]: String(payload[captionField]).replace(/<[^>]+>/g, '').slice(0, limit),
        parse_mode: undefined,
      });
    }
    throw err;
  }
}

export async function sendSmartMessage(chatId, htmlText, replyToMsgId = null, topicThreadId = null, options = {}) {
  if (!htmlText) return null;
  const srcText = options.rawDirection ? String(htmlText) : formatRtlHtml(String(htmlText));
  const targetId = chatId || OWNER_ID;
  const replyParams = replyToMsgId ? { message_id: replyToMsgId } : undefined;
  const linkPreviewOpts = options.enablePreview ? undefined : NO_PREVIEW;
  const disableNotif = options.disableNotification ? true : undefined;
  const replyMarkup = options.replyMarkup || options.reply_markup || undefined;

  async function safeSendChunk(chunkText, isFirst, isLast) {
    if (!chunkText || !chunkText.trim().length) return null;
    const params = {
      chat_id: targetId,
      message_thread_id: topicThreadId || undefined,
      text: chunkText,
      parse_mode: 'HTML',
      link_preview_options: linkPreviewOpts,
      disable_notification: disableNotif,
      reply_parameters: isFirst ? replyParams : undefined,
      reply_markup: isLast ? replyMarkup : undefined,
    };
    return await callWithEntityFallback(p => api.sendMessage(p), params, 'text');
  }

  if (srcText.length <= 4096) {
    return await safeSendChunk(srcText, true, true);
  }

  if (srcText.length > 9000) {
    const preview = formatRtlHtml(
      truncateHtmlSafe(srcText, 2000) + `\n\n${ico.alert} <i>متن کامل به دلیل حجم زیاد در فایل پیوست ارسال شد.</i>`
    );
    const sent = await safeSendChunk(preview, true, true);
    const fileBytes = new TextEncoder().encode(srcText.replace(/<[^>]+>/g, '').replace(/\u200F/g, ''));
    await api.sendDocument({
      chat_id: targetId,
      message_thread_id: topicThreadId || undefined,
      document: new InputFile(fileBytes, 'message-full.txt', { type: 'text/plain;charset=utf-8' }),
      caption: formatRtlHtml(`${ico.doc} متن کامل پیام طولانی`),
      disable_notification: disableNotif,
      reply_parameters: sent ? { message_id: sent.message_id } : undefined,
    });
    return sent;
  }

  const MAX_CHUNK = 3900;
  const lines = [];
  for (const line of srcText.split('\n')) {
    if (line.length <= MAX_CHUNK) {
      lines.push(line);
    } else {
      for (let i = 0; i < line.length; i += MAX_CHUNK) {
        lines.push(line.slice(i, i + MAX_CHUNK));
      }
    }
  }

  const chunks = [];
  let currentChunk = '';
  for (const line of lines) {
    if ((currentChunk.length + line.length + 1) > 4000) {
      if (currentChunk.trim().length) chunks.push(currentChunk);
      currentChunk = line + '\n';
    } else {
      currentChunk += line + '\n';
    }
  }
  if (currentChunk.trim().length) chunks.push(currentChunk);

  let lastSent = null;
  for (let idx = 0; idx < chunks.length; idx++) {
    lastSent = (await safeSendChunk(chunks[idx], idx === 0, idx === chunks.length - 1)) || lastSent;
  }
  return lastSent;
}

export async function sendStoredMediaToTarget({
  chatId = OWNER_ID,
  topicThreadId = null,
  mediaType,
  fileId,
  backupFileId,
  backupMsgId,
  fileName,
  mimeType,
  fileSize,
  headerHtml,
  includeVaultNote = false,
  disableNotification = false,
  replyMarkup = undefined,
}) {
  const targetId = chatId || OWNER_ID;
  const effectiveFileId = backupFileId || fileId;
  const headerStr = String(headerHtml || '');
  const alreadyHasVaultNote = headerStr.includes('گاوصندوق');
  const extraVaultNote = (includeVaultNote && backupMsgId && !alreadyHasVaultNote)
    ? `\n${ico.shield} <i>نسخه پیش‌ذخیره در گاوصندوق (پیام <code>${ltrToken(`#${backupMsgId}`)}</code>) موجود است.</i>`
    : '';
  const fullReport = formatRtlHtml(headerStr + extraVaultNote);
  const caption = truncateHtmlSafe(fullReport, 1024);
  const overflow = fullReport.length > 1024 ? fullReport : null;
  const disableNotif = disableNotification ? true : undefined;

  if (effectiveFileId && mediaType !== 'text') {
    let sent = null;
    let sendCaptionSeparately = false;
    try {
      const opts = {
        chat_id: targetId,
        message_thread_id: topicThreadId || undefined,
        caption,
        parse_mode: 'HTML',
        disable_notification: disableNotif,
        reply_markup: overflow ? undefined : replyMarkup,
      };

      if (mediaType === 'photo') sent = await callWithEntityFallback(p => api.sendPhoto(p), { ...opts, photo: effectiveFileId });
      else if (mediaType === 'video') sent = await callWithEntityFallback(p => api.sendVideo(p), { ...opts, video: effectiveFileId });
      else if (mediaType === 'voice') sent = await callWithEntityFallback(p => api.sendVoice(p), { ...opts, voice: effectiveFileId });
      else if (mediaType === 'video_note') {
        try {
          sent = await api.sendVideoNote({
            chat_id: targetId,
            message_thread_id: topicThreadId || undefined,
            video_note: effectiveFileId,
            disable_notification: disableNotif,
          });
          sendCaptionSeparately = true;
        } catch (vnErr) {
          console.warn('sendVideoNote failed, trying sendVideo/sendDocument fallback:', vnErr.message);
          sent = await callWithEntityFallback(p => api.sendVideo(p), { ...opts, video: effectiveFileId })
            .catch(() => callWithEntityFallback(p => api.sendDocument(p), { ...opts, document: effectiveFileId }));
        }
      } else if (mediaType === 'audio') sent = await callWithEntityFallback(p => api.sendAudio(p), { ...opts, audio: effectiveFileId });
      else if (mediaType === 'animation') sent = await callWithEntityFallback(p => api.sendAnimation(p), { ...opts, animation: effectiveFileId });
      else if (mediaType === 'sticker') {
        sent = await api.sendSticker({
          chat_id: targetId,
          message_thread_id: topicThreadId || undefined,
          sticker: effectiveFileId,
          disable_notification: disableNotif,
        });
        sendCaptionSeparately = true;
      } else {
        sent = await callWithEntityFallback(p => api.sendDocument(p), { ...opts, document: effectiveFileId });
      }
    } catch (err) {
      console.warn('Sending media with fileId failed, attempting byte download fallback:', err.message);
      if (fileId && (!fileSize || fileSize <= MAX_FILE_DOWNLOAD_BYTES)) {
        try {
          const bytes = await api.getFileContent(fileId);
          if (bytes && bytes.byteLength) {
            const inputFile = new InputFile(bytes, fileName || 'media_backup', { type: mimeType || 'application/octet-stream' });
            sent = await callWithEntityFallback(p => api.sendDocument(p), {
              chat_id: targetId,
              message_thread_id: topicThreadId || undefined,
              document: inputFile,
              caption,
              parse_mode: 'HTML',
              disable_notification: disableNotif,
              reply_markup: overflow ? undefined : replyMarkup,
            });
          }
        } catch (downloadErr) {
          console.warn('Byte download fallback also failed:', downloadErr.message);
        }
      }
    }

    if (sent) {
      if (sendCaptionSeparately && fullReport) {
        await sendSmartMessage(targetId, fullReport, sent.message_id, topicThreadId, {
          disableNotification,
          replyMarkup,
        }).catch(() => {});
      } else if (overflow) {
        await sendSmartMessage(targetId, overflow, sent.message_id, topicThreadId, {
          disableNotification,
          replyMarkup,
        }).catch(() => {});
      }
      return sent;
    }
  }

  return sendSmartMessage(targetId, fullReport, null, topicThreadId, {
    disableNotification,
    replyMarkup,
  });
}

const MEDIA_DISPATCH = {
  photo: { method: 'sendPhoto', field: 'photo' },
  video: { method: 'sendVideo', field: 'video' },
  voice: { method: 'sendVoice', field: 'voice' },
  audio: { method: 'sendAudio', field: 'audio' },
  document: { method: 'sendDocument', field: 'document' },
  animation: { method: 'sendAnimation', field: 'animation' },
};

export async function sendDirectBusinessReply(connectionId, chatId, payload, options = {}) {
  let connId = connectionId;
  let targetUid = chatId;
  let body = payload;
  let opts = options || {};

  if (typeof connectionId === 'number' || (typeof connectionId === 'string' && /^-?\d+$/.test(connectionId) && (typeof chatId === 'string' || typeof chatId === 'object'))) {
    targetUid = Number(connectionId);
    body = chatId;
    opts = (typeof payload === 'object' && payload !== null) ? payload : (options || {});
    connId = null;
  }

  const uid = Number(targetUid);
  if (!uid || Number.isNaN(uid)) {
    throw new Error('شناسه عددی مخاطب نامعتبر است.');
  }

  connId = await resolveBestConnectionId(uid, connId);
  if (!connId) {
    throw new Error('هیچ اتصال فعال بیزینسی یافت نشد.');
  }

  const isObject = typeof body === 'object' && body !== null;
  const mediaType = (opts.mediaType || (isObject ? body.mediaType : null) || 'text').toLowerCase();
  const fileId = opts.fileId || (isObject ? body.fileId : null) || null;
  const textOrCaption = String(
    opts.caption ??
    opts.text ??
    (isObject ? (body.caption ?? body.text ?? body.content ?? '') : (body ?? ''))
  ).trim();

  let sent = null;
  if (mediaType !== 'text' && fileId) {
    if (mediaType === 'video_note') {
      sent = await api.sendVideoNote({ business_connection_id: connId, chat_id: uid, video_note: fileId });
      if (textOrCaption) {
        await callWithEntityFallback(p => api.sendMessage(p), {
          business_connection_id: connId,
          chat_id: uid,
          text: textOrCaption,
          parse_mode: 'HTML',
        }, 'text');
      }
    } else if (mediaType === 'sticker') {
      sent = await api.sendSticker({ business_connection_id: connId, chat_id: uid, sticker: fileId });
    } else {
      const spec = MEDIA_DISPATCH[mediaType] || MEDIA_DISPATCH.document;
      sent = await callWithEntityFallback(
        p => api[spec.method](p),
        {
          business_connection_id: connId,
          chat_id: uid,
          [spec.field]: fileId,
          caption: textOrCaption || undefined,
          parse_mode: 'HTML',
        },
        'caption'
      );
    }
  } else {
    const safeText = textOrCaption || 'پیام بیزینس';
    sent = await callWithEntityFallback(
      p => api.sendMessage(p),
      {
        business_connection_id: connId,
        chat_id: uid,
        text: safeText,
        parse_mode: 'HTML',
      },
      'text'
    );
  }

  const logSnippet = (textOrCaption || `[${mediaType}]`).slice(0, 50);
  await insertActivityLog('user_action', `ارسال پاسخ سریع بیزینس به مخاطب ${uid} (${mediaType}): ${logSnippet}`);
  return sent;
}
