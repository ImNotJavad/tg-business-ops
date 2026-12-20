// src/web/views/controls.js: Full Bot Controls, Security Shields, Presets, Offsite Mirror & Panic Lockdown.
import { callEndpoint } from '../core/api.js';
import { escapeHtml, highlightSegment, localizeServerMsg, openConfirmModal, triggerToast } from '../core/dom.js';
import { registerActions } from '../core/events.js';
import { t } from '../core/i18n.js';
import { nav, registerNav } from '../core/nav.js';
import { isFa, state } from '../core/state.js';

export function renderSystemControls(data) {
  const s = data?.settings;
  if (!s) return;

  const setCheck = (id, val) => { const el = document.getElementById(id); if (el) el.checked = Boolean(val); };
  setCheck('ctrl-antiwipe', s.antiWipeEnabled);
  setCheck('ctrl-autovip', s.antiWipeAutoVip);
  setCheck('ctrl-reactions', s.reactionLoggerEnabled);
  setCheck('ctrl-vault', s.autoVaultAllTimed);
  setCheck('ctrl-radar', s.threatRadarEnabled);
  setCheck('ctrl-sd-indicator', s.selfDestructIndicator);
  setCheck('ctrl-offsite-mirror', s.offsiteMirrorEnabled);
  setCheck('ctrl-jalali', s.botCalendarJalali !== false);
  setCheck('ctrl-inline-btns', s.logInlineButtons !== false);
  setCheck('ctrl-show-id', Boolean(s.logShowNumericId));
  setCheck('ctrl-owner-self-edits', Boolean(s.logOwnerSelfEdits));

  renderLogFormatterSection(s);

  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el && document.activeElement !== el) el.value = val;
  };
  setVal('ctrl-antiwipe-count-custom', String(s.antiWipeCount || 5));
  setVal('ctrl-antiwipe-win-custom', String(s.antiWipeWindowSec || 60));
  setVal('ctrl-sd-custom', String(s.selfDestructDefaultSec || 30));
  setVal('ctrl-offsite-token', s.offsiteBotToken || '');
  setVal('ctrl-offsite-chatid', s.offsiteChatId || '');
  setVal('ctrl-offsite-webhook', s.offsiteWebhookUrl || '');

  if (data.linkedGroup) {
    setVal('sys-group-id-input', String(data.linkedGroup.id || ''));
    setVal('sys-group-title-input', data.linkedGroup.title || '');
  }

  highlightSegment('seg-anti-count', String(s.antiWipeCount));
  highlightSegment('seg-anti-win', String(s.antiWipeWindowSec));
  highlightSegment('seg-retention', String(s.retentionDays));
  highlightSegment('seg-cleanup-interval', String(s.autoCleanupIntervalHours || 12));
  highlightSegment('seg-sd-sec', String(s.selfDestructDefaultSec));
  highlightSegment('seg-delivery', String(s.deliveryMode));

  const fa = isFa();
  const backupLine = document.getElementById('backup-status-line');
  if (backupLine) {
    const last = Number(s.lastFullBackupAt || 0);
    const days = Number(s.autoBackupDays ?? 7);
    if (last > 0) {
      const dt = new Date(last * 1000).toLocaleString(fa ? 'fa-IR' : 'en-US', { dateStyle: 'short', timeStyle: 'short' });
      const ageDays = Math.floor((Date.now() / 1000 - last) / 86400);
      backupLine.innerHTML = fa
        ? `💾 آخرین بک‌آپ کامل: <b>${escapeHtml(dt)}</b> (${ageDays} روز پیش) · بک‌آپ خودکار: هر ${days} روز`
        : `💾 Last full backup: <b>${escapeHtml(dt)}</b> (${ageDays}d ago) · auto: every ${days}d`;
    } else {
      backupLine.innerHTML = fa
        ? `💾 بک‌آپ کامل هنوز ثبت نشده · بک‌آپ خودکار: هر ${days} روز`
        : `💾 No full backup yet · auto: every ${days}d`;
    }
  }

  const isPanic = Boolean(s.panicModeActive);
  const adminsPanel = document.getElementById('secondary-admins-panel');
  if (adminsPanel) adminsPanel.style.display = state.myRole === 'owner' ? 'block' : 'none';

  const panicTopBanner = document.getElementById('panic-topbar-banner');
  if (panicTopBanner) panicTopBanner.style.display = isPanic ? 'flex' : 'none';

  const sideState = document.getElementById('sidebar-panic-state');
  if (sideState) {
    sideState.innerText = isPanic ? t('panicActive') : t('panicNormal');
    sideState.className = `status-text ${isPanic ? 'status-danger' : 'status-ok'}`;
  }

  const sideBtn = document.getElementById('btn-sidebar-panic');
  const ctrlBtn = document.getElementById('btn-ctrl-panic');
  [sideBtn, ctrlBtn].forEach((btn) => {
    if (!btn) return;
    btn.innerText = isPanic ? t('panicBtnOff') : t('panicBtnOn');
    btn.className = (isPanic ? 'btn btn-danger' : 'btn btn-outline-danger') + (btn === sideBtn ? ' btn-full' : '');
  });

  nav.renderSupergroupPanel(data);
}

