// src/web/views/secretary.js: Auto-Reply Secretary Schedule, DND, Media Reply, Keyword Watchlist & FAQ Rules.
import { callEndpoint } from '../core/api.js';
import { escapeHtml, openConfirmModal, triggerToast } from '../core/dom.js';
import { registerActions } from '../core/events.js';
import { t } from '../core/i18n.js';
import { registerNav } from '../core/nav.js';
import { isFa, state } from '../core/state.js';

let editingWatchlistId = null;

function renderTimelineSlots(startH, endH, mode, currentH) {
  const container = document.getElementById('timeline-hours-bar');
  if (!container) return;
  let html = '';
  for (let h = 0; h < 24; h++) {
    let isActive = false;
    if (mode === 'all' || startH === endH) isActive = true;
    else if (startH > endH) isActive = h >= startH || h < endH;
    else isActive = h >= startH && h < endH;
    html += `<div class="timeline-slot ${isActive ? 'active' : ''} ${h === currentH ? 'current-hour' : ''}" title="${String(h).padStart(2, '0')}:00"></div>`;
  }
  container.innerHTML = html;

  const rangeText = document.getElementById('timeline-range-text');
  if (rangeText) {
    if (mode === 'all') {
      rangeText.innerText = isFa() ? 'بازه فعال: ۲۴ ساعته (دائم)' : 'Active Window: 24/7 Always';
    } else {
      const s = `${String(startH).padStart(2, '0')}:00`;
      const e = `${String(endH).padStart(2, '0')}:00`;
      rangeText.innerText = isFa() ? `بازه فعال: ${s} الی ${e}` : `Active Window: ${s} to ${e}`;
    }
  }
}

function updateSecCharCount() {
  const text = document.getElementById('sec-reply-text')?.value || '';
  const el = document.getElementById('sec-char-count');
  if (el) el.innerText = isFa() ? `${text.length} کاراکتر` : `${text.length} chars`;
}

function onSecretaryHourSlide() {
  const startH = parseInt(document.getElementById('sec-start-slider')?.value || '22', 10);
  const endH = parseInt(document.getElementById('sec-end-slider')?.value || '8', 10);
  const sEl = document.getElementById('sec-start-hour-val');
  const eEl = document.getElementById('sec-end-hour-val');
  if (sEl) sEl.innerText = `${String(startH).padStart(2, '0')}:00`;
  if (eEl) eEl.innerText = `${String(endH).padStart(2, '0')}:00`;

  let mode = 'custom';
  if (startH === 22 && endH === 8) mode = 'night';
  if (startH === 8 && endH === 20) mode = 'day';
  if (startH === 0 && endH === 24) mode = 'all';

  document.getElementById('sec-preset-night')?.classList.toggle('active', mode === 'night');
  document.getElementById('sec-preset-day')?.classList.toggle('active', mode === 'day');
  document.getElementById('sec-preset-all')?.classList.toggle('active', mode === 'all');

  const currentH = state.secretaryData?.tehranHour ?? new Date().getHours();
  renderTimelineSlots(startH, endH, mode, currentH);
}

