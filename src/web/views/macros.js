// src/web/views/macros.js: Macro Deck Soundboard & Visual Macro Studio Modal.
import { callEndpoint } from '../core/api.js';
import { escapeHtml, highlightSegment, localizeServerMsg, openConfirmModal, sanitizeTelegramHtml, showOutputBox, triggerToast } from '../core/dom.js';
import { registerActions } from '../core/events.js';
import { t } from '../core/i18n.js';
import { registerNav } from '../core/nav.js';
import { isFa, state } from '../core/state.js';

function populateBroadcastMacros() {
  const sel = document.getElementById('bc-macro-load');
  if (!sel) return;
  const fa = isFa();
  sel.innerHTML = `<option value="">${fa ? 'انتخاب ماکرو (اختیاری)...' : 'Load from macro (optional)...'}</option>` +
    (state.macrosList || []).map((m) => `<option value="${m.id}">${escapeHtml(m.trigger)} — ${escapeHtml(m.title)}</option>`).join('');
}

function updateBroadcastLiveSample() {
  const txt = document.getElementById('bc-text')?.value.trim() || '';
  const bubble = document.getElementById('bc-preview-bubble');
  if (!bubble) return;
  const sample = txt
    ? txt.replace(/\{نام_کامل\}|\{fullname\}/gi, isFa() ? 'علی رضایی' : 'Alex Smith').replace(/\{نام\}|\{name\}/gi, isFa() ? 'علی' : 'Alex')
    : (isFa() ? 'پیش‌نمایش متن پیام گروهی...' : 'Broadcast message preview...');
  bubble.innerHTML = sanitizeTelegramHtml(sample);
}

function syncBroadcastSegmentFields() {
  const seg = document.getElementById('bc-segment')?.value || 'vip';
  const stageWrap = document.getElementById('bc-stage-wrap');
  const tagWrap = document.getElementById('bc-tag-wrap');
  if (stageWrap) stageWrap.style.display = seg === 'stage' ? 'block' : 'none';
  if (tagWrap) tagWrap.style.display = seg === 'tag' ? 'block' : 'none';
}

export function switchMacrosSubMode(mode) {
  state.macrosSubMode = mode === 'broadcast' ? 'broadcast' : 'deck';
  highlightSegment('seg-macros-mode', state.macrosSubMode);
  const deckPane = document.getElementById('macros-deck-pane');
  const bcPane = document.getElementById('macros-broadcast-pane');
  if (deckPane) deckPane.style.display = state.macrosSubMode === 'deck' ? 'block' : 'none';
  if (bcPane) bcPane.style.display = state.macrosSubMode === 'broadcast' ? 'block' : 'none';
  if (state.macrosSubMode === 'broadcast') {
    populateBroadcastMacros();
    syncBroadcastSegmentFields();
    updateBroadcastLiveSample();
  }
}

export function openBroadcastWithSelected(chatIds) {
  state.broadcastSelectedChatIds = [...(chatIds || [])];
  switchMacrosSubMode('broadcast');
  const segSel = document.getElementById('bc-segment');
  if (segSel) segSel.value = 'selected';
  syncBroadcastSegmentFields();
  const metaEl = document.getElementById('bc-preview-meta');
  if (metaEl) {
    metaEl.innerText = isFa()
      ? `${state.broadcastSelectedChatIds.length} مخاطب از جدول CRM برای ارسال هدفمند آماده شدند.`
      : `${state.broadcastSelectedChatIds.length} CRM contacts pre-selected for broadcast.`;
  }
}