const LOG_TOPICS_META = [
  { key: 'activity', fa: 'گزارش فعالیت و ری‌اکشن', en: 'Activity & Reactions' },
  { key: 'edited', fa: 'پیام‌های ویرایش‌شده', en: 'Edited Messages' },
  { key: 'deleted', fa: 'پیام‌های حذف‌شده', en: 'Deleted Messages' },
  { key: 'identity', fa: 'تغییرات هویت', en: 'Identity Radar' },
  { key: 'notifications', fa: 'اعلان‌ها و هشدارها', en: 'Alerts & Threats' },
  { key: 'backups', fa: 'پشتیبان‌گیری', en: 'Backups' },
  { key: 'maintenance', fa: 'نگهداری و ریست', en: 'Maintenance' },
  { key: 'reports', fa: 'آمار و گزارش‌ها', en: 'Reports' },
];

function renderLogFormatterSection(s) {
  const fa = isFa();
  const catsWrap = document.getElementById('ctrl-silent-cats');
  const silentSet = new Set(Array.isArray(s.silentLogCategories) ? s.silentLogCategories : []);
  if (catsWrap) {
    catsWrap.innerHTML = LOG_TOPICS_META.map((c) => {
      const isSilent = silentSet.has(c.key);
      return `<button type="button" class="silent-chip ${isSilent ? 'is-silent' : ''}" data-action="ctrl:toggle-silent-cat" data-cat="${c.key}">
        <span>${isSilent ? '🔕' : '🔔'}</span>
        <span>${escapeHtml(fa ? c.fa : c.en)}</span>
      </button>`;
    }).join('');
  }

  const preview = document.getElementById('ctrl-log-preview');
  if (preview) {
    const isJalali = s.botCalendarJalali !== false;
    const showId = Boolean(s.logShowNumericId);
    const showBtns = s.logInlineButtons !== false;
    const dateSample = isJalali
      ? (fa ? '۱۴:۳۰ · ۱۴۰۵/۰۹/۲۶' : '14:30 · 1405/09/26 (Jalali)')
      : '14:30 · 2026/12/17';
    const idPart = showId ? ' · <code class="mono" dir="ltr">580123456</code>' : '';
    preview.setAttribute('dir', fa ? 'rtl' : 'ltr');
    preview.innerHTML = `
      <div>🗑 <strong>${fa ? 'پیام حذف‌شده بازیابی شد' : 'Deleted Message Recovered'}</strong></div>
      <div style="margin-top:4px;">📥 <strong>${fa ? 'مخاطب:' : 'Contact:'}</strong> <span style="color:var(--accent);text-decoration:underline;">${fa ? 'علی رضایی' : 'Alex Smith'}</span>${idPart}</div>
      <div>📁 <strong>${fa ? 'نوع پیام:' : 'Type:'}</strong> ${fa ? '🖼 تصویر' : '🖼 Photo'} · <code class="mono" dir="ltr">#4821</code></div>
      <div>🕒 <strong>${fa ? 'زمان ارسال:' : 'Sent At:'}</strong> <span class="mono" dir="ltr">${dateSample}</span></div>
      <div class="tg-log-preview-quote">${fa ? 'سلام، فایل قرارداد جدید رو ارسال کردم.' : 'Hi, I just sent over the new contract file.'}</div>
      ${showBtns ? `
        <div class="tg-log-preview-btns">
          <span class="tg-log-preview-btn">${fa ? '📋 پرونده در پی‌وی' : '📋 Dossier in DM'}</span>
          <span class="tg-log-preview-btn">⭐ VIP</span>
          <span class="tg-log-preview-btn">${fa ? '🔕 بی‌صدا' : '🔕 Mute'}</span>
        </div>
      ` : ''}
    `;
  }
}

