// tgcloud/lib/core/format.js: Pure HTML, RTL bidi, clean PV link, media label, JSON, and byte helpers.
import { OWNER_ID, WEB_URL } from './config.js';
import { ico, cleanInlineKeyboard } from './icons.js';

export const RLM = '\u200F';
export const LRI = '\u2066';
export const PDI = '\u2069';

const MEDIA_LABELS_FA = {
  text: 'متن',
  photo: 'تصویر',
  video: 'ویدیو',
  voice: 'پیام صوتی',
  video_note: 'ویدیوی دایره‌ای',
  document: 'سند',
  audio: 'فایل صوتی',
  animation: 'گیف',
  sticker: 'استیکر',
  contact: 'مخاطب',
  location: 'موقعیت مکانی',
  poll: 'نظرسنجی',
};

const MEDIA_ICONS = {
  text: '💬',
  photo: '🖼',
  video: '📹',
  voice: '🎤',
  video_note: '⭕️',
  document: '📁',
  audio: '🎵',
  animation: '🎞',
  sticker: '🎭',
  contact: '👤',
  location: '📍',
  poll: '📊',
};

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function ltrToken(val) {
  const s = String(val ?? '');
  if (!s) return '';
  return `${LRI}${s}${PDI}`;
}

export function toPersianDigits(val) {
  return String(val ?? '').replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
}

// Ensures every non-empty paragraph/line (including inside <blockquote>) starts with RLM (\u200F)
// so Telegram clients across Android, iOS, Desktop, and Web render lines right-aligned.
export function formatRtlHtml(html) {
  if (!html) return '';
  const src = String(html);
  let insidePre = false;

  return src.split('\n').map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;

    const opensPre = /<pre(?:\s|>)/i.test(line);
    const closesPre = /<\/pre>/i.test(line);
    if (insidePre) {
      if (closesPre) insidePre = false;
      return line;
    }
    if (opensPre && !closesPre) {
      insidePre = true;
      return line;
    }

    // If line begins with <blockquote...>, place RLM right inside the opening tag too
    const bqMatch = line.match(/^(\s*<blockquote(?:\s[^>]*)?>)(.*)$/i);
    if (bqMatch) {
      const openTag = bqMatch[1];
      const rest = bqMatch[2];
      if (!rest.trim()) return line;
      if (rest.startsWith(RLM)) return line;
      return `${openTag}${RLM}${rest}`;
    }

    // Pure closing tag line (e.g. "</blockquote>") doesn't need RLM
    if (/^<\/[a-z0-9-]+>\s*$/i.test(trimmed)) return line;

    if (trimmed.startsWith(RLM)) return line;
    return `${RLM}${line}`;
  }).join('\n');
}

export function getMediaLabelFa(mediaType) {
  const key = String(mediaType || 'text').toLowerCase();
  return MEDIA_LABELS_FA[key] || 'فایل';
}

export function getMediaIcon(mediaType) {
  const key = String(mediaType || 'text').toLowerCase();
  return MEDIA_ICONS[key] || '▫️';
}

export function toUnixSec(val, fallback = 0) {
  if (val === null || val === undefined || val === '') return fallback;
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : fallback;
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return fallback;
    return val > 1e11 ? Math.floor(val / 1000) : Math.floor(val);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return fallback;
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      return num > 1e11 ? Math.floor(num / 1000) : Math.floor(num);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : fallback;
  }
  return fallback;
}

export function truncateHtmlSafe(html, maxLen = 1024) {
  const src = String(html ?? '');
  if (!src || src.length <= maxLen) return src;
  const suffix = '…';
  const targetBudget = Math.max(1, maxLen - suffix.length);

  const tokenRe = /<[^>]+>|&[a-zA-Z0-9#]+;|[^<&]+|./gs;
  const openTags = [];
  let out = '';

  const closingLen = () => openTags.reduce((acc, t) => acc + t.length + 3, 0);

  for (const match of src.matchAll(tokenRe)) {
    const tok = match[0];
    if (tok.startsWith('<') && tok.endsWith('>')) {
      const closeM = tok.match(/^<\/\s*([a-zA-Z0-9-]+)\s*>$/);
      if (closeM) {
        const tag = closeM[1].toLowerCase();
        const idx = openTags.lastIndexOf(tag);
        if (idx !== -1) openTags.splice(idx, 1);
        if (out.length + tok.length + closingLen() <= targetBudget) {
          out += tok;
        } else {
          break;
        }
      } else {
        const openM = tok.match(/^<\s*([a-zA-Z0-9-]+)/);
        const tag = openM ? openM[1].toLowerCase() : null;
        const nextClosing = closingLen() + (tag ? tag.length + 3 : 0);
        if (out.length + tok.length + nextClosing <= targetBudget) {
          out += tok;
          if (tag && !tok.endsWith('/>')) openTags.push(tag);
        } else {
          break;
        }
      }
    } else {
      const avail = targetBudget - out.length - closingLen();
      if (avail <= 0) break;
      if (tok.length <= avail) {
        out += tok;
      } else if (tok.startsWith('&') && tok.endsWith(';')) {
        break;
      } else {
        let slice = tok.slice(0, avail);
        const lastCode = slice.charCodeAt(slice.length - 1);
        if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
          slice = slice.slice(0, -1);
        }
        out += slice;
        break;
      }
    }
  }

  let closed = out + suffix;
  for (let i = openTags.length - 1; i >= 0; i--) {
    closed += `</${openTags[i]}>`;
  }
  return closed;
}

