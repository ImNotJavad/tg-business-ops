// src/web/views/system.js: Archive Supergroup, 8 Forum Topics, DB Maintenance, Backup/Restore, Secondary Admins & Reset Center.
import { callEndpoint } from '../core/api.js';
import { escapeHtml, formatBytesClean, localizeServerMsg, openConfirmModal, showOutputBox, triggerToast } from '../core/dom.js';
import { registerActions } from '../core/events.js';
import { t } from '../core/i18n.js';
import { nav, registerNav } from '../core/nav.js';
import { isFa, state } from '../core/state.js';
import { exportFullBackup, runSystemMaintenance } from './ops.js';

const TOPIC_LABELS_EN = {
  deleted: { name: 'Deleted Messages', desc: 'Logs and restores all deleted messages and media' },
  edited: { name: 'Edited Messages', desc: 'Before/after diffs for edited texts and captions' },
  backups: { name: 'Backups & Exports', desc: 'SQLite database dumps, chat exports, and backup archives' },
  maintenance: { name: 'Maintenance & Resets', desc: 'Automated cleanup runs, system resets, and updates' },
  notifications: { name: 'System Alerts', desc: 'Anti-wipe bursts, timed media captures, and security warnings' },
  activity: { name: 'Activity Stream', desc: 'General events, message reactions, and connection status' },
  reports: { name: 'Analytics & Reports', desc: 'Periodic summaries, performance insights, and digests' },
  identity: { name: 'Identity Radar', desc: 'Tracks name, username, bio, and profile photo changes' },
};

const SECONDARY_ROLE_LABELS = {
  fa: { viewer: 'فقط‌مشاهده', operator: 'عملیاتی', admin: 'مدیر' },
  en: { viewer: 'Viewer', operator: 'Operator', admin: 'Admin' },
};

