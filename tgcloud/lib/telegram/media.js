// tgcloud/lib/telegram/media.js: Telegram message media extraction and timed/view-once detection.
import { ico } from '../core/icons.js';

export function isTimedOrProtectedMedia(message) {
  if (!message) return false;
  const hasTargetMedia = Boolean(
    (message.photo && message.photo.length) ||
    message.video ||
    message.voice ||
    message.video_note ||
    message.audio ||
    message.document
  );
  if (!hasTargetMedia) return false;

  const ttlSec = Number(message.ttl_period || message.ttl_seconds || message.ttl || 0);
  if (ttlSec > 0 && ttlSec < 2147483647) return true;

  if (message.media) {
    const mttl = Number(message.media.ttl_period || message.media.ttl_seconds || message.media.ttl || 0);
    if (mttl > 0 && mttl < 2147483647) return true;
    if (message.media.view_once === true || message.media.is_view_once === true) return true;
  }

  if (message.view_once === true || message.is_view_once === true) return true;
  if (message.self_destruct_type || message.self_destruct_timer) return true;
  if (message.has_protected_content === true) return true;

  const highestPhoto = message.photo && message.photo.length ? message.photo[message.photo.length - 1] : null;
  if (highestPhoto && (highestPhoto.has_protected_content || (highestPhoto.ttl_period && highestPhoto.ttl_period > 0))) return true;
  if (message.video && (message.video.has_protected_content || (message.video.ttl_period && message.video.ttl_period > 0) || message.video.view_once)) return true;
  if (message.voice && (message.voice.has_protected_content || (message.voice.ttl_period && message.voice.ttl_period > 0) || message.voice.view_once)) return true;
  if (message.video_note && (message.video_note.has_protected_content || (message.video_note.ttl_period && message.video_note.ttl_period > 0) || message.video_note.view_once)) return true;
  if (message.document && message.document.has_protected_content) return true;

  const fileId = highestPhoto?.file_id || message.video?.file_id || message.voice?.file_id || message.video_note?.file_id;
  if (typeof fileId === 'string') {
    if (fileId.startsWith('Fg') || fileId.startsWith('Fw') || fileId.startsWith('GQ') || fileId.startsWith('GA')) {
      return true;
    }
  }
  return false;
}