export async function loadMacroDeck(silent = false) {
  const grid = document.getElementById('macros-deck-grid');
  try {
    const res = await callEndpoint('macroOps', { action: 'list' });
    state.macrosList = res.items || [];
    const fa = isFa();
    const badge = document.getElementById('deck-count-badge');
    if (badge) badge.innerText = fa ? `${res.total} آماده` : `${res.total} Ready`;
    populateBroadcastMacros();
    switchMacrosSubMode(state.macrosSubMode || 'deck');
    if (silent || !grid) return;

    if (state.macrosList.length === 0) {
      grid.innerHTML = `<div class="empty-inline">${fa ? 'ماکرویی ثبت نشده است' : 'No macros registered'}</div>`;
      return;
    }

    const mediaTypeMap = fa
      ? { text: 'متن', photo: 'تصویر', document: 'سند' }
      : { text: 'Text', photo: 'Photo', document: 'Document' };

    grid.innerHTML = state.macrosList.map((m) => {
      const mTypeLabel = mediaTypeMap[m.mediaType || 'text'] || String(m.mediaType || 'text');
      return `
      <div class="macro-card" data-action="macro:copy" data-id="${m.id}">
        <div class="macro-card-top">
          <span class="macro-trigger mono">${escapeHtml(m.trigger)}</span>
          <span class="macro-meta">${escapeHtml(mTypeLabel)}${Number(m.usageCount) > 0 ? ` · ${Number(m.usageCount)}×` : ''}</span>
        </div>
        <div class="macro-title">${escapeHtml(m.title)}</div>
        <div class="macro-preview">${escapeHtml(m.content.replace(/<[^>]+>/g, ''))}</div>
        <div class="macro-card-foot" data-stop="1">
          <div class="macro-card-btns">
            <button type="button" class="btn btn-subtle btn-sm" data-action="macro:studio-open" data-id="${m.id}">${fa ? 'ویرایش' : 'Edit'}</button>
            <button type="button" class="btn btn-outline-danger btn-sm" data-action="macro:del" data-id="${m.id}">${fa ? 'حذف' : 'Delete'}</button>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" ${m.isEnabled ? 'checked' : ''} aria-label="${fa ? 'وضعیت ماکروی' : 'Toggle macro'} ${escapeHtml(m.trigger)}" data-change="macro:toggle" data-id="${m.id}">
            <span class="toggle-track"></span>
          </label>
        </div>
      </div>
    `;
    }).join('');
  } catch (err) {
    if (grid) grid.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

export function updateLiveBubblePreview() {
  const trig = document.getElementById('studio-trigger')?.value || (isFa() ? '!تریگر' : '!trigger');
  const title = document.getElementById('studio-title')?.value || trig;
  const mediaType = document.getElementById('studio-mediatype')?.value || 'text';
  const content = document.getElementById('studio-content')?.value || (isFa() ? 'پیش‌نمایش متن پیام ماکرو...' : 'Macro message preview...');

  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const dateStr = now.toLocaleDateString(isFa() ? 'fa-IR' : 'en-US');
  const sampleName = isFa() ? 'امیرحسین' : 'Alex';
  const renderedContent = content
    .replace(/\{نام\}|\{name\}/gi, sampleName)
    .replace(/\{تاریخ\}|\{date\}/gi, dateStr)
    .replace(/\{ساعت\}|\{time\}/gi, timeStr);

  const timeEl = document.getElementById('bubble-preview-time');
  const headEl = document.getElementById('bubble-preview-header');
  const textEl = document.getElementById('bubble-preview-text');
  if (timeEl) timeEl.innerText = timeStr;
  if (headEl) headEl.innerText = title;

  let mediaLabel = '';
  if (mediaType === 'photo') mediaLabel = `<div class="muted-meta">${isFa() ? '[پیوست تصویر]' : '[Photo Attachment]'}</div>`;
  if (mediaType === 'document') mediaLabel = `<div class="muted-meta">${isFa() ? '[پیوست سند]' : '[Document Attachment]'}</div>`;
  if (textEl) textEl.innerHTML = mediaLabel + sanitizeTelegramHtml(renderedContent);
}

export function openMacroStudioModal(macroId = null) {
  const modal = document.getElementById('macro-studio-modal');
  const titleEl = document.getElementById('studio-modal-title');
  const idInput = document.getElementById('studio-macro-id');
  const trigInput = document.getElementById('studio-trigger');
  const titleInput = document.getElementById('studio-title');
  const typeSelect = document.getElementById('studio-mediatype');
  const contentText = document.getElementById('studio-content');
  if (!modal) return;

  if (macroId) {
    const macro = state.macrosList.find((m) => m.id === macroId);
    if (macro) {
      if (idInput) idInput.value = macro.id;
      if (trigInput) trigInput.value = macro.trigger;
      if (titleInput) titleInput.value = macro.title;
      if (typeSelect) typeSelect.value = macro.mediaType || 'text';
      if (contentText) contentText.value = macro.content;
      if (titleEl) titleEl.innerText = t('studioEditTitle');
    }
  } else {
    if (idInput) idInput.value = '';
    if (trigInput) trigInput.value = '!';
    if (titleInput) titleInput.value = '';
    if (typeSelect) typeSelect.value = 'text';
    if (contentText) contentText.value = '';
    if (titleEl) titleEl.innerText = t('studioNewTitle');
  }
  updateLiveBubblePreview();
  modal.style.display = 'flex';
}

export function closeMacroStudioModal() {
  const modal = document.getElementById('macro-studio-modal');
  if (modal) modal.style.display = 'none';
}

registerNav({ loadMacroDeck, switchMacrosSubMode, openBroadcastWithSelected });

registerActions({
  'macro:submode': (el) => switchMacrosSubMode(el.dataset.val),
  'macro:bc-segment': () => syncBroadcastSegmentFields(),
  'macro:bc-live-text': () => updateBroadcastLiveSample(),
  'macro:bc-load-macro': (el) => {
    const id = Number(el.value);
    const m = (state.macrosList || []).find((x) => Number(x.id) === id);
    const ta = document.getElementById('bc-text');
    if (m && ta) {
      ta.value = m.content || '';
      updateBroadcastLiveSample();
    }
  },
  'macro:bc-insert-var': (el) => {
    const v = isFa() ? (el.dataset.var || '') : (el.dataset.varEn || el.dataset.var || '');
    const ta = document.getElementById('bc-text');
    if (!ta || !v) return;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, start) + v + ta.value.slice(end);
    ta.focus();
    updateBroadcastLiveSample();
  },
  'macro:bc-preview': async () => {
    const segment = document.getElementById('bc-segment')?.value || 'vip';
    const stage = document.getElementById('bc-stage')?.value || '';
    const tag = document.getElementById('bc-tag')?.value.trim() || '';
    const text = document.getElementById('bc-text')?.value.trim() || '';
    const metaEl = document.getElementById('bc-preview-meta');
    const chipsEl = document.getElementById('bc-preview-recipients');
    const bubbleEl = document.getElementById('bc-preview-bubble');
    try {
      const res = await callEndpoint('updateCustomer', {
        action: 'broadcastPreview',
        segment,
        stage,
        tag,
        chatIds: segment === 'selected' ? state.broadcastSelectedChatIds : undefined,
        text,
      });
      if (metaEl) {
        metaEl.innerText = isFa()
          ? `تعداد گیرندگان واجد شرایط: ${res.count} مخاطب${res.cappedAt50 ? ' (حداکثر ۵۰ نفر در هر دسته)' : ''}`
          : `Matched recipients: ${res.count}${res.cappedAt50 ? ' (capped at 50 per batch)' : ''}`;
      }
      if (bubbleEl && res.renderedSample) {
        bubbleEl.innerHTML = sanitizeTelegramHtml(res.renderedSample);
      }
      if (chipsEl) {
        chipsEl.innerHTML = (res.recipients || []).map((r) => `<span class="mini-badge">${escapeHtml(r.name)}</span>`).join('')
          || `<span class="muted-meta">${isFa() ? 'مخاطبی در این بخش یافت نشد.' : 'No recipients matched.'}</span>`;
      }
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'macro:bc-send': async () => {
    const segment = document.getElementById('bc-segment')?.value || 'vip';
    const stage = document.getElementById('bc-stage')?.value || '';
    const tag = document.getElementById('bc-tag')?.value.trim() || '';
    const text = document.getElementById('bc-text')?.value.trim() || '';
    const selfDestructSec = Number(document.getElementById('bc-ttl')?.value || 0) || 0;
    if (!text) {
      triggerToast(isFa() ? 'متن پیام کمپین نمی‌تواند خالی باشد' : 'Broadcast text cannot be empty', true);
      return;
    }
    try {
      const prev = await callEndpoint('updateCustomer', {
        action: 'broadcastPreview',
        segment,
        stage,
        tag,
        chatIds: segment === 'selected' ? state.broadcastSelectedChatIds : undefined,
        text,
      });
      if (!prev.count) {
        triggerToast(isFa() ? 'هیچ مخاطبی در این بخش یافت نشد' : 'No matching recipients', true);
        return;
      }
      openConfirmModal(
        isFa() ? 'تأیید ارسال کمپین گروهی' : 'Confirm Targeted Broadcast',
        isFa()
          ? `پیام برای ${prev.count} مخاطب با فاصله امن ارسال می‌شود${selfDestructSec > 0 ? ` (خودتخریب ${selfDestructSec} ثانیه)` : ''}. ادامه می‌دهید؟`
          : `Send this message to ${prev.count} contacts${selfDestructSec > 0 ? ` (${selfDestructSec}s TTL)` : ''}?`,
        isFa() ? `ارسال به ${prev.count} مخاطب` : `Send to ${prev.count}`,
        async () => {
          const res = await callEndpoint('updateCustomer', {
            action: 'broadcastSend',
            segment,
            stage,
            tag,
            chatIds: segment === 'selected' ? state.broadcastSelectedChatIds : undefined,
            text,
            selfDestructSec: selfDestructSec > 0 ? selfDestructSec : undefined,
          });
          const fa = isFa();
          triggerToast(localizeServerMsg(res.message, fa ? 'ارسال گروهی انجام شد' : `Broadcast sent (${res.sent}/${res.total})`));
          const lines = [
            fa ? `✅ ارسال موفق: ${res.sent} از ${res.total}` : `✅ Sent successfully: ${res.sent} of ${res.total}`,
            res.failed ? (fa ? `⚠️ ناموفق: ${res.failed}` : `⚠️ Failed: ${res.failed}`) : '',
            ...(res.errors || []).map((e) => `• ${e.name}: ${e.error}`),
          ].filter(Boolean);
          showOutputBox('bc-result-box', lines.join('\n'));
        }
      );
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'macro:copy': (el) => {
    const m = state.macrosList.find((x) => x.id === Number(el.dataset.id));
    if (!m?.content) return;
    navigator.clipboard?.writeText(m.content).then(() => triggerToast(t('toastCopied'))).catch(() => {});
  },
  'macro:toggle': async (el) => {
    try { await callEndpoint('macroOps', { action: 'toggle', id: Number(el.dataset.id) }); loadMacroDeck(); }
    catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'macro:del': (el) => {
    const id = Number(el.dataset.id);
    const m = state.macrosList.find((x) => x.id === id);
    const trigger = m?.trigger || `#${id}`;
    openConfirmModal(
      isFa() ? 'حذف ماکرو' : 'Delete Macro',
      isFa() ? `آیا از حذف ماکروی ${trigger} اطمینان دارید؟` : `Delete macro ${trigger}?`,
      isFa() ? 'حذف ماکرو' : 'Delete',
      async () => {
        await callEndpoint('macroOps', { action: 'delete', id });
        loadMacroDeck();
        triggerToast(t('toastSaved'));
      }
    );
  },
  'macro:studio-open': (el) => openMacroStudioModal(el.dataset.id ? Number(el.dataset.id) : null),
  'macro:studio-close': () => closeMacroStudioModal(),
  'macro:preview': () => updateLiveBubblePreview(),
  'macro:studio-save': async () => {
    const id = document.getElementById('studio-macro-id')?.value;
    const trigger = document.getElementById('studio-trigger')?.value.trim();
    const title = document.getElementById('studio-title')?.value.trim();
    const mediaType = document.getElementById('studio-mediatype')?.value;
    const content = document.getElementById('studio-content')?.value.trim();
    if (!trigger || trigger === '!') {
      triggerToast(isFa() ? 'تریگر ماکرو نمی‌تواند خالی باشد' : 'Trigger cannot be empty', true);
      return;
    }
    if (!content) {
      triggerToast(isFa() ? 'متن ماکرو نمی‌تواند خالی باشد' : 'Content cannot be empty', true);
      return;
    }
    try {
      await callEndpoint('macroOps', { action: id ? 'update' : 'create', id: id ? Number(id) : undefined, trigger, title, mediaType, content });
      closeMacroStudioModal();
      loadMacroDeck();
      triggerToast(t('toastSaved'));
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
});
