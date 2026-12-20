// src/web/core/dom.js: Safe escaping, toasts, sidebar, confirm modal & UI helpers.
import { state, isFa } from './state.js';

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeTelegramHtml(raw) {
  if (!raw) return '';
  let safe = escapeHtml(raw);
  const allowedTags = ['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'code', 'pre', 'blockquote'];
  for (const tag of allowedTags) {
    safe = safe
      .replace(new RegExp(`&lt;${tag}&gt;`, 'gi'), `<${tag}>`)
      .replace(new RegExp(`&lt;/${tag}&gt;`, 'gi'), `</${tag}>`);
  }
  return safe.replace(/\n/g, '<br>');
}

export function formatBytesClean(bytes) {
  const safeBytes = Math.max(0, Number(bytes) || 0);
  if (safeBytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(safeBytes) / Math.log(1024)));
  return `${(safeBytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

export function formatTsShort(sec) {
  const n = Number(sec) || 0;
  if (!n) return '—';
  return new Date(n * 1000).toLocaleString(isFa() ? 'fa-IR' : 'en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function skeletonHtml(rows = 4) {
  let out = '';
  for (let i = 0; i < rows; i++) {
    out += '<div class="skeleton-row"><div class="skeleton skeleton-sm"></div><div class="skeleton skeleton-lg"></div></div>';
  }
  return out;
}

export function highlightSegment(containerId, val) {
  const wrap = document.getElementById(containerId);
  if (!wrap) return;
  const strVal = String(val);
  wrap.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-val') === strVal);
  });
}

export function showOutputBox(id, text) {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.display = 'block';
  el.innerText = text;
}

const PERSIAN_CHAR_RE = /[\u0600-\u06FF]/;

export function localizeServerMsg(serverMsg, fallbackText) {
  if (isFa()) return serverMsg || fallbackText;
  if (serverMsg && !PERSIAN_CHAR_RE.test(String(serverMsg))) return String(serverMsg);
  return fallbackText;
}

let toastTimer = null;
export function triggerToast(text, isError = false) {
  const toast = document.getElementById('pro-toast');
  if (!toast) return;
  toast.innerText = text;
  toast.style.borderColor = isError ? 'var(--red)' : 'var(--accent)';
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}

export function toggleMobileSidebar() {
  document.getElementById('app-sidebar')?.classList.toggle('open');
  document.getElementById('sidebar-backdrop')?.classList.toggle('open');
}

export function closeMobileSidebar() {
  document.getElementById('app-sidebar')?.classList.remove('open');
  document.getElementById('sidebar-backdrop')?.classList.remove('open');
}

let pendingConfirmAction = null;
let pendingConfirmDanger = null;

export function openConfirmModal(title, description, confirmLabel, onConfirm, dangerWord = null) {
  pendingConfirmAction = onConfirm;
  pendingConfirmDanger = dangerWord || null;
  const titleEl = document.getElementById('confirm-modal-title');
  const descEl = document.getElementById('confirm-modal-desc');
  const okEl = document.getElementById('confirm-btn-ok');
  if (titleEl) titleEl.innerText = title;
  if (descEl) descEl.innerText = description;
  if (okEl) okEl.innerText = confirmLabel;
  const dangerInput = document.getElementById('confirm-danger-input');
  if (dangerInput) {
    dangerInput.style.display = dangerWord ? 'block' : 'none';
    dangerInput.value = '';
  }
  const modal = document.getElementById('confirm-modal');
  if (modal) modal.style.display = 'flex';
  if (dangerWord) setTimeout(() => dangerInput?.focus(), 50);
}

export function closeConfirmModal() {
  const modal = document.getElementById('confirm-modal');
  if (modal) modal.style.display = 'none';
  pendingConfirmAction = null;
  pendingConfirmDanger = null;
  const dangerInput = document.getElementById('confirm-danger-input');
  if (dangerInput) dangerInput.value = '';
}

export async function executePendingConfirm() {
  const dangerInput = document.getElementById('confirm-danger-input');
  if (pendingConfirmDanger && (!dangerInput || dangerInput.value.trim().toUpperCase() !== pendingConfirmDanger)) {
    triggerToast(
      state.currentLanguage === 'fa'
        ? 'برای تأیید، کلمه DELETE را دقیقاً تایپ کنید'
        : 'Type DELETE exactly to confirm',
      true
    );
    dangerInput?.focus();
    return;
  }
  const fn = pendingConfirmAction;
  closeConfirmModal();
  if (typeof fn === 'function') {
    await fn();
  }
}
