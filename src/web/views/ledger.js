// src/web/views/ledger.js: Customer CRM Accounts Table, Pipeline Board & CSV Export.
import { callEndpoint } from '../core/api.js';
import { escapeHtml, localizeServerMsg, skeletonHtml, triggerToast } from '../core/dom.js';
import { registerActions } from '../core/events.js';
import { t } from '../core/i18n.js';
import { nav, registerNav } from '../core/nav.js';
import { isFa, state } from '../core/state.js';

let ledgerSearchDebounceTimer = null;

const PIPELINE_STAGES = [
  ['new', { fa: 'مخاطب جدید', en: 'New Lead' }],
  ['active', { fa: 'در حال مذاکره', en: 'Active' }],
  ['pending_payment', { fa: 'در انتظار پرداخت', en: 'Pending Payment' }],
  ['followup', { fa: 'نیازمند پیگیری', en: 'Follow-up' }],
  ['closed', { fa: 'بسته‌شده', en: 'Closed' }],
];

export function getPipelineLabel(stage) {
  const fa = isFa();
  const faMap = { new: 'مخاطب جدید', active: 'در حال مذاکره / فعال', pending_payment: 'در انتظار پرداخت', followup: 'نیازمند پیگیری', closed: 'تکمیل / بسته‌شده' };
  const enMap = { new: 'New Lead', active: 'Active', pending_payment: 'Pending Payment', followup: 'Follow-up', closed: 'Closed' };
  return fa ? (faMap[stage] || faMap.active) : (enMap[stage] || enMap.active);
}

function syncBulkBar() {
  const bar = document.getElementById('ledger-bulk-bar');
  const countEl = document.getElementById('ledger-bulk-count');
  const count = (state.selectedChatIds || []).length;
  if (bar) bar.style.display = count > 0 ? 'flex' : 'none';
  if (countEl) {
    countEl.innerText = isFa() ? `${count} مخاطب انتخاب‌شده` : `${count} selected`;
  }
  const allCb = document.getElementById('ledger-select-all');
  if (allCb && state.customersList.length > 0) {
    const selectedSet = new Set(state.selectedChatIds);
    allCb.checked = state.customersList.every((c) => selectedSet.has(Number(c.chatId)));
  }
}