export function parseMediaInfo(message) {
  let mediaType = 'text';
  let badge = `${ico.chat} متن`;
  let fileId = null;
  let fileUniqueId = null;
  let fileName = null;
  let mimeType = null;
  let fileSize = null;
  let caption = message?.caption || null;
  let text = message?.text || null;
  const extraMeta = {};

  if (!message) {
    return { mediaType, badge, fileId, fileUniqueId, fileName, mimeType, fileSize, caption, text: '', isProtectedOrTimed: false, extraMeta: null };
  }

  const isProtectedOrTimed = isTimedOrProtectedMedia(message);

  if (message.photo && message.photo.length) {
    const highest = message.photo[message.photo.length - 1];
    mediaType = 'photo';
    badge = isProtectedOrTimed ? `${ico.flame} عکس زماندار` : `${ico.photo} عکس`;
    fileId = highest.file_id;
    fileUniqueId = highest.file_unique_id;
    fileSize = highest.file_size;
    fileName = 'photo.jpg';
    mimeType = 'image/jpeg';
    extraMeta.dimensions = { width: highest.width, height: highest.height };
  } else if (message.video) {
    mediaType = 'video';
    badge = isProtectedOrTimed ? `${ico.flame} ویدیو زماندار` : `${ico.video} ویدیو`;
    fileId = message.video.file_id;
    fileUniqueId = message.video.file_unique_id;
    fileSize = message.video.file_size;
    fileName = message.video.file_name || 'video.mp4';
    mimeType = message.video.mime_type || 'video/mp4';
    extraMeta.duration = message.video.duration;
  } else if (message.voice) {
    mediaType = 'voice';
    badge = isProtectedOrTimed ? `${ico.flame} ویس زماندار` : `${ico.voice} پیام صوتی`;
    fileId = message.voice.file_id;
    fileUniqueId = message.voice.file_unique_id;
    fileSize = message.voice.file_size;
    fileName = 'voice.ogg';
    mimeType = message.voice.mime_type || 'audio/ogg';
    extraMeta.duration = message.voice.duration;
  } else if (message.video_note) {
    mediaType = 'video_note';
    badge = isProtectedOrTimed ? `${ico.flame} ویدیو مسیج گرد زماندار` : `${ico.circle} ویدیو مسیج گرد`;
    fileId = message.video_note.file_id;
    fileUniqueId = message.video_note.file_unique_id;
    fileSize = message.video_note.file_size;
    fileName = 'video_note.mp4';
    mimeType = message.video_note?.mime_type || 'video/mp4';
    extraMeta.length = message.video_note.length;
    extraMeta.duration = message.video_note.duration;
  } else if (message.audio) {
    mediaType = 'audio';
    badge = `${ico.voice} صوت / موسیقی`;
    fileId = message.audio.file_id;
    fileUniqueId = message.audio.file_unique_id;
    fileSize = message.audio.file_size;
    fileName = message.audio.file_name || `${message.audio.title || 'audio'}.mp3`;
    mimeType = message.audio.mime_type || 'audio/mpeg';
    extraMeta.performer = message.audio.performer;
    extraMeta.title = message.audio.title;
  } else if (message.animation) {
    mediaType = 'animation';
    badge = `${ico.video} گیف / انیمیشن`;
    fileId = message.animation.file_id;
    fileUniqueId = message.animation.file_unique_id;
    fileSize = message.animation.file_size;
    fileName = message.animation.file_name || 'animation.mp4';
    mimeType = message.animation.mime_type || 'video/mp4';
  } else if (message.document) {
    mediaType = 'document';
    badge = `${ico.doc} سند / فایل`;
    fileId = message.document.file_id;
    fileUniqueId = message.document.file_unique_id;
    fileSize = message.document.file_size;
    fileName = message.document.file_name || 'document';
    mimeType = message.document.mime_type || 'application/octet-stream';
  } else if (message.sticker) {
    mediaType = 'sticker';
    badge = `${ico.chat} استیکر (${message.sticker.emoji || 'Sticker'})`;
    fileId = message.sticker.file_id;
    fileUniqueId = message.sticker.file_unique_id;
    fileSize = message.sticker.file_size;
    fileName = 'sticker.webp';
    mimeType = message.sticker.is_video ? 'video/webm' : 'image/webp';
    extraMeta.emoji = message.sticker.emoji;
    extraMeta.setName = message.sticker.set_name;
  } else if (message.contact) {
    mediaType = 'contact';
    badge = `${ico.user} اطلاعات مخاطب`;
    text = `مخاطب: ${message.contact.first_name || ''} ${message.contact.last_name || ''} (${message.contact.phone_number})`;
    extraMeta.contact = message.contact;
  } else if (message.location) {
    mediaType = 'location';
    badge = `${ico.pin} موقعیت جغرافیایی`;
    text = `موقعیت: Lat: ${message.location.latitude}, Lng: ${message.location.longitude}`;
    extraMeta.location = message.location;
  } else if (message.venue) {
    mediaType = 'venue';
    badge = `${ico.pin} مکان / آدرس (Venue)`;
    text = `مکان: ${message.venue.title} - ${message.venue.address}`;
    extraMeta.venue = message.venue;
  } else if (message.poll) {
    mediaType = 'poll';
    badge = `${ico.stats} نظرسنجی (Poll)`;
    text = `نظرسنجی: ${message.poll.question}\nگزینه‌ها: ${message.poll.options?.map(o => o.text).join(' | ')}`;
    extraMeta.poll = message.poll;
  } else if (message.dice) {
    mediaType = 'dice';
    badge = `${ico.chat} تاس (${message.dice.emoji}: ${message.dice.value})`;
    text = `${ico.stats} امتیاز: ${message.dice.value}`;
    extraMeta.dice = message.dice;
  } else if (message.story) {
    mediaType = 'story';
    badge = `${ico.doc} استوری فوروارد شده (Story)`;
    text = `استوری از چت: ${message.story.chat?.title || message.story.chat?.id}`;
    extraMeta.story = message.story;
  }

  if (message.forward_origin) extraMeta.forwardOrigin = message.forward_origin;
  if (message.reply_to_message) {
    extraMeta.replyTo = {
      messageId: message.reply_to_message.message_id,
      from: message.reply_to_message.from?.first_name || 'کاربر',
      text: (message.reply_to_message.text || message.reply_to_message.caption || '').slice(0, 100),
    };
  }
  if (message.entities) extraMeta.entities = message.entities;
  if (message.caption_entities) extraMeta.captionEntities = message.caption_entities;

  const effectiveText = text || caption || (mediaType !== 'text' ? `[${badge}]` : '');

  return {
    mediaType,
    badge,
    fileId,
    fileUniqueId,
    fileName,
    mimeType,
    fileSize,
    caption,
    text: effectiveText,
    isProtectedOrTimed,
    extraMeta: Object.keys(extraMeta).length > 0 ? extraMeta : null,
  };
}

export function extractTargetPayload(message) {
  const replyMsg = message?.reply_to_message;
  const targetMsg = replyMsg || message;
  const media = parseMediaInfo(targetMsg);
  const text = targetMsg?.text ? String(targetMsg.text).trim() : null;
  const caption = targetMsg?.caption ? String(targetMsg.caption).trim() : null;
  const hasMedia = media.mediaType !== 'text' && Boolean(media.fileId);

  return {
    isReply: Boolean(replyMsg),
    targetMsg,
    mediaType: media.mediaType || 'text',
    fileId: media.fileId || null,
    fileUniqueId: media.fileUniqueId || null,
    fileName: media.fileName || null,
    mimeType: media.mimeType || null,
    fileSize: media.fileSize || null,
    text,
    caption,
    content: caption || text || '',
    badge: media.badge,
    hasMedia,
  };
}
