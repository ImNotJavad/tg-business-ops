// src/web/views/archive.js: Global Archive Search, Timed Media Vault & Blob-cached Vault Media Preview.
import { callEndpoint } from '../core/api.js';
import { escapeHtml, formatBytesClean, highlightSegment, localizeServerMsg, openConfirmModal, skeletonHtml, triggerToast } from '../core/dom.js';
import { registerActions } from '../core/events.js';
import { t } from '../core/i18n.js';
import { nav, registerNav } from '../core/nav.js';
import { isFa, state } from '../core/state.js';

let archiveSearchDebounceTimer = null;
let vaultSearchDebounceTimer = null;

// Bounded LRU ObjectURL cache (converts base64 dataUrl to binary Blob URLs to avoid multi-MB RAM bloat)
const MAX_VAULT_CACHE = 12;
const vaultPreviewCache = new Map();

function dataUrlToBlobUrl(dataUrl, fallbackMime = 'application/octet-stream') {
  try {
    const commaIdx = String(dataUrl).indexOf(',');
    if (commaIdx < 0) return dataUrl;
    const header = dataUrl.slice(0, commaIdx);
    const mimeMatch = header.match(/data:([^;]+);base64/i);
    const mime = mimeMatch ? mimeMatch[1] : fallbackMime;
    const bin = atob(dataUrl.slice(commaIdx + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return dataUrl;
  }
}

function cacheVaultPreview(itemId, entry) {
  if (vaultPreviewCache.has(itemId)) {
    const prev = vaultPreviewCache.get(itemId);
    if (prev?.objectUrl?.startsWith('blob:')) URL.revokeObjectURL(prev.objectUrl);
    vaultPreviewCache.delete(itemId);
  }
  if (vaultPreviewCache.size >= MAX_VAULT_CACHE) {
    const oldestKey = vaultPreviewCache.keys().next().value;
    const oldest = vaultPreviewCache.get(oldestKey);
    if (oldest?.objectUrl?.startsWith('blob:')) URL.revokeObjectURL(oldest.objectUrl);
    vaultPreviewCache.delete(oldestKey);
  }
  vaultPreviewCache.set(itemId, entry);
}

export function switchArchiveSubMode(mode) {
  state.archiveSubMode = mode === 'vault' ? 'vault' : 'search';
  highlightSegment('seg-archive-mode', state.archiveSubMode);
  const searchPane = document.getElementById('archive-search-pane');
  const vaultPane = document.getElementById('archive-vault-pane');
  if (searchPane) searchPane.style.display = state.archiveSubMode === 'search' ? 'block' : 'none';
  if (vaultPane) vaultPane.style.display = state.archiveSubMode === 'vault' ? 'block' : 'none';
  if (state.archiveSubMode === 'vault') loadTimedVault();
  else loadArchiveSearch();
}

export async function loadArchiveSearch() {
  const container = document.getElementById('archive-search-results');
  const summaryEl = document.getElementById('archive-search-summary');
  if (!container) return;
  const fa = isFa();
  container.innerHTML = skeletonHtml(5);

  const query = document.getElementById('archive-search-input')?.value.trim() || '';
  const mediaType = document.getElementById('archive-media-select')?.value || 'all';
  const chatId = document.getElementById('archive-customer-select')?.value || '';
  const fromDate = document.getElementById('archive-from-date')?.value || '';
  const toDate = document.getElementById('archive-to-date')?.value || '';

  try {
    const data = await callEndpoint('archiveOps', {
      action: 'search',
      query,
      status: state.archiveStatusFilter,
      mediaType,
      chatId: chatId ? Number(chatId) : undefined,
      from: fromDate || undefined,
      to: toDate || undefined,
      page: state.archivePage || 1,
      limit: 30,
      includeCustomers: !state.archiveCustomersLoaded,
    });
    state.archiveItems = data.items || [];
    state.archivePage = Number(data.page || 1);
    state.archiveTotalPages = Number(data.totalPages || Math.ceil((data.total || 0) / 30) || 1);

    const pag = document.getElementById('archive-pagination');
    if (pag) pag.style.display = state.archiveTotalPages > 1 ? 'flex' : 'none';
    const pagStatus = document.getElementById('archive-page-status');
    if (pagStatus) pagStatus.innerText = fa ? `صفحه ${state.archivePage} از ${state.archiveTotalPages}` : `Page ${state.archivePage} of ${state.archiveTotalPages}`;
    const prevBtn = document.getElementById('btn-archive-prev');
    const nextBtn = document.getElementById('btn-archive-next');
    if (prevBtn) prevBtn.disabled = state.archivePage <= 1;
    if (nextBtn) nextBtn.disabled = state.archivePage >= state.archiveTotalPages;

    const custSel = document.getElementById('archive-customer-select');
    if (custSel && Array.isArray(data.customers)) {
      state.archiveCustomersLoaded = true;
      const currentVal = custSel.value;
      const defaultOpt = `<option value="">${fa ? 'همه مخاطبان' : 'All Contacts'}</option>`;
      custSel.innerHTML = defaultOpt + data.customers.map((c) => `<option value="${c.chatId}">${escapeHtml(c.name)}</option>`).join('');
      custSel.value = currentVal;
    }

    const c = data.counts || { all: 0, deleted: 0, edited: 0, timed: 0 };
    if (summaryEl) {
      summaryEl.innerHTML = fa
        ? `نمایش <span class="mono">${data.total}</span> نتیجه · کل آرشیو: <span class="mono">${c.all}</span> · حذف‌شده: <span class="mono">${c.deleted}</span> · ویرایش‌شده: <span class="mono">${c.edited}</span> · زمان‌دار: <span class="mono">${c.timed}</span>`
        : `Showing <span class="mono">${data.total}</span> results · Total: <span class="mono">${c.all}</span> · Deleted: <span class="mono">${c.deleted}</span> · Edited: <span class="mono">${c.edited}</span> · Timed: <span class="mono">${c.timed}</span>`;
    }

    if (state.archiveItems.length === 0) {
      container.innerHTML = `<div class="empty-inline">${fa ? 'هیچ پیامی با فیلترهای انتخاب‌شده یافت نشد.' : 'No archived messages matched the selected filters.'}</div>`;
      return;
    }

    const statusMeta = {
      archived: { fa: 'بایگانی‌شده', en: 'Archived', cls: '' },
      edited: { fa: 'ویرایش‌شده', en: 'Edited', cls: 'status-warn' },
      deleted: { fa: 'حذف‌شده', en: 'Deleted', cls: 'status-danger' },
      timed_vaulted: { fa: 'زمان‌دار (گاوصندوق)', en: 'Vaulted Timed', cls: 'status-ok' },
    };
    const mediaLabels = fa
      ? { text: 'متن', photo: 'تصویر', video: 'ویدیو', voice: 'ویس', video_note: 'ویدیو نوت', document: 'سند' }
      : { text: 'Text', photo: 'Photo', video: 'Video', voice: 'Voice', video_note: 'Video Note', document: 'Doc' };

    const canDel = state.myRole === 'owner' || state.myRole === 'admin';
    const canVault = state.myRole !== 'viewer';
    container.innerHTML = state.archiveItems.map((m) => {
      const st = statusMeta[m.status] || statusMeta.archived;
      const dt = new Date((m.createdAt || 0) * 1000).toLocaleString(fa ? 'fa-IR' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const dir = m.direction === 'out' ? (fa ? 'خروجی' : 'Sent') : (fa ? 'ورودی' : 'Received');
      const mLabel = mediaLabels[m.mediaType] || m.mediaType;
      const filePart = m.fileName ? ` · <span class="mono" dir="ltr">${escapeHtml(m.fileName)}</span> (<span class="mono" dir="ltr">${escapeHtml(m.formattedSize)}</span>)` : '';
      const editsHtml = Array.isArray(m.edits) && m.edits.length > 0
        ? `<div class="dossier-edit-list">${m.edits.map((ed) => `<div class="dossier-msg-diff">${escapeHtml(ed.oldText)}</div>`).join('')}</div>`
        : (m.oldText ? `<div class="dossier-msg-diff">${escapeHtml(m.oldText)}</div>` : '');
      const reactHtml = Array.isArray(m.reactions) && m.reactions.length > 0
        ? `<div class="muted-meta" style="margin-top:4px;">${m.reactions.map((r) => escapeHtml(r.emoji || '👍')).join(' ')}</div>`
        : '';
      const connChip = m.connectionId ? ` · conn:${escapeHtml(String(m.connectionId).slice(0, 10))}…` : '';
      const dbId = Number(m.dbId || m.id || 0);
      const msgId = Number(m.messageId || 0);
      const vaultBtn = (canVault && m.status !== 'timed_vaulted')
        ? `<button type="button" class="btn btn-subtle btn-xs" data-action="drawer:vault-msg" data-chat-id="${Number(m.chatId)}" data-db-id="${dbId}" data-msg-id="${msgId}">📌 ${fa ? 'گاوصندوق' : 'Vault'}</button>`
        : '';
      return `
        <div class="archive-row">
          <div class="archive-row-head">
            <div class="archive-row-who">
              <strong>${escapeHtml(m.customerName)}</strong>
              ${m.customerUsername ? `<span class="muted-meta mono" dir="ltr">@${escapeHtml(m.customerUsername)}</span>` : ''}
              <span class="muted-meta">·</span>
              <span class="status-text ${st.cls}">${fa ? st.fa : st.en}</span>
              <span class="muted-meta">· ${escapeHtml(mLabel)} · ${dir}</span>
            </div>
            <div class="archive-row-actions">
              <span class="muted-meta mono">${escapeHtml(dt)}</span>
              <button type="button" class="btn btn-subtle btn-xs" data-action="archive:open-customer" data-chat-id="${Number(m.chatId)}">${fa ? 'باز کردن پرونده' : 'Open Dossier'}</button>
              ${vaultBtn}
              ${canDel ? `<button type="button" class="btn btn-outline-danger btn-xs" data-action="archive:del-msg" data-chat-id="${Number(m.chatId)}" data-db-id="${dbId}" data-msg-id="${msgId}">${fa ? 'حذف' : 'Delete'}</button>` : ''}
            </div>
          </div>
          ${editsHtml}
          <div class="archive-row-text">${escapeHtml(m.text || '')}</div>
          ${reactHtml}
          <div class="archive-row-meta muted-meta mono" dir="ltr">#${Number(m.messageId || m.id)}${connChip}${filePart}</div>
        </div>
      `;
    }).join('');
  } catch (err) {
    container.innerHTML = `<div class="empty-inline">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

export async function loadTimedVault() {
  const grid = document.getElementById('vault-gallery-grid');
  if (!grid) return;
  const fa = isFa();
  grid.innerHTML = skeletonHtml(4);
  const query = document.getElementById('vault-search-input')?.value.trim() || '';
  const vaultChatId = document.getElementById('vault-customer-select')?.value || '';
  const fromDate = document.getElementById('vault-from-date')?.value || '';
  const toDate = document.getElementById('vault-to-date')?.value || '';

  try {
    const data = await callEndpoint('archiveOps', {
      action: 'vault',
      mediaType: state.vaultMediaFilter,
      query,
      chatId: vaultChatId ? Number(vaultChatId) : undefined,
      from: fromDate || undefined,
      to: toDate || undefined,
      page: state.vaultPage || 1,
      limit: 24,
      includeCustomers: !state.vaultCustomersLoaded,
    });
    state.vaultItems = data.items || [];
    state.vaultPage = Number(data.page || 1);
    state.vaultTotalPages = Number(data.totalPages || Math.ceil((data.total || 0) / 24) || 1);

    const vPag = document.getElementById('vault-pagination');
    if (vPag) vPag.style.display = state.vaultTotalPages > 1 ? 'flex' : 'none';
    const vPagStatus = document.getElementById('vault-page-status');
    if (vPagStatus) vPagStatus.innerText = fa ? `صفحه ${state.vaultPage} از ${state.vaultTotalPages}` : `Page ${state.vaultPage} of ${state.vaultTotalPages}`;
    const vPrev = document.getElementById('btn-vault-prev');
    const vNext = document.getElementById('btn-vault-next');
    if (vPrev) vPrev.disabled = state.vaultPage <= 1;
    if (vNext) vNext.disabled = state.vaultPage >= state.vaultTotalPages;

    const vaultCustSel = document.getElementById('vault-customer-select');
    if (vaultCustSel && Array.isArray(data.customers)) {
      state.vaultCustomersLoaded = true;
      const currentVal = vaultCustSel.value;
      const defaultOpt = `<option value="">${fa ? 'همه مخاطبان' : 'All Contacts'}</option>`;
      vaultCustSel.innerHTML = defaultOpt + data.customers.map((c) => `<option value="${c.chatId}">${escapeHtml(c.name)}</option>`).join('');
      vaultCustSel.value = currentVal;
    }

    const s = data.stats || { total: 0, photo: 0, video: 0, voice: 0, video_note: 0, formattedSize: '0 B' };
    const setEl = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
    setEl('vault-stat-total', Number(s.total || 0).toLocaleString('en-US'));
    setEl('vault-stat-size', s.formattedSize || '0 B');
    setEl('vault-stat-photo', Number(s.photo || 0).toLocaleString('en-US'));
    setEl('vault-stat-video', Number(s.video || 0).toLocaleString('en-US'));
    setEl('vault-stat-voice', Number((s.voice || 0) + (s.video_note || 0)).toLocaleString('en-US'));

    if (state.vaultItems.length === 0) {
      grid.innerHTML = `<div class="empty-inline">${fa ? 'هیچ رسانه زمان‌داری در گاوصندوق با این فیلتر یافت نشد.' : 'No vaulted timed media matched this filter.'}</div>`;
      return;
    }

    const mediaLabels = fa
      ? { photo: 'تصویر یک‌بارمصرف', video: 'ویدیوی زمان‌دار', voice: 'ویس زمان‌دار', video_note: 'ویدیو نوت زمان‌دار' }
      : { photo: 'View-Once Photo', video: 'Timed Video', voice: 'Timed Voice', video_note: 'Timed Video Note' };

    grid.innerHTML = state.vaultItems.map((item) => {
      const dt = new Date((item.createdAt || 0) * 1000).toLocaleString(fa ? 'fa-IR' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const typeLabel = mediaLabels[item.mediaType] || item.mediaType;
      return `
        <article class="vault-card">
          <div class="vault-card-head">
            <span class="status-text status-ok">${escapeHtml(typeLabel)}</span>
            <span class="muted-meta mono" dir="ltr">${escapeHtml(item.formattedSize)} · #${Number(item.messageId || item.id)}</span>
          </div>
          <div class="vault-card-file mono" dir="ltr">${escapeHtml(item.fileName || `vault_${item.id}`)}</div>
          <p class="vault-card-caption">${escapeHtml(item.text || (fa ? 'بدون کپشن' : 'No caption'))}</p>
          <div class="vault-card-meta">
            <span>${escapeHtml(item.customerName)}</span>
            <span class="mono">${escapeHtml(dt)}</span>
          </div>
          <div class="vault-card-actions">
            <button type="button" class="btn btn-subtle btn-xs" data-action="archive:vault-preview" data-id="${item.id}">${fa ? '👁 پیش‌نمایش' : 'Preview'}</button>
            <button type="button" class="btn btn-subtle btn-xs" data-action="archive:open-customer" data-chat-id="${item.chatId}">${fa ? 'باز کردن پرونده' : 'Open Dossier'}</button>
            <button type="button" class="btn btn-subtle btn-xs" data-action="archive:vault-report" data-id="${item.id}">${fa ? 'دانلود جزئیات' : 'Download Meta'}</button>
          </div>
        </article>
      `;
    }).join('');
  } catch (err) {
    grid.innerHTML = `<div class="empty-inline">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

function renderVaultPreview(entry) {
  const body = document.getElementById('vault-preview-body');
  if (!body) return;
  const fa = isFa();
  const mime = (entry.mimeType || '').toLowerCase();
  const src = entry.objectUrl || entry.dataUrl;
  let node;
  if (mime.startsWith('image/')) {
    node = `<img src="${src}" alt="${escapeHtml(entry.fileName || '')}" class="vault-preview-media">`;
  } else if (mime.startsWith('video/')) {
    node = `<video src="${src}" class="vault-preview-media" controls autoplay playsinline></video>`;
  } else if (mime.startsWith('audio/')) {
    node = `<audio src="${src}" controls style="width:100%;"></audio>`;
  } else {
    node = `<div class="empty-inline">${fa ? 'پیش‌نمایش این نوع فایل پشتیبانی نمی‌شود.' : 'Preview is not supported for this file type.'}</div>`;
  }
  body.innerHTML = `
    ${node}
    <div class="vault-preview-meta mono" dir="ltr">${escapeHtml(entry.fileName || '')} · ${escapeHtml(entry.mimeType)} · ${formatBytesClean(entry.size || 0)}</div>
  `;

  const dlBtn = document.getElementById('btn-lb-download');
  if (dlBtn && src) {
    dlBtn.href = src;
    dlBtn.download = entry.fileName || 'vault_media';
    dlBtn.style.display = 'inline-flex';
  }
}

function syncLightboxNav() {
  const navBar = document.getElementById('vault-lightbox-nav');
  const counterEl = document.getElementById('vault-lightbox-counter');
  const prevBtn = document.getElementById('btn-lb-prev');
  const nextBtn = document.getElementById('btn-lb-next');
  const idx = state.vaultLightboxIndex;
  const total = (state.vaultItems || []).length;
  if (!navBar) return;

  if (idx >= 0 && total > 0) {
    navBar.style.display = 'flex';
    if (counterEl) counterEl.innerText = `${idx + 1} / ${total}`;
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx >= total - 1;
  } else {
    navBar.style.display = 'none';
  }
}

export async function openVaultPreviewById(itemId) {
  const modal = document.getElementById('vault-preview-modal');
  const body = document.getElementById('vault-preview-body');
  const title = document.getElementById('vault-preview-title');
  const dlBtn = document.getElementById('btn-lb-download');
  if (!modal || !body) return;
  if (dlBtn) dlBtn.style.display = 'none';

  const idx = (state.vaultItems || []).findIndex((x) => Number(x.id) === Number(itemId));
  state.vaultLightboxIndex = idx;
  const item = idx >= 0 ? state.vaultItems[idx] : null;
  const fa = isFa();
  if (title) {
    title.innerText = item
      ? `${item.fileName || `#${item.messageId || item.id}`} · ${item.formattedSize || ''}`
      : (fa ? 'پیش‌نمایش رسانه' : 'Media Preview');
  }
  body.innerHTML = `<div class="empty-inline">${fa ? 'در حال دریافت رسانه از تلگرام...' : 'Fetching media from Telegram...'}</div>`;
  syncLightboxNav();
  modal.style.display = 'flex';

  const cached = vaultPreviewCache.get(itemId);
  if (cached) { renderVaultPreview(cached); return; }

  try {
    const res = await callEndpoint('vaultMedia', { id: itemId });
    const entry = {
      fileName: res.fileName,
      mimeType: res.mimeType,
      size: res.size,
      objectUrl: dataUrlToBlobUrl(res.dataUrl, res.mimeType),
    };
    cacheVaultPreview(itemId, entry);
    renderVaultPreview(entry);
  } catch (err) {
    body.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

export function navigateVaultLightbox(delta) {
  const items = state.vaultItems || [];
  if (!items.length || state.vaultLightboxIndex < 0) return;
  const nextIdx = state.vaultLightboxIndex + Number(delta || 0);
  if (nextIdx < 0 || nextIdx >= items.length) return;
  openVaultPreviewById(items[nextIdx].id);
}

export function closeVaultPreview() {
  const modal = document.getElementById('vault-preview-modal');
  const body = document.getElementById('vault-preview-body');
  if (body) body.innerHTML = '';
  if (modal) modal.style.display = 'none';
  state.vaultLightboxIndex = -1;
}

function downloadBlob(content, mime, filename) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportArchiveResults(fmt) {
  const items = state.archiveItems || [];
  const fa = isFa();
  if (!items.length) {
    triggerToast(fa ? 'نتیجه‌ای برای خروجی گرفتن وجود ندارد' : 'No results to export', true);
    return;
  }
  const stamp = new Date().toISOString().slice(0, 10);
  if (fmt === 'json') {
    downloadBlob(JSON.stringify(items, null, 2), 'application/json;charset=utf-8', `archive-${stamp}.json`);
  } else if (fmt === 'csv') {
    const csvEsc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = ['MessageID', 'ChatID', 'Customer', 'Direction', 'Status', 'MediaType', 'Text', 'Date'];
    const rows = items.map((m) => [
      m.messageId || m.id,
      m.chatId,
      m.customerName || '',
      m.direction,
      m.status,
      m.mediaType,
      m.text || '',
      new Date((m.createdAt || 0) * 1000).toISOString(),
    ].map(csvEsc).join(','));
    downloadBlob('\uFEFF' + [headers.join(','), ...rows].join('\n'), 'text/csv;charset=utf-8', `archive-${stamp}.csv`);
  } else {
    const rowsHtml = items.map((m) => {
      const dt = new Date((m.createdAt || 0) * 1000).toLocaleString(fa ? 'fa-IR' : 'en-US');
      return `<article class="row"><h3>${escapeHtml(m.customerName || '')} · #${Number(m.messageId || m.id)} · ${escapeHtml(m.status)}</h3><small>${escapeHtml(dt)} · ${escapeHtml(m.mediaType)}</small><p>${escapeHtml(m.text || '')}</p></article>`;
    }).join('\n');
    const html = `<!DOCTYPE html><html lang="${fa ? 'fa' : 'en'}" dir="${fa ? 'rtl' : 'ltr'}"><head><meta charset="UTF-8"><title>Archive Export ${stamp}</title><style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;padding:24px}main{max-width:860px;margin:0 auto}.row{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;margin-bottom:10px}h3{margin:0 0 4px;font-size:14px}small{color:#64748b}p{margin:8px 0 0;white-space:pre-wrap}</style></head><body><main><h1>${fa ? 'خروجی نتایج آرشیو' : 'Archive Export'} (${items.length})</h1>${rowsHtml}</main></body></html>`;
    downloadBlob(html, 'text/html;charset=utf-8', `archive-${stamp}.html`);
  }
  triggerToast(fa ? `خروجی ${fmt.toUpperCase()} با موفقیت دانلود شد` : `Exported ${fmt.toUpperCase()}`);
}

export function loadArchiveTab() {
  if (state.archiveSubMode === 'vault') loadTimedVault();
  else loadArchiveSearch();
}

registerNav({ loadArchiveSearch, loadTimedVault, openVaultPreviewById, navigateVaultLightbox });

registerActions({
  'archive:submode': (el) => switchArchiveSubMode(el.dataset.val),
  'archive:status': (el) => {
    state.archiveStatusFilter = el.dataset.val || 'all';
    state.archivePage = 1;
    highlightSegment('seg-archive-status', state.archiveStatusFilter);
    loadArchiveSearch();
  },
  'archive:search-input': () => {
    clearTimeout(archiveSearchDebounceTimer);
    archiveSearchDebounceTimer = setTimeout(() => { state.archivePage = 1; loadArchiveSearch(); }, 220);
  },
  'archive:search-change': () => { state.archivePage = 1; loadArchiveSearch(); },
  'archive:page': (el) => {
    const next = Math.max(1, Math.min(state.archiveTotalPages || 1, (state.archivePage || 1) + Number(el.dataset.delta || 0)));
    if (next === state.archivePage) return;
    state.archivePage = next;
    loadArchiveSearch();
  },
  'archive:export': (el) => exportArchiveResults(el.dataset.fmt || 'html'),
  'archive:search-reset': () => {
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setVal('archive-search-input', '');
    setVal('archive-media-select', 'all');
    setVal('archive-customer-select', '');
    setVal('archive-from-date', '');
    setVal('archive-to-date', '');
    state.archiveStatusFilter = 'all';
    state.archivePage = 1;
    highlightSegment('seg-archive-status', 'all');
    loadArchiveSearch();
  },
  'archive:date-reset': () => {
    const f = document.getElementById('archive-from-date');
    const tEl = document.getElementById('archive-to-date');
    if (f) f.value = '';
    if (tEl) tEl.value = '';
    state.archivePage = 1;
    loadArchiveSearch();
  },
  'archive:vault-media': (el) => {
    state.vaultMediaFilter = el.dataset.val || 'all';
    state.vaultPage = 1;
    highlightSegment('seg-vault-media', state.vaultMediaFilter);
    loadTimedVault();
  },
  'archive:vault-input': () => {
    clearTimeout(vaultSearchDebounceTimer);
    vaultSearchDebounceTimer = setTimeout(() => { state.vaultPage = 1; loadTimedVault(); }, 220);
  },
  'archive:vault-change': () => { state.vaultPage = 1; loadTimedVault(); },
  'archive:vault-page': (el) => {
    const next = Math.max(1, Math.min(state.vaultTotalPages || 1, (state.vaultPage || 1) + Number(el.dataset.delta || 0)));
    if (next === state.vaultPage) return;
    state.vaultPage = next;
    loadTimedVault();
  },
  'archive:vault-reset': () => {
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setVal('vault-search-input', '');
    setVal('vault-customer-select', '');
    setVal('vault-from-date', '');
    setVal('vault-to-date', '');
    state.vaultMediaFilter = 'all';
    state.vaultPage = 1;
    highlightSegment('seg-vault-media', 'all');
    loadTimedVault();
  },
  'archive:vault-date-reset': () => {
    const f = document.getElementById('vault-from-date');
    const tEl = document.getElementById('vault-to-date');
    if (f) f.value = '';
    if (tEl) tEl.value = '';
    state.vaultPage = 1;
    loadTimedVault();
  },
  'archive:vault-preview': (el) => openVaultPreviewById(Number(el.dataset.id)),
  'archive:vault-nav': (el) => navigateVaultLightbox(Number(el.dataset.delta || 0)),
  'archive:vault-close': () => closeVaultPreview(),
  'archive:vault-report': (el) => {
    const itemId = Number(el.dataset.id);
    const item = state.vaultItems.find((x) => x.id === itemId);
    if (!item) return;
    const payload = {
      vaultId: item.id, messageId: item.messageId, chatId: item.chatId,
      customerName: item.customerName, mediaType: item.mediaType, fileName: item.fileName,
      fileSize: item.fileSize, formattedSize: item.formattedSize, backupFileId: item.backupFileId,
      caption: item.text, capturedAtIso: new Date((item.createdAt || 0) * 1000).toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vault-${item.messageId || item.id}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    triggerToast(isFa() ? 'گزارش مشخصات فایل گاوصندوق دانلود شد' : 'Vault media metadata downloaded');
  },
  'archive:open-customer': (el) => nav.openCustomerFromArchive(Number(el.dataset.chatId)),
  'archive:del-msg': (el) => {
    const chatId = Number(el.dataset.chatId);
    const dbId = Number(el.dataset.dbId);
    const messageId = Number(el.dataset.msgId);
    openConfirmModal(
      isFa() ? 'حذف پیام از آرشیو' : 'Delete Archived Message',
      isFa() ? `پیام #${messageId || dbId} برای همیشه از دیتابیس حذف شود؟` : `Permanently remove message #${messageId || dbId} from archive?`,
      isFa() ? 'حذف' : 'Delete',
      async () => {
        try {
          const res = await callEndpoint('updateCustomer', { action: 'deleteMessage', chatId, dbId, messageId });
          triggerToast(localizeServerMsg(res.message, t('toastSaved')));
          loadArchiveSearch();
          nav.loadOperationsDashboard();
        } catch (err) {
          triggerToast(`ERR: ${err.message}`, true);
        }
      }
    );
  },
});