export function formatBytes(bytes) {
  const safeBytes = Math.max(0, Number(bytes) || 0);
  if (safeBytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(safeBytes) / Math.log(1024)));
  return `${(safeBytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

export function parseJsonArray(raw) {
  if (Array.isArray(raw)) return [...raw];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function parseMetaSafe(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return String(raw);
  }
}

export function cleanMacroTrigger(trigger) {
  let clean = String(trigger || '').trim();
  if (!clean) return '';
  clean = clean.replace(/^[!！\s]+/, '');
  return `!${clean}`;
}

// Strips legacy HTML tags, (@username), [id], and appended direction lines from historical DB values.
export function stripLegacyFromName(raw, fallback = 'مخاطب') {
  if (!raw) return fallback;
  const firstLine = String(raw).split('\n')[0] || '';
  const cleaned = firstLine
    .replace(/<[^>]+>/g, '')
    .replace(/\(@[^)]+\)/g, '')
    .replace(/\[\s*-?\d+\s*\]/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

export function formatPlainName(entity, fallback = 'مخاطب') {
  if (!entity) return fallback;
  if (typeof entity === 'string') return stripLegacyFromName(entity, fallback);
  const full = [
    entity.first_name || entity.firstName,
    entity.last_name || entity.lastName,
  ].filter(Boolean).join(' ').trim();
  if (full) return full;
  if (entity.title && String(entity.title).trim()) return String(entity.title).trim();
  if (entity.name && String(entity.name).trim()) return stripLegacyFromName(entity.name, fallback);
  if (entity.username && String(entity.username).trim()) {
    return String(entity.username).replace(/^@+/, '').trim();
  }
  const id = entity.id ?? entity.chatId;
  return id ? `کاربر ${id}` : fallback;
}

function cleanTelegramUsername(raw) {
  const cleaned = String(raw || '').replace(/^@+/, '').trim();
  return /^[A-Za-z0-9_]{3,64}$/.test(cleaned) ? cleaned : '';
}

function mergeEntities(...entities) {
  const out = {};
  for (const e of entities) {
    if (!e || typeof e !== 'object') continue;
    if (!out.id && (e.id ?? e.chatId)) out.id = e.id ?? e.chatId;
    if (!out.first_name && (e.first_name || e.firstName)) out.first_name = e.first_name || e.firstName;
    if (!out.last_name && (e.last_name || e.lastName)) out.last_name = e.last_name || e.lastName;
    if (!out.title && e.title) out.title = e.title;
    if (!out.username && e.username) out.username = e.username;
  }
  return out;
}

// Clean clickable PV link: NEVER emits @username mention tags and NEVER tags OWNER_ID.
export function formatPvLink(entity, options = {}) {
  const showId = Boolean(options.showId);
  const fallbackName = options.fallbackName || 'مخاطب';
  const uid = Number(entity?.id ?? entity?.chatId ?? options.fallbackId ?? 0);

  if (OWNER_ID > 0 && uid === OWNER_ID && !options.forceLinkOwner) {
    return '<b>شما</b>';
  }

  const name = formatPlainName(entity, fallbackName);
  const safeName = escapeHtml(name);
  const username = cleanTelegramUsername(entity?.username ?? options.username);

  let linkHtml;
  if (username) {
    // https://t.me/<username> opens PV directly across all clients with ZERO @mention / text_mention tagging
    linkHtml = `<a href="https://t.me/${username}">${safeName}</a>`;
  } else if (Number.isSafeInteger(uid) && uid > 0) {
    linkHtml = `<a href="tg://user?id=${uid}">${safeName}</a>`;
  } else {
    linkHtml = `<b>${safeName}</b>`;
  }

  if (showId && Number.isSafeInteger(uid) && uid !== 0) {
    return `${linkHtml} · <code>${ltrToken(uid)}</code>`;
  }
  return linkHtml;
}

// Single-line, zero-duplication participant header for Business log cards.
export function formatLogParticipant(from, chat, options = {}) {
  const fromId = Number(from?.id ?? from?.chatId ?? options.fromId ?? 0);
  const chatId = Number(chat?.id ?? chat?.chatId ?? options.chatId ?? 0);
  const profile = options.profile || null;
  const linkOpts = {
    showId: Boolean(options.showId),
    fallbackId: chatId || fromId || null,
    fallbackName: options.fallbackName || 'مخاطب',
  };

  if (OWNER_ID > 0 && fromId === OWNER_ID) {
    const target = mergeEntities(chat, profile, chatId ? { id: chatId } : null);
    return `${ico.send} <b>شما</b> ← ${formatPvLink(target, linkOpts)}`;
  }

  // Group / supergroup chat where sender != chat
  if (chatId < 0 && fromId && fromId !== chatId) {
    const sender = mergeEntities(from, profile);
    const chatTitle = escapeHtml(formatPlainName(chat, 'گروه'));
    return `${ico.inbox} ${formatPvLink(sender, linkOpts)} در <b>${chatTitle}</b>`;
  }

  // 1-on-1 Business private chat (from and chat are the same person — show ONCE!)
  const merged = mergeEntities(from, chat, profile, (chatId || fromId) ? { id: chatId || fromId } : null);
  return `${ico.inbox} <b>مخاطب:</b> ${formatPvLink(merged, linkOpts)}`;
}

// Backwards-compatible aliases — guaranteed zero @username tagging and zero ID clutter by default.
export function formatUser(user, isSender = false, options = {}) {
  if (!user) return 'نامشخص';
  const uid = Number(user.id ?? user.chatId ?? 0);
  const link = formatPvLink(user, options);
  if (isSender) {
    return (OWNER_ID > 0 && uid === OWNER_ID)
      ? `${ico.send} <b>ارسالی توسط شما</b>`
      : `${ico.inbox} ${link}`;
  }
  return link;
}

export function formatChat(chat, options = {}) {
  if (!chat) return 'نامشخص';
  const cid = Number(chat.id ?? chat.chatId ?? 0);
  if (cid > 0) return formatPvLink(chat, options);
  const title = escapeHtml(formatPlainName(chat, 'چت'));
  return options.showId && cid ? `<b>${title}</b> · <code>${ltrToken(cid)}</code>` : `<b>${title}</b>`;
}

export function formatCustomerDisplayName(profile, fallbackId = '') {
  if (!profile) return fallbackId ? `#${fallbackId}` : 'مخاطب';
  return [profile.firstName, profile.lastName].filter(Boolean).join(' ')
    || (profile.username ? String(profile.username).replace(/^@+/, '') : '')
    || (fallbackId ? `#${fallbackId}` : 'مخاطب');
}

