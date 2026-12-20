// src/web/views/inbox.js: Live Chat 2.0 — Real-time incremental sync, inline media/voice players, day dividers, in-chat filter & multi-line composer.
import { callEndpoint } from '../core/api.js';
import { escapeHtml, formatBytesClean, highlightSegment, localizeServerMsg, skeletonHtml, triggerToast } from '../core/dom.js';
import { registerActions } from '../core/events.js';
import { t } from '../core/i18n.js';
import { nav, registerNav } from '../core/nav.js';
import { isFa, state } from '../core/state.js';

let inboxSearchTimer = null;
let inChatSearchTimer = null;
let activeCustomerObj = null;
let inboxMsgFilter = 'all';
let inboxInChatQuery = '';
let selectedMacroIdForMedia = 0;
let isSendingReply = false;
let isPollingInbox = false;
let newestDbId = 0;

// Bounded LRU Blob cache for inline photo thumbnails & voice/audio players (avoids RAM bloat)
const MAX_INLINE_MEDIA_CACHE = 20;
const inlineMediaBlobCache = new Map();
const inlineMediaLoading = new Set();

function dataUrlToObjectUrl(dataUrl, fallbackMime = 'application/octet-stream') {
  try {
    const commaIdx = String(dataUrl).indexOf(',');
    if (commaIdx < 0) return dataUrl;
    const mimeMatch = dataUrl.slice(0, commaIdx).match(/data:([^;]+);base64/i);
    const mime = mimeMatch ? mimeMatch[1] : fallbackMime;
    const bin = atob(dataUrl.slice(commaIdx + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return dataUrl;
  }
}

function storeInlineMediaBlob(dbId, url, mime) {
  if (inlineMediaBlobCache.has(dbId)) {
    const prev = inlineMediaBlobCache.get(dbId);
    if (prev?.url?.startsWith('blob:')) URL.revokeObjectURL(prev.url);
    inlineMediaBlobCache.delete(dbId);
  }
  if (inlineMediaBlobCache.size >= MAX_INLINE_MEDIA_CACHE) {
    const oldestKey = inlineMediaBlobCache.keys().next().value;
    const oldest = inlineMediaBlobCache.get(oldestKey);
    if (oldest?.url?.startsWith('blob:')) URL.revokeObjectURL(oldest.url);
    inlineMediaBlobCache.delete(oldestKey);
  }
  inlineMediaBlobCache.set(dbId, { url, mime });
}

function formatShortTime(tsSec) {
  if (!tsSec) return '';
  try {
    return new Date(tsSec * 1000).toLocaleString(isFa() ? 'fa-IR' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatBubbleClock(tsSec) {
  if (!tsSec) return '';
  try {
    return new Date(tsSec * 1000).toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Tehran',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

function formatDurationSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function getDayKeyTehran(tsSec) {
  if (!tsSec) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(new Date(tsSec * 1000));
  } catch {
    return new Date(tsSec * 1000).toISOString().slice(0, 10);
  }
}

function formatDayDividerLabel(tsSec) {
  const fa = isFa();
  const key = getDayKeyTehran(tsSec);
  const nowSec = Math.floor(Date.now() / 1000);
  const todayKey = getDayKeyTehran(nowSec);
  const yesterdayKey = getDayKeyTehran(nowSec - 86400);
  if (key === todayKey) return fa ? 'امروز' : 'Today';
  if (key === yesterdayKey) return fa ? 'دیروز' : 'Yesterday';
  try {
    return new Date(tsSec * 1000).toLocaleDateString(fa ? 'fa-IR' : 'en-US', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return key;
  }
}

function getInitials(name) {
  const clean = String(name || '').trim();
  if (!clean) return isFa() ? '؟' : '?';
  return clean.slice(0, 2).toUpperCase();
}

function isStreamNearBottom(stream) {
  if (!stream) return true;
  return (stream.scrollHeight - stream.scrollTop - stream.clientHeight) < 110;
}

function populateInboxMacroPicker() {
  const sel = document.getElementById('inbox-macro-picker');
  if (!sel) return;
  const fa = isFa();
  const macros = (state.macrosList || []).filter((m) => m.isEnabled !== false);
  sel.innerHTML = `<option value="">${fa ? '⚡️ درج سریع ماکرو...' : '⚡️ Quick Insert Macro...'}</option>` +
    macros.map((m) => {
      const mediaTag = m.mediaType && m.mediaType !== 'text' ? ` [${m.mediaType}]` : '';
      return `<option value="${m.id}">${escapeHtml(m.trigger)} — ${escapeHtml(m.title)}${escapeHtml(mediaTag)}</option>`;
    }).join('');
}

function renderThreadsList() {
  const listEl = document.getElementById('inbox-threads-list');
  if (!listEl) return;
  const fa = isFa();
  const threads = state.inboxThreads || [];

  if (!threads.length) {
    listEl.innerHTML = `<div class="empty-inline">${fa ? 'هیچ گفتگویی با این فیلتر یافت نشد.' : 'No conversations match this filter.'}</div>`;
    return;
  }

  const mediaLabels = fa
    ? { photo: '🖼 تصویر', video: '📹 ویدیو', voice: '🎤 ویس', video_note: '⭕️ ویدیو نوت', document: '📁 فایل', audio: '🎵 صوت', sticker: '🎭 استیکر' }
    : { photo: '🖼 Photo', video: '📹 Video', voice: '🎤 Voice', video_note: '⭕️ Video Note', document: '📁 File', audio: '🎵 Audio', sticker: '🎭 Sticker' };

  listEl.innerHTML = threads.map((th) => {
    const active = Number(state.inboxActiveChatId) === Number(th.chatId);
    const lm = th.lastMessage;
    const prefix = lm ? (lm.direction === 'out' ? (fa ? 'شما: ' : 'You: ') : '') : '';
    const previewBody = lm
      ? (lm.text || mediaLabels[lm.mediaType] || lm.mediaType)
      : (fa ? 'بدون پیام ثبت‌شده' : 'No messages yet');
    const timeStr = formatShortTime(lm?.at || th.lastSeenAt);

    const badges = [];
    if (th.isVip) badges.push('<span class="mini-badge vip">⭐ VIP</span>');
    if (th.isIgnored) badges.push(`<span class="mini-badge">${fa ? '🔕 بی‌صدا' : '🔕 Muted'}</span>`);
    if (th.totalDeleted > 0) badges.push(`<span class="mini-badge del">🗑 ${th.totalDeleted}</span>`);
    if (th.totalEdits > 0) badges.push(`<span class="mini-badge edit">✏️ ${th.totalEdits}</span>`);
    if (th.pendingReminders > 0) badges.push(`<span class="mini-badge ok">⏰ ${th.pendingReminders}</span>`);

    return `
      <button type="button" class="inbox-thread-item ${active ? 'active' : ''}" data-action="inbox:select" data-chat-id="${Number(th.chatId)}">
        <div class="inbox-avatar ${th.isVip ? 'vip' : ''}">${escapeHtml(getInitials(th.name))}</div>
        <div class="inbox-thread-body">
          <div class="inbox-thread-top">
            <span class="inbox-thread-name">${escapeHtml(th.name)}</span>
            <span class="inbox-thread-time mono">${escapeHtml(timeStr)}</span>
          </div>
          <div class="inbox-thread-preview ${lm?.isDeleted ? 'danger-text' : ''}">${escapeHtml(prefix + previewBody)}</div>
          ${badges.length ? `<div class="inbox-thread-badges">${badges.join('')}</div>` : ''}
        </div>
      </button>
    `;
  }).join('');
}

async function hydrateInlinePhotoThumbnails() {
  const imgs = document.querySelectorAll('#inbox-chat-stream img.chat-inline-img[data-lazy-dbid]');
  for (const img of imgs) {
    const dbId = Number(img.getAttribute('data-lazy-dbid'));
    if (!dbId) continue;
    img.removeAttribute('data-lazy-dbid');
    const cached = inlineMediaBlobCache.get(dbId);
    if (cached) {
      img.src = cached.url;
      img.style.display = 'block';
      continue;
    }
    if (inlineMediaLoading.has(dbId)) continue;
    inlineMediaLoading.add(dbId);
    callEndpoint('vaultMedia', { id: dbId })
      .then((res) => {
        const url = dataUrlToObjectUrl(res.dataUrl, res.mimeType);
        storeInlineMediaBlob(dbId, url, res.mimeType);
        const liveImg = document.querySelector(`#inbox-chat-stream img.chat-inline-img[data-db-id="${dbId}"]`);
        if (liveImg) {
          liveImg.src = url;
          liveImg.style.display = 'block';
        }
      })
      .catch(() => {})
      .finally(() => inlineMediaLoading.delete(dbId));
  }
}

function renderMediaBlock(m, fa, mediaLabels) {
  if (!m.mediaType || m.mediaType === 'text') return '';
  const dbId = Number(m.dbId);
  const cached = inlineMediaBlobCache.get(dbId);
  const sizePart = m.fileSize ? ` · ${formatBytesClean(m.fileSize)}` : '';
  const durPart = m.duration ? ` · ${formatDurationSec(m.duration)}` : '';
  const typeLabel = mediaLabels[m.mediaType] || m.mediaType;

  // 1. Inline Photo / Sticker Thumbnail
  if ((m.mediaType === 'photo' || m.mediaType === 'sticker') && m.hasMedia) {
    const autoFetch = !m.fileSize || m.fileSize <= 3 * 1024 * 1024;
    const srcAttr = cached ? `src="${cached.url}" style="display:block;"` : `style="display:none;" ${autoFetch ? `data-lazy-dbid="${dbId}"` : ''}`;
    return `
      <div class="chat-media-wrap">
        <img class="chat-inline-img ${m.mediaType === 'sticker' ? 'is-sticker' : ''}" data-action="inbox:preview-media" data-db-id="${dbId}" alt="${escapeHtml(m.fileName || typeLabel)}" ${srcAttr}>
        <div class="chat-media-bar">
          <span class="mini-badge">${escapeHtml(typeLabel)}${escapeHtml(sizePart)}</span>
          <button type="button" class="btn btn-subtle btn-xs" data-action="inbox:preview-media" data-db-id="${dbId}">${fa ? '🔍 بزرگ‌نمایی' : '🔍 Zoom'}</button>
        </div>
      </div>
    `;
  }

  // 2. Inline Voice / Audio Player
  if ((m.mediaType === 'voice' || m.mediaType === 'audio') && m.hasMedia) {
    if (cached) {
      return `
        <div class="chat-audio-box">
          ${m.audioTitle ? `<div class="chat-audio-title">${escapeHtml(m.audioTitle)}</div>` : ''}
          <audio controls src="${cached.url}" class="chat-inline-audio"></audio>
          <div class="muted-meta mono" style="font-size:11px;">${escapeHtml(typeLabel)}${escapeHtml(durPart)}${escapeHtml(sizePart)}</div>
        </div>
      `;
    }
    return `
      <div class="chat-media-card" id="inbox-audio-slot-${dbId}">
        <button type="button" class="chat-play-btn" data-action="inbox:play-audio" data-db-id="${dbId}" aria-label="${fa ? 'پخش صوت' : 'Play audio'}">▶</button>
        <div class="chat-media-card-info">
          <div class="chat-media-card-title">${escapeHtml(m.audioTitle || typeLabel)}</div>
          <div class="chat-media-card-sub mono" dir="ltr">${escapeHtml((m.duration ? formatDurationSec(m.duration) : '--:--') + sizePart)}</div>
        </div>
      </div>
    `;
  }

  // 3. Video / Video Note / Document / GIF Card
  return `
    <div class="chat-media-card">
      <div class="chat-media-card-info">
        <div class="chat-media-card-title">${escapeHtml(m.fileName || typeLabel)}</div>
        <div class="chat-media-card-sub mono" dir="ltr">${escapeHtml(typeLabel + durPart + sizePart)}</div>
      </div>
      ${m.hasMedia ? `<button type="button" class="btn btn-subtle btn-xs" data-action="inbox:preview-media" data-db-id="${dbId}">${fa ? '👁 پخش / نمایش' : '👁 Open'}</button>` : ''}
    </div>
  `;
}

function updateChatHeader(customer) {
  if (customer) activeCustomerObj = customer;
  const c = activeCustomerObj;
  const fa = isFa();
  const nameEl = document.getElementById('inbox-active-name');
  const metaEl = document.getElementById('inbox-active-meta');
  const actionsEl = document.getElementById('inbox-chat-actions');
  const subbarEl = document.getElementById('inbox-subbar');
  const liveEl = document.getElementById('inbox-live-indicator');
  const composerEl = document.getElementById('inbox-composer');
  const vipBtn = document.getElementById('btn-inbox-vip');
  const muteBtn = document.getElementById('btn-inbox-mute');
  const stageSel = document.getElementById('inbox-stage-select');

  if (c) {
    if (nameEl) nameEl.innerText = c.name || `#${c.chatId}`;
    if (metaEl) {
      const parts = [
        c.username ? `@${c.username}` : `#${c.chatId}`,
        `${c.totalMessages || 0} ${fa ? 'پیام' : 'msgs'}`,
        c.totalDeleted ? `${c.totalDeleted} ${fa ? 'حذف' : 'del'}` : '',
        c.totalEdits ? `${c.totalEdits} ${fa ? 'ویرایش' : 'edit'}` : '',
        c.isVip ? '⭐ VIP' : '',
        c.isIgnored ? (fa ? '🔕 بی‌صدا' : '🔕 Muted') : '',
      ].filter(Boolean);
      metaEl.innerText = parts.join(' · ');
    }
    if (vipBtn) vipBtn.innerText = c.isVip ? (fa ? '⭐ لغو VIP' : '⭐ Un-VIP') : '☆ VIP';
    if (muteBtn) muteBtn.innerText = c.isIgnored ? (fa ? '🔔 باصدا' : '🔔 Unmute') : '🔕';
    if (stageSel && document.activeElement !== stageSel) stageSel.value = c.pipelineStage || 'active';
  }

  if (liveEl) liveEl.style.display = c ? 'inline-flex' : 'none';
  if (actionsEl) actionsEl.style.display = c ? 'flex' : 'none';
  if (subbarEl) subbarEl.style.display = c ? 'flex' : 'none';
  if (composerEl) composerEl.style.display = (c && state.myRole !== 'viewer') ? 'flex' : 'none';
}

function renderChatStream(customer, scrollToBottom = true) {
  const stream = document.getElementById('inbox-chat-stream');
  if (!stream) return;
  updateChatHeader(customer);

  const fa = isFa();
  const allMsgs = state.inboxMessages || [];
  const q = inboxInChatQuery.trim().toLowerCase();
  const msgs = allMsgs.filter((m) => {
    if (inboxMsgFilter === 'deleted' && !m.isDeleted) return false;
    if (inboxMsgFilter === 'edited' && !m.isEdited) return false;
    if (inboxMsgFilter === 'media' && (!m.mediaType || m.mediaType === 'text')) return false;
    if (q) {
      const hay = `${m.text || ''} ${m.fileName || ''} ${(m.edits || []).map((e) => e.oldText).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!msgs.length) {
    stream.innerHTML = `<div class="empty-inline">${
      allMsgs.length > 0
        ? (fa ? 'پیامی با این فیلتر یا جستجو در گفتگو یافت نشد.' : 'No messages in this chat match your filter.')
        : (fa ? 'پیامی در این گفتگو ثبت نشده است.' : 'No archived messages in this conversation.')
    }</div>`;
    return;
  }

  const mediaLabels = fa
    ? { photo: '🖼 تصویر', video: '📹 ویدیو', voice: '🎤 پیام صوتی', video_note: '⭕️ ویدیوی دایره‌ای', document: '📁 سند', audio: '🎵 صوت', animation: '🎞 گیف', sticker: '🎭 استیکر' }
    : { photo: '🖼 Photo', video: '📹 Video', voice: '🎤 Voice', video_note: '⭕️ Video Note', document: '📁 File', audio: '🎵 Audio', animation: '🎞 GIF', sticker: '🎭 Sticker' };

  const loadOlderBtn = (state.inboxHasMore && inboxMsgFilter === 'all' && !q)
    ? `<div style="text-align:center;margin-bottom:6px;"><button type="button" class="btn btn-subtle btn-xs" data-action="inbox:load-older">${fa ? '⬆️ بارگذاری پیام‌های قدیمی‌تر' : '⬆️ Load older messages'}</button></div>`
    : '';

  let lastDayKey = '';
  const canVault = state.myRole !== 'viewer' && state.inboxActiveChatId;

  const bubblesHtml = msgs.map((m) => {
    const dayKey = getDayKeyTehran(m.createdAt);
    let dividerHtml = '';
    if (dayKey && dayKey !== lastDayKey) {
      lastDayKey = dayKey;
      dividerHtml = `<div class="chat-day-divider"><span>${escapeHtml(formatDayDividerLabel(m.createdAt))}</span></div>`;
    }

    const dir = m.direction === 'out' ? 'out' : 'in';
    const flags = [];
    if (m.isDeleted) flags.push(`<span class="mini-badge del">${fa ? '🗑 حذف‌شده' : '🗑 Deleted'}</span>`);
    if (m.isEdited) flags.push(`<span class="mini-badge edit">${fa ? '✏️ ویرایش‌شده' : '✏️ Edited'}</span>`);
    if (m.isProtectedOrTimed) flags.push(`<span class="mini-badge vip">${fa ? '🔒 گاوصندوق' : '🔒 Vaulted'}</span>`);

    const replyHtml = m.replyTo
      ? `<div class="chat-reply-quote">
          <strong>↩️ ${escapeHtml(m.replyTo.from || (fa ? 'پیام قبلی' : 'Reply'))}</strong>
          <span>${escapeHtml(m.replyTo.text || `#${m.replyTo.messageId || ''}`)}</span>
        </div>`
      : '';

    const mediaPart = renderMediaBlock(m, fa, mediaLabels);
    const cleanBodyText = m.text || (m.mediaType === 'text' ? (fa ? '(بدون متن)' : '(No text)') : '');
    const bodyHtml = cleanBodyText ? `<div class="chat-bubble-text">${escapeHtml(cleanBodyText)}</div>` : '';

    const diffPart = Array.isArray(m.edits) && m.edits.length > 0
      ? m.edits.map((ed) => `<div class="chat-bubble-diff"><strong>${fa ? 'متن قبلی:' : 'Before:'}</strong> ${escapeHtml(ed.oldText)}</div>`).join('')
      : '';

    const reactPart = Array.isArray(m.reactions) && m.reactions.length > 0
      ? `<span class="chat-reactions-pill">${m.reactions.map((r) => escapeHtml(r.emoji || '👍')).join(' ')}</span>`
      : '';

    const quickTools = `
      <span class="chat-bubble-quick-btns">
        ${m.text ? `<button type="button" class="chat-mini-tool" data-action="inbox:copy-msg" data-db-id="${Number(m.dbId)}" title="${fa ? 'کپی متن' : 'Copy text'}">📋</button>` : ''}
        ${(canVault && !m.isProtectedOrTimed) ? `<button type="button" class="chat-mini-tool" data-action="drawer:vault-msg" data-chat-id="${Number(state.inboxActiveChatId)}" data-db-id="${Number(m.dbId)}" data-msg-id="${Number(m.messageId || 0)}" title="${fa ? 'قفل در گاوصندوق' : 'Lock in Vault'}">📌</button>` : ''}
      </span>
    `;

    return `
      ${dividerHtml}
      <div class="chat-bubble-row ${dir}" data-msg-dbid="${Number(m.dbId)}">
        <div class="chat-bubble ${m.isDeleted ? 'is-deleted' : ''}">
          ${flags.length ? `<div class="chat-bubble-flags">${flags.join('')}</div>` : ''}
          ${replyHtml}
          ${mediaPart}
          ${bodyHtml}
          ${diffPart}
          <div class="chat-bubble-foot">
            <span class="mono">#${Number(m.messageId || m.dbId)} · ${escapeHtml(formatBubbleClock(m.createdAt))}${dir === 'out' ? ' ✓✓' : ''}</span>
            <span style="display:inline-flex;align-items:center;gap:6px;">${reactPart}${quickTools}</span>
          </div>
        </div>
      </div>
    `;
  }).join('');

  const prevScrollTop = stream.scrollTop;
  stream.innerHTML = loadOlderBtn + bubblesHtml;
  if (scrollToBottom) {
    stream.scrollTop = stream.scrollHeight;
    const jumpBtn = document.getElementById('inbox-new-jump');
    if (jumpBtn) jumpBtn.style.display = 'none';
  } else {
    stream.scrollTop = prevScrollTop;
  }

  hydrateInlinePhotoThumbnails();
}

export async function loadInboxThreads(autoSelectFirst = true, silent = false) {
  const listEl = document.getElementById('inbox-threads-list');
  if (listEl && !silent) listEl.innerHTML = skeletonHtml(6);
  try {
    const res = await callEndpoint('getCustomers', {
      action: 'getInboxThreads',
      filter: state.inboxFilter,
      query: state.inboxSearch,
      limit: 40,
    }, { bypassCache: silent });
    state.inboxThreads = res.threads || [];
    renderThreadsList();

    if (autoSelectFirst && !state.inboxActiveChatId && state.inboxThreads.length > 0) {
      await openInboxThread(state.inboxThreads[0].chatId, false);
    }
  } catch (err) {
    if (listEl && !silent) listEl.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

export async function openInboxThread(chatId, openMobileChat = true) {
  const uid = Number(chatId);
  if (!uid) return;
  state.inboxActiveChatId = uid;
  inboxMsgFilter = 'all';
  inboxInChatQuery = '';
  const searchEl = document.getElementById('inbox-inchat-search');
  if (searchEl) searchEl.value = '';
  highlightSegment('seg-inbox-msg-filter', 'all');
  renderThreadsList();

  const shell = document.getElementById('inbox-shell');
  if (shell && openMobileChat) shell.classList.add('mobile-chat-open');

  const stream = document.getElementById('inbox-chat-stream');
  if (stream) stream.innerHTML = skeletonHtml(5);

  try {
    const res = await callEndpoint('getCustomers', {
      action: 'getThreadMessages',
      chatId: uid,
      limit: 50,
    }, { bypassCache: true });
    state.inboxMessages = res.messages || [];
    state.inboxHasMore = Boolean(res.hasMore);
    state.inboxOldestDbId = res.oldestDbId || null;
    newestDbId = Number(res.newestDbId || (state.inboxMessages[state.inboxMessages.length - 1]?.dbId) || 0);
    renderChatStream(res.customer, true);
  } catch (err) {
    if (stream) stream.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

// Real-Time Silent Poll (every 6s when tab-inbox is active & visible — zero flicker!)
export async function pollActiveInbox() {
  if (isPollingInbox || isSendingReply || state.currentActiveView !== 'tab-inbox') return;
  isPollingInbox = true;
  try {
    await loadInboxThreads(false, true);
    const uid = Number(state.inboxActiveChatId);
    if (!uid) return;

    const stream = document.getElementById('inbox-chat-stream');
    const wasNearBottom = isStreamNearBottom(stream);

    const res = await callEndpoint('getCustomers', {
      action: 'getThreadMessages',
      chatId: uid,
      afterId: newestDbId > 0 ? newestDbId : undefined,
      limit: 50,
    }, { bypassCache: true });

    if (Number(state.inboxActiveChatId) !== uid) return;

    let changed = false;
    if (!res.incremental) {
      const prevLen = (state.inboxMessages || []).length;
      state.inboxMessages = res.messages || [];
      newestDbId = Number(res.newestDbId || 0);
      if (state.inboxMessages.length !== prevLen) changed = true;
    } else {
      // 1. Merge any new messages
      const existingIds = new Set((state.inboxMessages || []).map((m) => Number(m.dbId)));
      const incoming = (res.messages || []).filter((m) => !existingIds.has(Number(m.dbId)));
      if (incoming.length > 0) {
        state.inboxMessages = [...(state.inboxMessages || []), ...incoming];
        newestDbId = Number(res.newestDbId || incoming[incoming.length - 1].dbId || newestDbId);
        changed = true;
      }

      // 2. Apply live status diffs (deletions, edits, vaulting, reactions) in-place!
      if (Array.isArray(res.recentUpdates) && res.recentUpdates.length > 0) {
        const updateById = new Map(res.recentUpdates.map((u) => [Number(u.dbId), u]));
        for (const msg of state.inboxMessages || []) {
          const upd = updateById.get(Number(msg.dbId));
          if (!upd) continue;
          const prevSig = `${msg.isDeleted}:${msg.isEdited}:${msg.isProtectedOrTimed}:${(msg.reactions || []).length}:${msg.text}`;
          const nextSig = `${upd.isDeleted}:${upd.isEdited}:${upd.isProtectedOrTimed}:${(upd.reactions || []).length}:${upd.text}`;
          if (prevSig !== nextSig) {
            msg.isDeleted = upd.isDeleted;
            msg.isEdited = upd.isEdited;
            msg.isProtectedOrTimed = upd.isProtectedOrTimed;
            msg.reactions = upd.reactions;
            if (upd.text) msg.text = upd.text;
            if (upd.edits?.length) msg.edits = upd.edits;
            changed = true;
          }
        }
      }
    }

    if (res.customer) updateChatHeader(res.customer);
    if (changed) {
      renderChatStream(res.customer, wasNearBottom);
      if (!wasNearBottom) {
        const jumpBtn = document.getElementById('inbox-new-jump');
        if (jumpBtn) jumpBtn.style.display = 'inline-flex';
      }
    }
  } catch {
    // Silent background sync swallows transient network blips
  } finally {
    isPollingInbox = false;
  }
}

function autoResizeComposer(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(112, Math.max(38, el.scrollHeight))}px`;
}

async function sendInboxReply(macroIdOverride = 0) {
  const uid = state.inboxActiveChatId;
  if (!uid || isSendingReply) return;
  const input = document.getElementById('inbox-reply-input');
  const sendBtn = document.getElementById('btn-inbox-send');
  const ttlSel = document.getElementById('inbox-ttl-select');
  const text = input?.value.trim() || '';
  const ttl = Number(ttlSel?.value || 0) || 0;
  if (!text && !macroIdOverride) return;

  isSendingReply = true;
  if (sendBtn) sendBtn.disabled = true;
  try {
    const res = await callEndpoint('updateCustomer', {
      action: 'sendDirectReply',
      chatId: uid,
      text: macroIdOverride ? undefined : text,
      macroId: macroIdOverride || undefined,
      selfDestructSec: ttl > 0 ? ttl : undefined,
    });
    if (input && !macroIdOverride) {
      input.value = '';
      autoResizeComposer(input);
    }
    selectedMacroIdForMedia = 0;
    const sendMacroBtn = document.getElementById('btn-inbox-send-macro');
    if (sendMacroBtn) sendMacroBtn.style.display = 'none';
    const picker = document.getElementById('inbox-macro-picker');
    if (picker) picker.value = '';

    triggerToast(localizeServerMsg(res.message, isFa() ? 'پیام ارسال شد' : 'Reply sent'));
    isSendingReply = false;
    await pollActiveInbox();
    const stream = document.getElementById('inbox-chat-stream');
    if (stream) stream.scrollTop = stream.scrollHeight;
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  } finally {
    isSendingReply = false;
    if (sendBtn) sendBtn.disabled = false;
  }
}

export async function loadInboxTab(targetChatId = null) {
  if (!state.macrosList.length) {
    await nav.loadMacroDeck(true).catch(() => {});
  }
  populateInboxMacroPicker();
  const effectiveChatId = targetChatId || state.inboxActiveChatId;
  await loadInboxThreads(!effectiveChatId);
  if (effectiveChatId) {
    await openInboxThread(effectiveChatId, Boolean(targetChatId));
  }
}

registerNav({ loadInboxTab, openInboxThread, pollActiveInbox });

registerActions({
  'inbox:search': () => {
    clearTimeout(inboxSearchTimer);
    inboxSearchTimer = setTimeout(() => {
      state.inboxSearch = document.getElementById('inbox-search-input')?.value.trim() || '';
      loadInboxThreads(false);
    }, 240);
  },
  'inbox:filter': (el) => {
    state.inboxFilter = el.dataset.val || 'all';
    document.querySelectorAll('#inbox-filter-pills .inbox-pill').forEach((b) => {
      b.classList.toggle('active', b.dataset.val === state.inboxFilter);
    });
    loadInboxThreads(false);
  },
  'inbox:msg-filter': (el) => {
    inboxMsgFilter = el.dataset.val || 'all';
    highlightSegment('seg-inbox-msg-filter', inboxMsgFilter);
    renderChatStream(activeCustomerObj, true);
  },
  'inbox:inchat-search': (el) => {
    clearTimeout(inChatSearchTimer);
    inChatSearchTimer = setTimeout(() => {
      inboxInChatQuery = el?.value || '';
      renderChatStream(activeCustomerObj, false);
    }, 150);
  },
  'inbox:jump-bottom': () => {
    const stream = document.getElementById('inbox-chat-stream');
    if (stream) stream.scrollTop = stream.scrollHeight;
    const jumpBtn = document.getElementById('inbox-new-jump');
    if (jumpBtn) jumpBtn.style.display = 'none';
  },
  'inbox:select': (el) => openInboxThread(Number(el.dataset.chatId), true),
  'inbox:mobile-back': () => {
    document.getElementById('inbox-shell')?.classList.remove('mobile-chat-open');
  },
  'inbox:refresh-chat': () => {
    if (state.inboxActiveChatId) openInboxThread(state.inboxActiveChatId, true);
  },
  'inbox:load-older': async () => {
    if (!state.inboxActiveChatId || !state.inboxOldestDbId) return;
    try {
      const res = await callEndpoint('getCustomers', {
        action: 'getThreadMessages',
        chatId: state.inboxActiveChatId,
        beforeId: state.inboxOldestDbId,
        limit: 50,
      }, { bypassCache: true });
      const older = res.messages || [];
      state.inboxMessages = [...older, ...(state.inboxMessages || [])];
      state.inboxHasMore = Boolean(res.hasMore);
      state.inboxOldestDbId = res.oldestDbId || null;
      renderChatStream(res.customer, false);
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'inbox:pick-macro': (el) => {
    const id = Number(el.value);
    const sendMacroBtn = document.getElementById('btn-inbox-send-macro');
    if (!id) {
      selectedMacroIdForMedia = 0;
      if (sendMacroBtn) sendMacroBtn.style.display = 'none';
      return;
    }
    const m = (state.macrosList || []).find((x) => Number(x.id) === id);
    const input = document.getElementById('inbox-reply-input');
    if (m) {
      selectedMacroIdForMedia = m.id;
      if (sendMacroBtn) sendMacroBtn.style.display = 'inline-flex';
      if (input) {
        input.value = m.content || '';
        autoResizeComposer(input);
        input.focus();
      }
    }
  },
  'inbox:send-macro': () => {
    if (selectedMacroIdForMedia > 0) sendInboxReply(selectedMacroIdForMedia);
  },
  'inbox:composer-input': (el) => autoResizeComposer(el),
  'inbox:composer-key': (_el, e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendInboxReply(0);
    }
  },
  'inbox:send': () => sendInboxReply(0),
  'inbox:play-audio': async (el) => {
    const dbId = Number(el.dataset.dbId);
    if (!dbId) return;
    el.disabled = true;
    el.innerText = '⏳';
    try {
      let cached = inlineMediaBlobCache.get(dbId);
      if (!cached) {
        const res = await callEndpoint('vaultMedia', { id: dbId });
        const url = dataUrlToObjectUrl(res.dataUrl, res.mimeType);
        storeInlineMediaBlob(dbId, url, res.mimeType);
        cached = inlineMediaBlobCache.get(dbId);
      }
      const slot = document.getElementById(`inbox-audio-slot-${dbId}`);
      if (slot && cached) {
        slot.outerHTML = `<div class="chat-audio-box"><audio controls autoplay src="${cached.url}" class="chat-inline-audio"></audio></div>`;
      }
    } catch (err) {
      el.disabled = false;
      el.innerText = '▶';
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'inbox:copy-msg': (el) => {
    const dbId = Number(el.dataset.dbId);
    const msg = (state.inboxMessages || []).find((m) => Number(m.dbId) === dbId);
    if (msg?.text) {
      navigator.clipboard?.writeText(msg.text).then(() => triggerToast(t('toastCopied'))).catch(() => {});
    }
  },
  'inbox:toggle-vip': async () => {
    const uid = state.inboxActiveChatId;
    if (!uid) return;
    try {
      const res = await callEndpoint('updateCustomer', { chatId: uid, toggleVip: true });
      if (activeCustomerObj && res.customer) activeCustomerObj.isVip = res.customer.isVip;
      updateChatHeader(activeCustomerObj);
      loadInboxThreads(false, true);
      triggerToast(isFa() ? 'وضعیت VIP تغییر کرد' : 'VIP status updated');
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'inbox:toggle-mute': async () => {
    const uid = state.inboxActiveChatId;
    if (!uid) return;
    try {
      const res = await callEndpoint('updateCustomer', { chatId: uid, toggleIgnore: true });
      if (activeCustomerObj && res.customer) activeCustomerObj.isIgnored = res.customer.isIgnored;
      updateChatHeader(activeCustomerObj);
      loadInboxThreads(false, true);
      triggerToast(t('toastSaved'));
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'inbox:set-stage': async (el) => {
    const uid = state.inboxActiveChatId;
    if (!uid || !el.value) return;
    try {
      await callEndpoint('updateCustomer', { chatId: uid, pipelineStage: el.value });
      if (activeCustomerObj) activeCustomerObj.pipelineStage = el.value;
      triggerToast(t('toastSaved'));
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'inbox:quick-rem1h': async () => {
    const uid = state.inboxActiveChatId;
    if (!uid) return;
    try {
      const text = isFa()
        ? `پیگیری سریع گفتگوی ${activeCustomerObj?.name || uid}`
        : `Quick follow-up with ${activeCustomerObj?.name || uid}`;
      await callEndpoint('updateCustomer', { action: 'addReminder', chatId: uid, offsetSec: 3600, text });
      loadInboxThreads(false, true);
      triggerToast(isFa() ? 'یادآور ۱ ساعت دیگر ثبت شد ⏰' : '1-hour follow-up reminder added ⏰');
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'inbox:open-dossier': () => {
    if (state.inboxActiveChatId) nav.openCustomerDrawer(state.inboxActiveChatId);
  },
  'inbox:preview-media': (el) => {
    const dbId = Number(el.dataset.dbId);
    if (dbId && nav.openVaultPreviewById) {
      nav.openVaultPreviewById(dbId);
    }
  },
});