export function renderSupergroupPanel(data) {
  const sub = document.getElementById('sys-group-subtitle');
  const toggleBtn = document.getElementById('btn-group-link-toggle');
  const topicsWrap = document.getElementById('topics-grid');
  const idInput = document.getElementById('sys-group-id-input');
  const titleInput = document.getElementById('sys-group-title-input');
  if (!sub || !topicsWrap) return;

  const fa = isFa();
  if (data.linkedGroup) {
    sub.innerHTML = `${escapeHtml(data.linkedGroup.title)} · <span class="mono" dir="ltr">${escapeHtml(String(data.linkedGroup.id))}</span>`;
    if (toggleBtn) toggleBtn.innerText = fa ? 'قطع اتصال گروه' : 'Unlink Group';
    if (idInput && document.activeElement !== idInput) idInput.value = String(data.linkedGroup.id || '');
    if (titleInput && document.activeElement !== titleInput) titleInput.value = data.linkedGroup.title || '';
  } else {
    sub.innerText = fa ? 'سوپرگروه آرشیو متصل نیست' : 'No archive supergroup linked';
    if (toggleBtn) toggleBtn.innerText = fa ? 'اتصال سوپرگروه' : 'Link Group';
    if (idInput && document.activeElement !== idInput) idInput.value = '';
    if (titleInput && document.activeElement !== titleInput) titleInput.value = '';
  }

  const topics = data.topics || [];
  topicsWrap.innerHTML = topics.map((tp) => {
    const enFallback = TOPIC_LABELS_EN[tp.key] || { name: tp.nameEn || tp.key, desc: '' };
    const title = fa ? tp.nameFa : (enFallback.name || tp.nameEn);
    const desc = fa ? tp.descFa : (enFallback.desc || tp.descEn);
    return `
    <div class="topic-row">
      <div>
        <div class="topic-name">${escapeHtml(title)}</div>
        <div class="topic-desc">${escapeHtml(desc)}</div>
      </div>
      <div class="mono">
        <span class="status-text ${tp.active ? 'status-ok' : 'status-off'}">${tp.active ? `#${tp.threadId} · ${fa ? 'فعال' : 'Ready'}` : (fa ? 'غیرفعال' : 'Unlinked')}</span>
      </div>
    </div>
  `;
  }).join('');
}

export function renderSystemBreakdown() {
  const container = document.getElementById('media-breakdown-cells');
  const summary = document.getElementById('sys-storage-summary');
  const bk = state.dashboardData?.stats?.mediaBreakdown;
  if (!container || !bk) return;

  const fa = isFa();
  const totalBytes = Math.max(1, state.dashboardData.stats.totalBytes || 1);
  if (summary) {
    summary.innerHTML = fa
      ? `<span class="mono">${state.dashboardData.stats.totalFiles}</span> فایل · <span class="mono" dir="ltr">${escapeHtml(state.dashboardData.stats.formattedStorage)}</span>`
      : `<span class="mono" dir="ltr">${state.dashboardData.stats.totalFiles} files · ${escapeHtml(state.dashboardData.stats.formattedStorage)}</span>`;
  }

  const mediaLabels = fa
    ? { photo: 'تصویر', video: 'ویدیو', voice: 'ویس', video_note: 'ویدیو نوت', document: 'سند و فایل', sticker: 'استیکر', audio: 'صوت', other: 'سایر' }
    : { photo: 'Photos', video: 'Videos', voice: 'Voice', video_note: 'Video Notes', document: 'Documents', sticker: 'Stickers', audio: 'Audio', other: 'Other' };

  container.innerHTML = Object.entries(bk).map(([type, info]) => {
    const pct = Math.round(((info.bytes || 0) / totalBytes) * 100);
    return `
      <div class="media-row">
        <div class="media-row-head">
          <span>${escapeHtml(mediaLabels[type] || type)} · <span class="mono">${info.count}</span> ${fa ? 'فایل' : 'files'}</span>
          <span class="mono" dir="ltr">${formatBytesClean(info.bytes)} (${pct}%)</span>
        </div>
        <div class="media-bar-bg"><div class="media-bar-fill" style="width: ${pct}%"></div></div>
      </div>
    `;
  }).join('');
}

export async function loadSecondaryAdmins() {
  const container = document.getElementById('sec-admins-list');
  if (!container || state.myRole !== 'owner') return;
  const fa = isFa();
  try {
    const res = await callEndpoint('systemOps', { action: 'listAdmins' });
    const items = res.items || [];
    if (!items.length) {
      container.innerHTML = `<div class="empty-inline">${fa ? 'دستیاری ثبت نشده است' : 'No secondary admins yet'}</div>`;
      return;
    }
    container.innerHTML = items.map((a) => `
      <div class="sec-admin-row">
        <div class="sec-admin-info">
          <div class="pipeline-card-name">${escapeHtml(a.firstName || `#${a.userId}`)}${a.username ? ` <span class="mono" dir="ltr">@${escapeHtml(a.username)}</span>` : ''}</div>
          <div class="pipeline-card-meta mono" dir="ltr">${a.userId}</div>
        </div>
        <select class="select-field pipeline-stage-select" data-change="sys:admin-role" data-id="${a.id}" aria-label="${fa ? 'سطح دسترسی' : 'Access level'}">
          ${['viewer', 'operator', 'admin'].map((r) => `<option value="${r}" ${r === a.role ? 'selected' : ''}>${SECONDARY_ROLE_LABELS[fa ? 'fa' : 'en'][r]}</option>`).join('')}
        </select>
        <label class="toggle-switch">
          <input type="checkbox" ${a.isEnabled ? 'checked' : ''} data-change="sys:admin-toggle" data-id="${a.id}" aria-label="${fa ? 'فعال/غیرفعال' : 'Enable/Disable'}">
          <span class="toggle-track"></span>
        </label>
        <button type="button" class="btn btn-outline-danger btn-sm" data-action="sys:admin-remove" data-id="${a.id}">${fa ? 'حذف' : 'Remove'}</button>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

export async function runGroupAction(subAction) {
  try {
    const res = await callEndpoint('systemOps', { action: 'groupAction', subAction });
    state.systemData = res;
    nav.renderSystemControls(res);
    showOutputBox('group-action-result', res.message || 'Done');
    if (state.currentActiveView === 'tab-ops') showOutputBox('ops-action-output', res.message || 'Done');
    triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    nav.loadOperationsDashboard();
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export async function runFullDbBackup() {
  try {
    triggerToast(isFa() ? 'در حال تهیه و ارسال بک‌آپ کامل...' : 'Preparing full backup...');
    const res = await callEndpoint('systemOps', { action: 'fullDbBackup' });
    const msg = localizeServerMsg(res.message, isFa() ? 'بک‌آپ کامل ارسال شد' : 'Full database backup dispatched');
    showOutputBox('vacuum-console-out', msg);
    triggerToast(msg);
    nav.loadSystemControls();
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export async function loadSystemTab() {
  await nav.loadSystemControls();
  if (state.myRole === 'owner') loadSecondaryAdmins();
  if (state.dashboardData) renderSystemBreakdown();
  else nav.loadOperationsDashboard().then(renderSystemBreakdown);
}

registerNav({ renderSystemBreakdown, renderSupergroupPanel });

registerActions({
  'sys:group-toggle': async () => {
    if (state.systemData?.linkedGroup) {
      openConfirmModal(
        isFa() ? 'قطع اتصال سوپرگروه آرشیو' : 'Unlink Archive Supergroup',
        isFa() ? 'نگاشت ۸ تاپیک دسته‌بندی پاک خواهد شد. آیا مطمئن هستید؟' : 'All 8 category topic mappings will be cleared. Continue?',
        isFa() ? 'قطع اتصال' : 'Unlink',
        () => runGroupAction('unlink')
      );
    } else {
      await runGroupAction('link');
    }
  },
  'sys:group-save': async () => {
    const groupId = document.getElementById('sys-group-id-input')?.value.trim() || '';
    const title = document.getElementById('sys-group-title-input')?.value.trim() || '';
    if (!/^-?\d{5,20}$/.test(groupId)) {
      triggerToast(isFa() ? 'شناسه عددی معتبر سوپرگروه وارد کنید (مثلاً -100...)' : 'Enter a valid numeric supergroup ID (e.g. -100...)', true);
      return;
    }
    try {
      const res = await callEndpoint('systemOps', { action: 'groupAction', subAction: 'link', groupId, title: title || undefined });
      state.systemData = res;
      nav.renderSystemControls(res);
      showOutputBox('group-action-result', res.message || t('toastSaved'));
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      nav.loadOperationsDashboard();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'sys:group-op': (el) => runGroupAction(el.dataset.sub),
  'sys:vacuum': async () => {
    const btn = document.getElementById('btn-vacuum-trigger');
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('updateCustomer', { action: 'vacuum' });
      showOutputBox('vacuum-console-out', res.message || 'VACUUM_COMPLETED');
      triggerToast(t('toastSaved'));
      nav.loadOperationsDashboard();
    } catch (err) {
      showOutputBox('vacuum-console-out', `ERR: ${err.message}`);
      triggerToast(`ERR: ${err.message}`, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  },
  'sys:maint': (el) => runSystemMaintenance(el.dataset.op, 'vacuum-console-out'),
  'sys:backup-export': () => exportFullBackup(),
  'sys:backup-full': () => runFullDbBackup(),
  'sys:backup-restore-trigger': () => document.getElementById('sys-backup-file-input')?.click(),
  'sys:backup-file': (el) => {
    const file = el?.files?.[0];
    if (el) el.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (!parsed || typeof parsed !== 'object') throw new Error('Invalid JSON');
        openConfirmModal(
          isFa() ? 'بازیابی نسخه پشتیبان JSON' : 'Restore JSON Backup',
          isFa()
            ? `تنظیمات، ماکروها، قوانین FAQ و کلمات رادار از فایل «${file.name}» بازیابی و جایگزین خواهند شد. آیا ادامه می‌دهید؟`
            : `Settings, macros, FAQ rules, and watchlist keywords will be restored from "${file.name}". Continue?`,
          isFa() ? 'تایید و بازیابی' : 'Restore Backup',
          async () => {
            const res = await callEndpoint('systemOps', { action: 'restoreBackup', backup: parsed });
            showOutputBox('vacuum-console-out', res.message || t('toastSaved'));
            triggerToast(localizeServerMsg(res.message, t('toastSaved')));
            await Promise.all([
              nav.loadOperationsDashboard(),
              nav.loadSystemControls(),
              nav.loadSecretaryStatus(),
              nav.loadWatchlistRadar(),
              nav.loadFaqRules(),
              nav.loadMacroDeck(true),
            ]);
          }
        );
      } catch {
        triggerToast(isFa() ? 'فایل JSON انتخاب‌شده معتبر نیست' : 'Selected JSON backup file is invalid', true);
      }
    };
    reader.readAsText(file);
  },
  'sys:admin-add': async () => {
    const idEl = document.getElementById('sec-admin-id');
    const nameEl = document.getElementById('sec-admin-name');
    const roleEl = document.getElementById('sec-admin-role');
    const userId = Number(idEl?.value);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      triggerToast(isFa() ? 'شناسه عددی معتبر وارد کنید' : 'Enter a valid numeric user ID', true);
      return;
    }
    try {
      const res = await callEndpoint('systemOps', {
        action: 'addAdmin', userId, firstName: nameEl?.value.trim() || '', role: roleEl?.value || 'viewer',
      });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      if (idEl) idEl.value = '';
      if (nameEl) nameEl.value = '';
      loadSecondaryAdmins();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'sys:admin-role': async (el) => {
    try { await callEndpoint('systemOps', { action: 'updateAdmin', id: Number(el.dataset.id), role: el.value }); triggerToast(t('toastSaved')); }
    catch (err) { triggerToast(`ERR: ${err.message}`, true); loadSecondaryAdmins(); }
  },
  'sys:admin-toggle': async (el) => {
    try { await callEndpoint('systemOps', { action: 'updateAdmin', id: Number(el.dataset.id), isEnabled: el.checked }); triggerToast(t('toastSaved')); }
    catch (err) { triggerToast(`ERR: ${err.message}`, true); loadSecondaryAdmins(); }
  },
  'sys:admin-remove': (el) => {
    const id = Number(el.dataset.id);
    openConfirmModal(
      isFa() ? 'حذف دسترسی دستیار' : 'Remove Assistant Access',
      isFa() ? 'این دستیار دیگر به پنل دسترسی نخواهد داشت. ادامه می‌دهید؟' : 'This assistant will lose panel access. Continue?',
      isFa() ? 'حذف دسترسی' : 'Remove',
      async () => {
        try {
          const res = await callEndpoint('systemOps', { action: 'removeAdmin', id });
          triggerToast(localizeServerMsg(res.message, t('toastSaved')));
          loadSecondaryAdmins();
        } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
      }
    );
  },
  'sys:reset': (el) => {
    const scope = el.dataset.scope;
    const fa = isFa();
    const labels = {
      messages: fa ? 'پاکسازی تمام پیام‌ها و رسانه‌ها' : 'Reset All Messages & Media',
      crm: fa ? 'پاکسازی تمام پرونده‌های مخاطبان (CRM)' : 'Reset All Customer Profiles',
      rules: fa ? 'پاکسازی رادار کلمات، ماکروها و قوانین FAQ' : 'Reset Watchlist, Macros & FAQ Rules',
      logs: fa ? 'پاکسازی لاگ‌های فعالیت سامانه' : 'Reset Activity Logs',
      settings: fa ? 'بازنشانی تمام تنظیمات عمومی به پیش‌فرض' : 'Reset All Settings to Defaults',
      all: fa ? 'ریست فکتوری کامل سامانه' : 'Full Factory Reset',
    };
    const dangerScopes = ['messages', 'crm', 'all'];
    openConfirmModal(
      labels[scope] || scope,
      fa
        ? `این عملیات غیرقابل بازگشت است و بخش انتخاب‌شده («${labels[scope]}») به صورت کامل بازنشانی خواهد شد. آیا اطمینان دارید؟${dangerScopes.includes(scope) ? ' برای تأیید، کلمه DELETE را تایپ کنید.' : ''}`
        : `This action cannot be undone and will execute "${labels[scope]}". Are you sure?${dangerScopes.includes(scope) ? ' Type DELETE to confirm.' : ''}`,
      fa ? 'تایید نهایی ریست' : 'Confirm Reset',
      async () => {
        const res = await callEndpoint('systemOps', { action: 'reset', scope });
        const msg = localizeServerMsg(res.message, isFa() ? 'عملیات ریست انجام شد' : 'Reset completed successfully');
        showOutputBox('vacuum-console-out', msg);
        triggerToast(msg);
        nav.loadOperationsDashboard();
        nav.loadSystemControls();
      },
      dangerScopes.includes(scope) ? 'DELETE' : null
    );
  },
});