export async function loadSecretaryStatus() {
  try {
    const data = await callEndpoint('secretaryOps', { action: 'get' });
    state.secretaryData = data;
    const fa = isFa();

    const masterSwitch = document.getElementById('sec-master-switch');
    if (masterSwitch) masterSwitch.checked = Boolean(data.isEnabled);

    const badge = document.getElementById('sec-live-badge');
    if (badge) {
      badge.innerText = fa
        ? (data.liveStatus || (data.isEnabled ? 'آنلاین' : 'خاموش'))
        : (!data.isEnabled
          ? 'Secretary Disabled'
          : (data.isScheduleActive ? 'Active Now (In Shift)' : 'Armed (Outside Shift)'));
      badge.className = `panel-sub ${!data.isEnabled ? 'status-off' : data.isScheduleActive ? 'status-ok' : 'status-warn'}`;
    }

    document.getElementById('sec-preset-night')?.classList.toggle('active', data.mode === 'night');
    document.getElementById('sec-preset-day')?.classList.toggle('active', data.mode === 'day');
    document.getElementById('sec-preset-all')?.classList.toggle('active', data.mode === 'all');

    const startSlider = document.getElementById('sec-start-slider');
    const endSlider = document.getElementById('sec-end-slider');
    if (startSlider) startSlider.value = data.startHour;
    if (endSlider) endSlider.value = data.endHour;

    const sVal = document.getElementById('sec-start-hour-val');
    const eVal = document.getElementById('sec-end-hour-val');
    if (sVal) sVal.innerText = `${String(data.startHour).padStart(2, '0')}:00`;
    if (eVal) eVal.innerText = `${String(data.endHour).padStart(2, '0')}:00`;

    const cdVal = Number(data.cooldownMin ?? 60);
    const cdEl = document.getElementById('sec-cooldown-val');
    if (cdEl) cdEl.innerText = fa ? `${cdVal} دقیقه` : `${cdVal}m`;
    const cdInput = document.getElementById('sec-cooldown-input');
    if (cdInput && document.activeElement !== cdInput) cdInput.value = String(cdVal);

    const vipBypass = document.getElementById('sec-vip-bypass');
    if (vipBypass) vipBypass.checked = Boolean(data.bypassVip);

    const dndEl = document.getElementById('sec-dnd-status');
    if (dndEl) {
      const rem = Number(data.dndRemainingSec || 0);
      dndEl.innerText = rem > 0
        ? (fa ? `فعال (${Math.ceil(rem / 60)} دقیقه مانده)` : `Active (${Math.ceil(rem / 60)}m left)`)
        : (fa ? 'خاموش' : 'Off');
    }

    const mediaEl = document.getElementById('secretary-media-status');
    const clearBtn = document.getElementById('btn-sec-clear-media');
    const mediaTypeSel = document.getElementById('sec-media-type');
    const mediaFidInput = document.getElementById('sec-media-file-id');
    if (mediaEl) {
      if (data.autoReplyMedia) {
        mediaEl.innerHTML = fa
          ? `📎 حالت فعال: <b>${escapeHtml(data.autoReplyMedia.mediaType)}</b> (برای جایگزینی می‌توانید فایل/ویس جدید را مستقیماً در پیوی ربات بفرستید و دکمه شیشه‌ای بزنید)`
          : `📎 Active media: <b>${escapeHtml(data.autoReplyMedia.mediaType)}</b> (send any media directly in bot DM & tap the glass button)`;
        if (clearBtn) clearBtn.style.display = 'inline-flex';
        if (mediaTypeSel && document.activeElement !== mediaTypeSel) mediaTypeSel.value = data.autoReplyMedia.mediaType || 'photo';
        if (mediaFidInput && document.activeElement !== mediaFidInput && data.autoReplyMedia.fileId) mediaFidInput.value = data.autoReplyMedia.fileId;
      } else {
        mediaEl.innerText = fa
          ? 'حالت فعلی: فقط متنی (فایل یا ویس را در پیوی ربات بفرستید تا با دکمه شیشه‌ای ثبت شود، یا file_id وارد کنید)'
          : 'Current mode: Text only (drop media in bot DM & tap its button, or paste file_id)';
        if (clearBtn) clearBtn.style.display = 'none';
        if (mediaFidInput && document.activeElement !== mediaFidInput) mediaFidInput.value = '';
      }
    }

    const replyText = document.getElementById('sec-reply-text');
    if (replyText) replyText.value = data.text || '';
    updateSecCharCount();

    const clock = document.getElementById('tehran-clock-text');
    if (clock && data.tehranTime) {
      clock.innerText = fa ? `ساعت تهران: ${data.tehranTime}` : `Tehran Time: ${data.tehranTime}`;
    }
    renderTimelineSlots(data.startHour, data.endHour, data.mode, data.tehranHour);
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

async function saveSecretarySettings(explicitMode = null) {
  const isEnabled = document.getElementById('sec-master-switch')?.checked;
  const startHour = parseInt(document.getElementById('sec-start-slider')?.value || '22', 10);
  const endHour = parseInt(document.getElementById('sec-end-slider')?.value || '8', 10);
  const bypassVip = document.getElementById('sec-vip-bypass')?.checked;
  const text = document.getElementById('sec-reply-text')?.value || '';

  let mode = explicitMode;
  if (!mode) {
    if (startHour === 22 && endHour === 8) mode = 'night';
    else if (startHour === 8 && endHour === 20) mode = 'day';
    else if (startHour === 0 && endHour === 24) mode = 'all';
    else mode = 'custom';
  }
  try {
    await callEndpoint('secretaryOps', { action: 'update', isEnabled, mode, startHour, endHour, bypassVip, text });
    triggerToast(t('toastSaved'));
    loadSecretaryStatus();
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export async function loadWatchlistRadar() {
  const container = document.getElementById('radar-chips-container');
  if (!container) return;
  try {
    const data = await callEndpoint('watchlistOps', { action: 'list' });
    state.watchlist = data.items || [];
    const fa = isFa();
    const badge = document.getElementById('radar-count-badge');
    if (badge) badge.innerText = fa ? `${state.watchlist.length} کلمه فعال` : `${state.watchlist.length} active keywords`;
    if (state.watchlist.length === 0) {
      container.innerHTML = `<div class="empty-inline">${fa ? 'رادار کلمات دیده‌بان خالی است' : 'No keywords registered'}</div>`;
      return;
    }
    container.innerHTML = state.watchlist.map((w) => `
      <span class="removable-item">
        <span>${escapeHtml(w.keyword)}</span>
        <button type="button" class="removable-edit" data-action="sec:radar-edit" data-id="${w.id}" aria-label="${fa ? 'ویرایش' : 'Edit'} ${escapeHtml(w.keyword)}" title="${fa ? 'ویرایش' : 'Edit'}">✎</button>
        <button type="button" class="removable-del" data-action="sec:radar-del" data-id="${w.id}" aria-label="${fa ? 'حذف' : 'Delete'} ${escapeHtml(w.keyword)}">×</button>
      </span>
    `).join('');
  } catch (err) {
    container.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

function cancelEditRadarKeyword() {
  editingWatchlistId = null;
  const input = document.getElementById('radar-input');
  const btn = document.getElementById('btn-add-radar');
  if (input) input.value = '';
  if (btn) btn.innerText = t('btnAdd');
}

async function addRadarKeyword() {
  const input = document.getElementById('radar-input');
  const kw = input?.value.trim();
  if (!kw) return;
  try {
    if (editingWatchlistId !== null) {
      await callEndpoint('watchlistOps', { action: 'update', id: editingWatchlistId, keyword: kw });
      cancelEditRadarKeyword();
    } else {
      await callEndpoint('watchlistOps', { action: 'add', keyword: kw });
      input.value = '';
    }
    triggerToast(t('toastSaved'));
    loadWatchlistRadar();
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export async function loadFaqRules() {
  const container = document.getElementById('faq-list-container');
  if (!container) return;
  try {
    const res = await callEndpoint('faqOps', { action: 'list' });
    state.faqList = res.items || [];
    const fa = isFa();
    const badge = document.getElementById('faq-count-badge');
    if (badge) badge.innerText = fa ? `${state.faqList.length} قانون ثبت‌شده` : `${state.faqList.length} rules configured`;
    if (state.faqList.length === 0) {
      container.innerHTML = `<div class="empty-inline">${fa ? 'هنوز قانون FAQ ثبت نشده است' : 'No FAQ rules yet'}</div>`;
      return;
    }
    container.innerHTML = state.faqList.map((r) => {
      const modeLabel = r.mode === 'auto' ? (fa ? 'خودکار' : 'Auto') : (fa ? 'تاییدی' : 'Ask');
      return `<div class="faq-item">
        <div class="faq-main">
          <div class="faq-kw">${escapeHtml(r.keyword)} <span class="muted-meta">· ${modeLabel}${Number(r.usageCount) > 0 ? ` · ${Number(r.usageCount)}×` : ''}</span></div>
          <div class="faq-reply">${escapeHtml(r.replyText)}</div>
        </div>
        <div class="faq-actions">
          <button type="button" class="btn btn-subtle btn-sm" data-action="sec:faq-mode" data-id="${r.id}">${modeLabel}</button>
          <label class="toggle-switch">
            <input type="checkbox" ${r.isEnabled ? 'checked' : ''} aria-label="${fa ? 'وضعیت قانون' : 'Toggle rule'} ${escapeHtml(r.keyword)}" data-change="sec:faq-toggle" data-id="${r.id}">
            <span class="toggle-track"></span>
          </label>
          <button type="button" class="icon-btn" data-action="sec:faq-del" data-id="${r.id}" aria-label="${fa ? 'حذف قانون' : 'Delete rule'} ${escapeHtml(r.keyword)}">×</button>
        </div>
      </div>`;
    }).join('');
  } catch (err) {
    container.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

async function addFaqRuleFromUI() {
  const kwEl = document.getElementById('faq-keyword-input');
  const repEl = document.getElementById('faq-reply-input');
  const modeEl = document.getElementById('faq-mode-select');
  const keyword = kwEl?.value.trim();
  const replyText = repEl?.value.trim();
  const mode = modeEl?.value || 'auto';
  if (!keyword || !replyText) {
    triggerToast(isFa() ? 'کلمه کلیدی و متن پاسخ را وارد کنید' : 'Enter both keyword and reply text', true);
    return;
  }
  try {
    await callEndpoint('faqOps', { action: 'create', keyword, replyText, mode });
    if (kwEl) kwEl.value = '';
    if (repEl) repEl.value = '';
    loadFaqRules();
    triggerToast(t('toastSaved'));
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export function loadSecretaryTab() {
  loadSecretaryStatus();
  loadWatchlistRadar();
  loadFaqRules();
}

registerNav({ loadSecretaryStatus, loadWatchlistRadar, loadFaqRules });

registerActions({
  'sec:master-toggle': async (el) => {
    try {
      await callEndpoint('secretaryOps', { action: 'update', isEnabled: el.checked });
      triggerToast(el.checked ? (isFa() ? 'منشی هوشمند روشن شد' : 'Secretary enabled') : (isFa() ? 'منشی خودکار خاموش شد' : 'Secretary disabled'));
      loadSecretaryStatus();
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'sec:preset': async (el) => {
    const preset = el.dataset.preset;
    let startH = 22, endH = 8;
    if (preset === 'day') { startH = 8; endH = 20; }
    if (preset === 'all') { startH = 0; endH = 24; }
    const s = document.getElementById('sec-start-slider');
    const e = document.getElementById('sec-end-slider');
    if (s) s.value = startH;
    if (e) e.value = endH;
    onSecretaryHourSlide();
    await saveSecretarySettings(preset);
  },
  'sec:hour-slide': () => onSecretaryHourSlide(),
  'sec:cd-step': async (el) => {
    const delta = Number(el.dataset.delta || 0);
    const next = Math.max(0, Math.min(1440, (state.secretaryData?.cooldownMin ?? 60) + delta));
    try {
      await callEndpoint('secretaryOps', { action: 'update', cooldownMin: next });
      await loadSecretaryStatus();
      triggerToast(isFa() ? `دوره استراحت: ${next} دقیقه` : `Cooldown set to ${next}m`);
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'sec:cd-custom': async (el) => {
    const val = parseInt(el.value || '', 10);
    if (!Number.isFinite(val) || val < 0 || val > 1440) {
      triggerToast(isFa() ? 'عدد معتبر بین ۰ تا ۱۴۴۰ دقیقه وارد کنید' : 'Enter a valid number between 0 and 1440 minutes', true);
      el.value = String(state.secretaryData?.cooldownMin ?? 60);
      return;
    }
    try {
      await callEndpoint('secretaryOps', { action: 'update', cooldownMin: val });
      await loadSecretaryStatus();
      triggerToast(isFa() ? `دوره استراحت: ${val} دقیقه` : `Cooldown set to ${val}m`);
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'sec:save': () => saveSecretarySettings(),
  'sec:char-count': () => updateSecCharCount(),
  'sec:dnd': async (el) => {
    const minutes = Number(el.dataset.minutes || 0);
    try {
      await callEndpoint('secretaryOps', { action: 'update', dndMinutes: minutes });
      await loadSecretaryStatus();
      triggerToast(minutes > 0
        ? (isFa() ? `حالت سکوت برای ${minutes} دقیقه فعال شد` : `DND active for ${minutes}m`)
        : (isFa() ? 'حالت سکوت (DND) خاموش شد' : 'DND turned off'));
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'sec:media-save': async () => {
    const mediaType = document.getElementById('sec-media-type')?.value || 'photo';
    const mediaFileId = document.getElementById('sec-media-file-id')?.value.trim() || '';
    if (!mediaFileId) {
      triggerToast(isFa() ? 'file_id رسانه را وارد کنید یا فایل را مستقیم به ربات بفرستید' : 'Enter file_id or drop media in bot DM', true);
      return;
    }
    try {
      await callEndpoint('secretaryOps', { action: 'update', mediaType, mediaFileId });
      await loadSecretaryStatus();
      triggerToast(t('toastSaved'));
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'sec:media-clear': async () => {
    try {
      await callEndpoint('secretaryOps', { action: 'update', clearMedia: true });
      await loadSecretaryStatus();
      triggerToast(isFa() ? 'رسانه منشی حذف شد (بازگشت به حالت متنی)' : 'Secretary media cleared');
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'sec:radar-key': (_el, e) => {
    if (e.key === 'Enter') { e.preventDefault(); addRadarKeyword(); }
    else if (e.key === 'Escape' && editingWatchlistId !== null) { e.preventDefault(); cancelEditRadarKeyword(); }
  },
  'sec:radar-add': () => addRadarKeyword(),
  'sec:radar-edit': (el) => {
    const id = Number(el.dataset.id);
    const item = state.watchlist.find((w) => w.id === id);
    const input = document.getElementById('radar-input');
    const btn = document.getElementById('btn-add-radar');
    if (!item || !input) return;
    editingWatchlistId = id;
    input.value = item.keyword;
    input.focus();
    if (btn) btn.innerText = isFa() ? 'ذخیره ویرایش' : 'Save Edit';
  },
  'sec:radar-del': async (el) => {
    const id = Number(el.dataset.id);
    try {
      if (editingWatchlistId === id) cancelEditRadarKeyword();
      await callEndpoint('watchlistOps', { action: 'remove', id });
      loadWatchlistRadar();
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'sec:radar-clear': () => {
    openConfirmModal(
      isFa() ? 'پاکسازی تمام کلمات رادار' : 'Clear All Watchlist Keywords',
      isFa() ? 'آیا از حذف تمامی کلمات کلیدی رادار اطمینان دارید؟' : 'Remove every watched keyword from the radar?',
      isFa() ? 'حذف همه' : 'Clear All',
      async () => {
        await callEndpoint('systemOps', { action: 'clearWatchlist' });
        loadWatchlistRadar();
        triggerToast(t('toastSaved'));
      }
    );
  },
  'sec:faq-add': () => addFaqRuleFromUI(),
  'sec:faq-toggle': async (el) => {
    try { await callEndpoint('faqOps', { action: 'toggle', id: Number(el.dataset.id) }); loadFaqRules(); }
    catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'sec:faq-mode': async (el) => {
    try { await callEndpoint('faqOps', { action: 'toggleMode', id: Number(el.dataset.id) }); loadFaqRules(); }
    catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'sec:faq-del': async (el) => {
    try { await callEndpoint('faqOps', { action: 'delete', id: Number(el.dataset.id) }); loadFaqRules(); triggerToast(t('toastSaved')); }
    catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
});
