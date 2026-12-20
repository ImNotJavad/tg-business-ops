// tgcloud/lib/telegram/vault.js: Eager pre-vaulting of timed, view-once, and protected media.
import { api, InputFile } from 'sdk';
import { OWNER_ID, MAX_FILE_DOWNLOAD_BYTES } from '../core/config.js';
import {
  buildGroupQuickKeyboard,
  escapeHtml,
  formatLogParticipant,
  formatRtlHtml,
  getMediaIcon,
  getMediaLabelFa,
  truncateHtmlSafe,
} from '../core/format.js';
import { formatDateTimeCompact } from '../core/time.js';
import { ico } from '../core/icons.js';
import { getLogRenderPrefs } from './forum.js';
import { callWithEntityFallback, sendSmartMessage } from './sender.js';
import { mirrorEventToOffSite } from './offsite.js';

export async function vaultProtectedMedia(message, mediaInfo, targetChatId = OWNER_ID, topicThreadId = null) {
  if (!mediaInfo?.fileId || !message) return null;

  try {
    const prefs = await getLogRenderPrefs();
    let bytes = null;
    if (!mediaInfo.fileSize || mediaInfo.fileSize <= MAX_FILE_DOWNLOAD_BYTES) {
      try {
        bytes = await api.getFileContent(mediaInfo.fileId);
      } catch (dlErr) {
        console.warn(`api.getFileContent failed for ${mediaInfo.fileId}, falling back to direct ID vault:`, dlErr.message);
      }
    } else {
      console.warn(`File exceeds 20MB (${mediaInfo.fileSize} bytes); attempting direct ID vault.`);
    }

    const participantLine = formatLogParticipant(message.from, message.chat, {
      showId: prefs.showNumericId,
    });
    const mediaLabel = `${getMediaIcon(mediaInfo.mediaType)} ${getMediaLabelFa(mediaInfo.mediaType)}`;
    const captionText = formatRtlHtml(
      `${ico.flame} <b>شکار رسانه زمان‌دار (ذخیره در گاوصندوق)</b>\n\n` +
      `${participantLine}\n` +
      `${ico.folder} <b>نوع رسانه:</b> ${mediaLabel}\n` +
      `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(message.date, { jalali: prefs.jalali })}` +
      (mediaInfo.caption ? `\n\n${ico.note} <b>کپشن:</b>\n<blockquote>${escapeHtml(mediaInfo.caption)}</blockquote>` : '')
    );

    const isGroupTarget = Number(targetChatId) < 0;
    const replyMarkup = (isGroupTarget && prefs.inlineButtons)
      ? buildGroupQuickKeyboard(message.chat?.id)
      : undefined;

    let sentMsg = null;
    const sendOpts = {
      chat_id: targetChatId,
      message_thread_id: topicThreadId || undefined,
      caption: truncateHtmlSafe(captionText, 1024),
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
    };

    const sendPayload = async (fileOrId) => {
      if (mediaInfo.mediaType === 'photo') return callWithEntityFallback(p => api.sendPhoto(p), { ...sendOpts, photo: fileOrId });
      if (mediaInfo.mediaType === 'video') return callWithEntityFallback(p => api.sendVideo(p), { ...sendOpts, video: fileOrId });
      if (mediaInfo.mediaType === 'voice') return callWithEntityFallback(p => api.sendVoice(p), { ...sendOpts, voice: fileOrId });
      if (mediaInfo.mediaType === 'video_note') {
        try {
          const vn = await api.sendVideoNote({
            chat_id: targetChatId,
            message_thread_id: topicThreadId || undefined,
            video_note: fileOrId,
          });
          await sendSmartMessage(targetChatId, captionText, vn.message_id, topicThreadId, { replyMarkup }).catch(() => {});
          return vn;
        } catch (vnErr) {
          console.warn('sendVideoNote failed in vault, falling back to sendVideo/Document:', vnErr.message);
          const fallbackObj = bytes
            ? new InputFile(bytes, mediaInfo.fileName || 'video_note.mp4', { type: 'video/mp4' })
            : fileOrId;
          return callWithEntityFallback(p => api.sendVideo(p), { ...sendOpts, video: fallbackObj })
            .catch(() => callWithEntityFallback(p => api.sendDocument(p), { ...sendOpts, document: fallbackObj }));
        }
      }
      return callWithEntityFallback(p => api.sendDocument(p), { ...sendOpts, document: fileOrId });
    };

    if (bytes && bytes.byteLength) {
      const inputFile = new InputFile(bytes, mediaInfo.fileName || 'vaulted_file', {
        type: mediaInfo.mimeType || 'application/octet-stream',
      });
      sentMsg = await sendPayload(inputFile);
    } else {
      try {
        sentMsg = await sendPayload(mediaInfo.fileId);
      } catch (idErr) {
        console.warn('Direct file_id fallback in vault failed:', idErr.message);
      }
    }

    if (sentMsg) {
      let backupFileId = null;
      if (sentMsg.photo && sentMsg.photo.length) backupFileId = sentMsg.photo[sentMsg.photo.length - 1].file_id;
      else if (sentMsg.video) backupFileId = sentMsg.video.file_id;
      else if (sentMsg.voice) backupFileId = sentMsg.voice.file_id;
      else if (sentMsg.video_note) backupFileId = sentMsg.video_note.file_id;
      else if (sentMsg.document) backupFileId = sentMsg.document.file_id;

      if (bytes) {
        await mirrorEventToOffSite('timed_media_captured', captionText, bytes, mediaInfo.fileName || 'timed_media').catch(() => {});
      }

      return {
        backupFileId: backupFileId || mediaInfo.fileId,
        backupMsgId: sentMsg.message_id,
      };
    }
  } catch (err) {
    console.error('Failed to pre-vault media:', err.message);
  }
  return null;
}