// Safe compact inline buttons for Log Supergroup cards (callback_data only — supergroups reject web_app buttons).
export function buildGroupQuickKeyboard(chatId, state = null) {
  const uid = Number(chatId);
  if (!Number.isSafeInteger(uid) || uid <= 0 || (OWNER_ID > 0 && uid === OWNER_ID)) return undefined;
  const vipLbl = state?.isVip ? '⭐ VIP ✓' : '⭐ VIP';
  const muteLbl = state?.isIgnored ? '🔕 بی‌صدا ✓' : '🔕 بی‌صدا';
  return cleanInlineKeyboard({
    inline_keyboard: [[
      { text: '📋 پرونده در پی‌وی', callback_data: `grp_dossier:${uid}` },
      { text: vipLbl, callback_data: `grp_vip:${uid}` },
      { text: muteLbl, callback_data: `grp_mute:${uid}` },
    ]],
  });
}

// Rich inline buttons for Owner DM private chat (supports web_app Mini App deep-link!).
export function buildDmQuickKeyboard(chatId, state = null) {
  const uid = Number(chatId);
  if (!Number.isSafeInteger(uid) || uid <= 0 || (OWNER_ID > 0 && uid === OWNER_ID)) return undefined;
  const vipLbl = state?.isVip ? '⭐ VIP ✓' : '⭐ VIP';
  const muteLbl = state?.isIgnored ? '🔕 بی‌صدا ✓' : '🔕 بی‌صدا';
  return cleanInlineKeyboard({
    inline_keyboard: [[
      { text: '🖥️ پرونده در وب', web_app: { url: `${WEB_URL}?tab=ledger&chatId=${uid}` } },
      { text: vipLbl, callback_data: `grp_vip:${uid}` },
      { text: muteLbl, callback_data: `grp_mute:${uid}` },
    ]],
  });
}