export async function loadSystemControls() {
  try {
    const res = await callEndpoint('systemOps', { action: 'get' });
    state.systemData = res;
    renderSystemControls(res);
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export async function updateSystemSetting(partial) {
  try {
    const res = await callEndpoint('systemOps', { action: 'updateSettings', settings: partial });
    state.systemData = res;
    renderSystemControls(res);
    if (state.currentActiveView === 'tab-ops') nav.loadOperationsDashboard();
    triggerToast(localizeServerMsg(res.message, t('toastSaved')));
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export function promptTogglePanicMode() {
  const isPanic = Boolean(state.systemData?.settings?.panicModeActive);
  if (isPanic) {
    openConfirmModal(
      isFa() ? 'خروج از حالت اضطراری' : 'Exit Panic Lockdown',
      isFa()
        ? 'آیا از بازگردانی سامانه به حالت عادی و ازسرگیری عملیات اطمینان دارید؟'
        : 'Restore normal bot operations and lift Emergency Lockdown?',
      isFa() ? 'بازگشت به حالت عادی' : 'Restore Normal Mode',
      () => updateSystemSetting({ panicModeActive: false })
    );
  } else {
    openConfirmModal(
      isFa() ? 'فعال‌سازی حالت اضطراری (Panic Lockdown)' : 'Enable Panic Lockdown',
      isFa()
        ? 'در حالت اضطراری پاسخگویی خودکار و عملیات حساس به حالت تعلیق در می‌آید و مشتریان فعال محافظت می‌شوند. آیا ادامه می‌دهید؟'
        : 'Auto-replies and cleanup will be suspended immediately and active customers protected. Continue?',
      isFa() ? 'تایید حالت اضطراری' : 'Activate Lockdown',
      () => updateSystemSetting({ panicModeActive: true })
    );
  }
}

registerNav({ loadSystemControls, renderSystemControls });

registerActions({
  'ctrl:panic': () => promptTogglePanicMode(),
  'ctrl:preset': async (el) => {
    try {
      const res = await callEndpoint('systemOps', { action: 'applyPreset', preset: el.dataset.preset });
      state.systemData = res;
      renderSystemControls(res);
      nav.loadSecretaryStatus();
      nav.loadOperationsDashboard();
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'ctrl:toggle': (el) => {
    const prop = el.dataset.prop;
    if (prop) updateSystemSetting({ [prop]: el.checked });
  },
  'ctrl:set': (el) => {
    const prop = el.dataset.prop;
    const raw = el.dataset.val;
    if (!prop) return;
    const num = Number(raw);
    const value = (raw !== '' && !Number.isNaN(num) && el.dataset.type !== 'string') ? num : raw;
    updateSystemSetting({ [prop]: value });
  },
  'ctrl:save-aw-count': () => {
    const val = Number(document.getElementById('ctrl-antiwipe-count-custom')?.value);
    if (!val || val < 1 || val > 100) {
      triggerToast(isFa() ? 'مقدار باید بین ۱ تا ۱۰۰ باشد' : 'Value must be between 1 and 100', true);
      return;
    }
    updateSystemSetting({ antiWipeCount: val });
  },
  'ctrl:save-aw-win': () => {
    const val = Number(document.getElementById('ctrl-antiwipe-win-custom')?.value);
    if (!val || val < 10 || val > 3600) {
      triggerToast(isFa() ? 'پنجره زمانی باید بین ۱۰ تا ۳۶۰۰ ثانیه باشد' : 'Window must be 10–3600 seconds', true);
      return;
    }
    updateSystemSetting({ antiWipeWindowSec: val });
  },
  'ctrl:save-sd-custom': () => {
    const val = Number(document.getElementById('ctrl-sd-custom')?.value);
    if (!val || val < 5 || val > 3600) {
      triggerToast(isFa() ? 'زمان خودتخریب باید بین ۵ تا ۳۶۰۰ ثانیه باشد' : 'Timer must be 5–3600 seconds', true);
      return;
    }
    updateSystemSetting({ selfDestructDefaultSec: val });
  },
  'ctrl:save-offsite': () => {
    updateSystemSetting({
      offsiteBotToken: document.getElementById('ctrl-offsite-token')?.value.trim() || '',
      offsiteChatId: document.getElementById('ctrl-offsite-chatid')?.value.trim() || '',
      offsiteWebhookUrl: document.getElementById('ctrl-offsite-webhook')?.value.trim() || '',
    });
  },
  'ctrl:toggle-silent-cat': (el) => {
    const cat = String(el.dataset.cat || '').trim();
    if (!cat) return;
    const cur = Array.isArray(state.systemData?.settings?.silentLogCategories)
      ? [...state.systemData.settings.silentLogCategories]
      : [];
    const idx = cur.indexOf(cat);
    if (idx >= 0) cur.splice(idx, 1);
    else cur.push(cat);
    updateSystemSetting({ silentLogCategories: cur });
  },
});