export async function loadCustomerLedger() {
  const container = document.getElementById('ledger-container');
  if (!container) return;
  container.innerHTML = skeletonHtml(6);
  try {
    const res = await callEndpoint('getCustomers', {
      page: state.ledgerCurrentPage,
      limit: 15,
      filter: state.ledgerFilterMode,
      search: state.ledgerSearchQuery,
    });
    const customers = res.items || [];
    state.customersList = customers;

    if (customers.length === 0) {
      container.innerHTML = `<div class="empty-inline">${isFa() ? 'هیچ مخاطبی با این فیلتر یافت نشد' : 'No matching customers found'}</div>`;
      const pag = document.getElementById('ledger-pagination');
      if (pag) pag.style.display = 'none';
      return;
    }

    const fa = isFa();
    const selectedSet = new Set((state.selectedChatIds || []).map(Number));
    const canBulk = state.myRole === 'owner' || state.myRole === 'admin';
    container.innerHTML = `
      <table class="crm-table">
        <thead>
          <tr>
            ${canBulk ? `<th class="crm-check-cell"><input type="checkbox" id="ledger-select-all" aria-label="${fa ? 'انتخاب همه' : 'Select all'}" data-change="ledger:select-all"></th>` : ''}
            <th>${fa ? 'مخاطب' : 'Customer'}</th>
            <th>${fa ? 'وضعیت' : 'Status'}</th>
            <th>${fa ? 'آمار پیام‌ها' : 'Activity'}</th>
            <th>${fa ? 'برچسب‌ها و یادداشت' : 'Tags & Notes'}</th>
            <th>${fa ? 'کنترل سریع' : 'Actions'}</th>
          </tr>
        </thead>
        <tbody>
          ${customers.map((c) => {
            const uid = Number(c.chatId);
            const checked = selectedSet.has(uid);
            const statusParts = [];
            if (c.isVip) statusParts.push('<span class="status-text status-warn">VIP</span>');
            if (c.isIgnored) statusParts.push(`<span class="status-text status-danger">${fa ? 'بی‌صدا' : 'Muted'}</span>`);
            if (c.mirrorMode) statusParts.push(`<span class="status-text status-ok">${fa ? 'آینه' : 'Mirror'}</span>`);
            if (statusParts.length === 0) statusParts.push(`<span class="status-text status-off">${fa ? 'عادی' : 'Standard'}</span>`);
            const stageLabel = getPipelineLabel(c.pipelineStage);
            const tagStr = (c.tags || []).join(' · ');
            return `
              <tr class="crm-row" data-action="drawer:open" data-chat-id="${uid}">
                ${canBulk ? `<td class="crm-check-cell" data-stop="1"><input type="checkbox" ${checked ? 'checked' : ''} aria-label="${escapeHtml(c.fullName)}" data-change="ledger:select-one" data-chat-id="${uid}"></td>` : ''}
                <td>
                  <div class="crm-name">${escapeHtml(c.fullName)}</div>
                  <div class="crm-sub mono">${uid}${c.username ? ` · @${escapeHtml(c.username)}` : ''}</div>
                </td>
                <td>
                  <div>${statusParts.join(' · ')}</div>
                  <div class="crm-sub">${escapeHtml(stageLabel)}</div>
                </td>
                <td>
                  <span class="mono" dir="ltr">${c.totalMessages}</span> ${fa ? 'پیام' : 'msg'} · <span class="mono" dir="ltr">${c.totalEdits}</span> ${fa ? 'ادیت' : 'edit'}${c.totalDeleted ? ` · <span class="danger-text"><span class="mono" dir="ltr">${c.totalDeleted}</span> ${fa ? 'حذف' : 'del'}</span>` : ''}
                </td>
                <td>
                  <div class="crm-sub">${tagStr ? escapeHtml(tagStr) : (fa ? 'بدون برچسب' : 'No tags')}</div>
                  ${c.notes ? `<div class="crm-sub">${escapeHtml(c.notes)}</div>` : ''}
                </td>
                <td data-stop="1">
                  <div class="crm-row-actions">
                    <button type="button" class="btn btn-subtle btn-sm" data-action="ledger:quick-toggle" data-chat-id="${uid}" data-field="toggleVip">${c.isVip ? (fa ? 'لغو VIP' : 'Un-VIP') : 'VIP'}</button>
                    <button type="button" class="btn btn-subtle btn-sm" data-action="ledger:quick-toggle" data-chat-id="${uid}" data-field="toggleIgnore">${c.isIgnored ? (fa ? 'باصدا' : 'Unmute') : (fa ? 'بی‌صدا' : 'Mute')}</button>
                    <button type="button" class="btn btn-subtle btn-sm" data-action="drawer:open" data-chat-id="${uid}">${fa ? 'پرونده' : 'Manage'}</button>
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
    syncBulkBar();

    const pag = document.getElementById('ledger-pagination');
    if (pag) pag.style.display = 'flex';
    const status = document.getElementById('ledger-page-status');
    if (status) status.innerText = fa ? `صفحه ${res.page} از ${res.totalPages}` : `Page ${res.page} of ${res.totalPages}`;
    const prev = document.getElementById('btn-ledger-prev');
    const next = document.getElementById('btn-ledger-next');
    if (prev) prev.disabled = res.page <= 1;
    if (next) next.disabled = res.page >= res.totalPages;
  } catch (err) {
    container.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

export async function loadPipelineBoard() {
  const board = document.getElementById('pipeline-board');
  if (!board) return;
  const fa = isFa();
  board.innerHTML = skeletonHtml(4);
  try {
    let all = [];
    for (let page = 1; page <= 6; page++) {
      const res = await callEndpoint('getCustomers', { page, pageSize: 50, filter: 'all' });
      all = all.concat(res.items || []);
      if (page >= (res.totalPages || 1)) break;
    }

    board.innerHTML = PIPELINE_STAGES.map(([key, labels]) => {
      const cards = all.filter((c) => (c.pipelineStage || 'active') === key);
      return `
        <div class="pipeline-col">
          <div class="pipeline-col-head">
            <span>${escapeHtml(fa ? labels.fa : labels.en)}</span>
            <span class="mono pipeline-col-count">${cards.length}</span>
          </div>
          ${cards.map((c) => `
            <div class="pipeline-card pipeline-card-clickable" data-action="drawer:open" data-chat-id="${Number(c.chatId)}">
              <div class="pipeline-card-name">${escapeHtml(c.fullName || c.name)}</div>
              <div class="pipeline-card-meta mono" dir="ltr">${Number(c.chatId)} · ${c.totalMessages || 0} msg</div>
              <select class="select-field pipeline-stage-select" data-stop="1" aria-label="${fa ? 'تغییر مرحله پرونده' : 'Change pipeline stage'}" data-change="ledger:stage" data-chat-id="${Number(c.chatId)}">
                ${PIPELINE_STAGES.map(([k2, l2]) => `<option value="${k2}" ${k2 === (c.pipelineStage || 'active') ? 'selected' : ''}>${escapeHtml(fa ? l2.fa : l2.en)}</option>`).join('')}
              </select>
            </div>
          `).join('') || `<div class="pipeline-empty">${fa ? 'خالی' : 'Empty'}</div>`}
        </div>
      `;
    }).join('');
  } catch (err) {
    board.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

export function loadLedgerTab() {
  loadCustomerLedger();
  loadPipelineBoard();
  if (state.macrosList.length === 0) nav.loadMacroDeck(true);
}

registerNav({ loadCustomerLedger });

registerActions({
  'ledger:search-input': () => {
    clearTimeout(ledgerSearchDebounceTimer);
    ledgerSearchDebounceTimer = setTimeout(() => {
      state.ledgerSearchQuery = document.getElementById('ledger-search')?.value.trim() || '';
      state.ledgerCurrentPage = 1;
      loadCustomerLedger();
    }, 260);
  },
  'ledger:search-reset': () => {
    const input = document.getElementById('ledger-search');
    if (input) input.value = '';
    state.ledgerSearchQuery = '';
    state.ledgerCurrentPage = 1;
    loadCustomerLedger();
  },
  'ledger:filter': (el) => {
    state.ledgerFilterMode = el.dataset.filter || 'all';
    state.ledgerCurrentPage = 1;
    document.querySelectorAll('.toolbar-segments .seg-btn, #ledger-smart-segments .inbox-pill').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-filter') === state.ledgerFilterMode);
    });
    loadCustomerLedger();
  },
  'ledger:select-one': (el) => {
    const uid = Number(el.dataset.chatId);
    const set = new Set((state.selectedChatIds || []).map(Number));
    if (el.checked) set.add(uid);
    else set.delete(uid);
    state.selectedChatIds = [...set];
    syncBulkBar();
  },
  'ledger:select-all': (el) => {
    const set = new Set((state.selectedChatIds || []).map(Number));
    for (const c of state.customersList || []) {
      if (el.checked) set.add(Number(c.chatId));
      else set.delete(Number(c.chatId));
    }
    state.selectedChatIds = [...set];
    loadCustomerLedger();
  },
  'ledger:bulk-clear': () => {
    state.selectedChatIds = [];
    loadCustomerLedger();
  },
  'ledger:bulk': async (el) => {
    const op = el.dataset.op;
    const chatIds = [...(state.selectedChatIds || [])];
    if (!chatIds.length) return;
    let value = '';
    if (op === 'addTag') {
      value = document.getElementById('ledger-bulk-tag')?.value.trim() || '';
      if (!value) {
        triggerToast(isFa() ? 'نام برچسب را وارد کنید' : 'Enter a tag name', true);
        return;
      }
    } else if (op === 'setStage') {
      value = document.getElementById('ledger-bulk-stage')?.value || 'active';
    }
    try {
      const res = await callEndpoint('updateCustomer', { action: 'bulkUpdate', chatIds, op, value });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      if (op === 'addTag') {
        const tagEl = document.getElementById('ledger-bulk-tag');
        if (tagEl) tagEl.value = '';
      }
      state.selectedChatIds = [];
      loadCustomerLedger();
      loadPipelineBoard();
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'ledger:bulk-broadcast': async () => {
    const ids = [...(state.selectedChatIds || [])];
    if (!ids.length) return;
    state.broadcastSelectedChatIds = ids;
    state.macrosSubMode = 'broadcast';
    await nav.switchView('tab-macros');
    if (nav.openBroadcastWithSelected) nav.openBroadcastWithSelected(ids);
  },
  'ledger:open-by-id': async () => {
    const input = document.getElementById('ledger-direct-id');
    const raw = input?.value.trim() || '';
    if (!/^-?\d{3,20}$/.test(raw)) {
      triggerToast(isFa() ? 'شناسه عددی معتبر تلگرام وارد کنید' : 'Enter a valid numeric Telegram ID', true);
      return;
    }
    const numericId = Number(raw);
    try {
      const res = await callEndpoint('updateCustomer', { action: 'ensureCustomer', chatId: numericId });
      if (input) input.value = '';
      await loadCustomerLedger();
      if (res.customer && !state.customersList.some((x) => x.chatId === res.customer.chatId)) {
        state.customersList.unshift(res.customer);
      }
      await nav.openCustomerDrawer(res.customer?.chatId || numericId);
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'ledger:export-csv': () => {
    if (!state.customersList.length) {
      triggerToast(isFa() ? 'مخاطبی برای خروجی گرفتن وجود ندارد' : 'No customers to export', true);
      return;
    }
    const csvEsc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = ['ChatID', 'FullName', 'Username', 'PipelineStage', 'VIP', 'Muted', 'Messages', 'Edits', 'Deleted', 'Tags', 'Notes'];
    const rows = state.customersList.map((c) => [
      c.chatId, c.fullName || '', c.username ? `@${c.username}` : '', getPipelineLabel(c.pipelineStage),
      c.isVip ? 'Yes' : 'No', c.isIgnored ? 'Yes' : 'No', c.totalMessages || 0, c.totalEdits || 0, c.totalDeleted || 0,
      (c.tags || []).join(' | '), c.notes || '',
    ].map(csvEsc).join(','));
    const blob = new Blob(['\uFEFF' + [headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `crm-customers-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    triggerToast(isFa() ? 'فایل CSV مخاطبان دانلود شد' : 'Customer CSV exported');
  },
  'ledger:page': (el) => {
    const delta = Number(el.dataset.delta || 0);
    state.ledgerCurrentPage = Math.max(1, state.ledgerCurrentPage + delta);
    loadCustomerLedger();
  },
  'ledger:pipeline-refresh': () => loadPipelineBoard(),
  'ledger:quick-toggle': async (el) => {
    try {
      await callEndpoint('updateCustomer', { chatId: Number(el.dataset.chatId), [el.dataset.field]: true });
      triggerToast(t('toastSaved'));
      loadCustomerLedger();
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'ledger:stage': async (el) => {
    const chatId = Number(el.dataset.chatId);
    const stage = el.value;
    try {
      await callEndpoint('updateCustomer', { chatId, pipelineStage: stage });
      triggerToast(t('toastSaved'));
      const c = state.customersList.find((x) => x.chatId === chatId);
      if (c) c.pipelineStage = stage;
      loadCustomerLedger();
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
      loadPipelineBoard();
    }
  },
});
