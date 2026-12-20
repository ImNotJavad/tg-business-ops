// src/web/views/ops.js: Overview KPI Dashboard, Quick Module Switchboard, Event Stream & Shortcuts.
import { callEndpoint } from '../core/api.js';
import { escapeHtml, highlightSegment, localizeServerMsg, openConfirmModal, showOutputBox, triggerToast } from '../core/dom.js';
import { registerActions } from '../core/events.js';
import { t } from '../core/i18n.js';
import { nav, registerNav } from '../core/nav.js';
import { isFa, state } from '../core/state.js';
import { updateOpsCharts } from '../ui/charts.js';

function syncQuickSwitch(checkboxId, stateLabelId, isOn) {
  const cb = document.getElementById(checkboxId);
  const lbl = document.getElementById(stateLabelId);
  if (cb) cb.checked = Boolean(isOn);
  if (lbl) {
    lbl.innerText = isOn ? t('stateOn') : t('stateOff');
    lbl.className = `status-text ${isOn ? 'status-ok' : 'status-off'}`;
  }
}

let opsLeaderboardMode = 'active';

function renderOpsInsights(insights) {
  const fa = isFa();
  const hmEl = document.getElementById('ops-heatmap-24h');
  const peakEl = document.getElementById('ops-heatmap-peak');
  const hours = Array.isArray(insights?.hourlyActivity) ? insights.hourlyActivity : Array(24).fill(0);
  const maxH = Math.max(1, ...hours);
  let peakHour = 0;
  let peakVal = 0;
  hours.forEach((v, i) => { if (v > peakVal) { peakVal = v; peakHour = i; } });

  if (peakEl) {
    peakEl.innerText = peakVal > 0
      ? (fa ? `ساعت اوج: ${String(peakHour).padStart(2, '0')}:00 (${peakVal} پیام)` : `Peak: ${String(peakHour).padStart(2, '0')}:00 (${peakVal})`)
      : (fa ? 'ساعت اوج: --' : 'Peak: --');
  }
  if (hmEl) {
    hmEl.innerHTML = hours.map((cnt, h) => {
      const pct = peakVal > 0 ? Math.max(4, Math.round((cnt / maxH) * 100)) : 4;
      const isPeak = peakVal > 0 && cnt === peakVal;
      const lbl = String(h).padStart(2, '0');
      return `<div class="heatmap-col" title="${lbl}:00 — ${cnt} ${fa ? 'پیام' : 'msgs'}">
        <div class="heatmap-bar-wrap"><div class="heatmap-bar ${isPeak ? 'peak' : ''}" style="height:${pct}%;"></div></div>
        <span class="heatmap-lbl mono">${lbl}</span>
      </div>`;
    }).join('');
  }

  const lbEl = document.getElementById('ops-leaderboard-list');
  if (lbEl) {
    const list = opsLeaderboardMode === 'deleters' ? (insights?.topDeleters || []) : (insights?.topActive || []);
    if (!list.length) {
      lbEl.innerHTML = `<div class="empty-inline">${fa ? 'داده‌ای برای نمایش وجود ندارد' : 'No data available'}</div>`;
    } else {
      lbEl.innerHTML = list.map((u, idx) => `
        <div class="leaderboard-row" data-action="archive:open-customer" data-chat-id="${Number(u.chatId)}">
          <div>
            <strong>${idx + 1}. ${escapeHtml(u.name)}</strong>
            ${u.isVip ? '<span class="mini-badge vip" style="margin-inline-start:6px;">VIP</span>' : ''}
          </div>
          <div class="mono" style="font-size:12px;">
            ${opsLeaderboardMode === 'deleters'
              ? `<span class="danger-text">${u.totalDeleted} ${fa ? 'حذف' : 'del'}</span> · ${u.deleteRate}%`
              : `<span>${u.totalMessages} ${fa ? 'پیام' : 'msgs'}</span>${u.totalDeleted ? ` · <span class="danger-text">${u.totalDeleted}</span>` : ''}`}
          </div>
        </div>
      `).join('');
    }
  }

  const tfEl = document.getElementById('ops-threat-feed');
  if (tfEl) {
    const feed = insights?.securityFeed || [];
    if (!feed.length) {
      tfEl.innerHTML = `<div class="empty-inline">${fa ? 'رویداد امنیتی اخیری ثبت نشده است ✅' : 'No recent security alerts ✅'}</div>`;
    } else {
      tfEl.innerHTML = feed.slice(0, 6).map((item) => {
        const dt = new Date((item.createdAt || 0) * 1000).toLocaleString(fa ? 'fa-IR' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        return `<div class="threat-row">
          <div style="min-width:0;flex:1;">
            <div>${escapeHtml(item.details)}</div>
            <div class="muted-meta mono" style="font-size:11px;margin-top:2px;">${escapeHtml(dt)}</div>
          </div>
          ${item.customerId ? `<button type="button" class="btn btn-subtle btn-xs" data-action="archive:open-customer" data-chat-id="${Number(item.customerId)}">${fa ? 'پرونده' : 'Dossier'}</button>` : ''}
        </div>`;
      }).join('');
    }
  }
}

export async function loadOperationsDashboard() {
  try {
    const data = await callEndpoint('getDashboard', { compactTrends: true });
    state.dashboardData = data;

    const fa = isFa();
    const editsNum = Number(data.stats.totalEdits || 0).toLocaleString('en-US');
    const delNum = Number(data.stats.totalDeleted || 0).toLocaleString('en-US');
    const vipNum = Number(data.stats.vipCustomers || 0).toLocaleString('en-US');
    const storageStr = data.stats.formattedStorage || '0 B';

    const setEl = (id, text) => { const el = document.getElementById(id); if (el) el.innerText = text; };
    const setHtml = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };

    setEl('hero-messages', Number(data.stats.totalMessages || 0).toLocaleString('en-US'));
    setHtml('hero-messages-meta', fa
      ? `ویرایش: <span id="hero-edits" class="mono">${editsNum}</span> · حذف: <span id="hero-deleted" class="mono">${delNum}</span>`
      : `Edits: <span id="hero-edits" class="mono">${editsNum}</span> · Deleted: <span id="hero-deleted" class="mono">${delNum}</span>`);
    setEl('hero-customers', Number(data.stats.totalCustomers || 0).toLocaleString('en-US'));
    setHtml('hero-customers-meta', fa
      ? `حساب‌های VIP: <span id="hero-vip-count" class="mono">${vipNum}</span>`
      : `VIP Accounts: <span id="hero-vip-count" class="mono">${vipNum}</span>`);
    setEl('hero-files', Number(data.stats.totalFiles || 0).toLocaleString('en-US'));
    setHtml('hero-storage-meta', fa
      ? `حجم مصرفی: <span id="hero-storage" class="mono" dir="ltr">${escapeHtml(storageStr)}</span>`
      : `Storage Used: <span id="hero-storage" class="mono" dir="ltr">${escapeHtml(storageStr)}</span>`);

    const connVal = document.getElementById('val-conn');
    if (connVal) {
      const totalC = Number(data.system.totalConnections ?? data.system.activeConnections ?? 0);
      const actC = Number(data.system.activeConnections || 0);
      if (actC > 0) {
        const extraTotal = totalC > actC ? (fa ? ` از ${totalC}` : ` / ${totalC}`) : '';
        const manageHint = state.myRole === 'owner' ? (fa ? ' · مدیریت' : ' · Manage') : '';
        connVal.innerHTML = fa
          ? `<span class="mono" dir="ltr">${actC}</span> متصل${extraTotal}<span class="muted-meta" style="font-size:11px;font-weight:400;">${manageHint}</span>`
          : `<span class="mono" dir="ltr">${actC}</span> Online${extraTotal}<span class="muted-meta" style="font-size:11px;font-weight:400;">${manageHint}</span>`;
      } else {
        connVal.innerText = fa ? (totalC > 0 ? `آفلاین (${totalC} ثبت‌شده)` : 'آفلاین') : (totalC > 0 ? `Offline (${totalC})` : 'Offline');
      }
      connVal.style.color = actC > 0 ? 'var(--green)' : 'var(--red)';
    }

    const groupEl = document.getElementById('cell-group-status');
    if (groupEl) {
      const grpTxt = data.system.linkedGroup
        ? data.system.linkedGroup.title
        : (fa ? 'سوپرگروه متصل نشده' : 'Archive group unlinked');
      const dndTag = data.system.dndActive ? (fa ? ' · 🔕 DND فعال' : ' · 🔕 DND') : '';
      groupEl.innerText = `${grpTxt}${dndTag}`;
    }

    const remPanel = document.getElementById('ops-reminders-panel');
    const remList = document.getElementById('ops-reminders-list');
    const remSub = document.getElementById('ops-rem-sub');
    const pendingSched = Number(data.stats.pendingScheduledDeletions ?? data.stats.pendingDeletions ?? 0);
    const pendingRem = Number(data.stats.pendingReminders || 0);
    const upcoming = Array.isArray(data.upcomingReminders) ? data.upcomingReminders : [];
    if (remPanel && remList) {
      if (upcoming.length > 0 || pendingSched > 0 || pendingRem > 0) {
        remPanel.style.display = 'block';
        if (remSub) {
          remSub.innerText = fa
            ? `${pendingRem} یادآور در انتظار · ${pendingSched} پیام در صف حذف خودتخریب`
            : `${pendingRem} pending reminders · ${pendingSched} scheduled deletions`;
        }
        remList.innerHTML = upcoming.length > 0
          ? upcoming.map((r) => {
              const dt = new Date((r.remindAt || 0) * 1000).toLocaleString(fa ? 'fa-IR' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
              return `<div class="event-row">
                <span class="event-time mono">${escapeHtml(dt)}</span>
                <span class="event-type">${escapeHtml(r.customerName || `#${r.chatId}`)}</span>
                <span class="event-text">${escapeHtml(r.text)}</span>
                <button type="button" class="btn btn-subtle btn-xs" data-action="archive:open-customer" data-chat-id="${Number(r.chatId)}">${fa ? 'پرونده' : 'Dossier'}</button>
              </div>`;
            }).join('')
          : `<div class="empty-inline">${fa ? `${pendingSched} آیتم در صف حذف خودتخریب در انتظار سررسید است` : `${pendingSched} pending scheduled deletion item(s)`}</div>`;
      } else {
        remPanel.style.display = 'none';
      }
    }

    syncQuickSwitch('qs-toggle-antiwipe', 'qs-antiwipe-state', data.system.antiWipeEnabled);
    syncQuickSwitch('qs-toggle-secretary', 'qs-secretary-state', data.system.secretaryEnabled);
    syncQuickSwitch('qs-toggle-vault', 'qs-vault-state', data.system.autoVaultAllTimed);
    syncQuickSwitch('qs-toggle-reactions', 'qs-reactions-state', data.system.reactionLoggerEnabled);
    syncQuickSwitch('qs-toggle-radar', 'qs-radar-state', data.system.threatRadarEnabled);

    setEl('qs-antiwipe-meta', fa
      ? `آستانه ${data.system.antiWipeCount} پیام در ${data.system.antiWipeWindowSec} ثانیه`
      : `Threshold: ${data.system.antiWipeCount} msgs / ${data.system.antiWipeWindowSec}s`);

    const modeMap = { night: 'شیفت شبانه', day: 'شیفت روزانه', all: '۲۴ ساعته', custom: 'سفارشی' };
    setEl('qs-secretary-meta', fa
      ? `حالت فعلی: ${modeMap[data.system.secretaryMode] || data.system.secretaryMode}`
      : `Active mode: ${String(data.system.secretaryMode || 'night').toUpperCase()}`);

    setEl('qs-radar-meta', fa
      ? `${data.stats.totalWatchlist || 0} کلمه دیده‌بان فعال در رادار`
      : `${data.stats.totalWatchlist || 0} active watched keywords`);

    const stream = document.getElementById('console-stream');
    if (stream) {
      if (data.recentLogs && data.recentLogs.length > 0) {
        const faMap = {
          user_action: 'عملیات', security: 'امنیت', backup: 'پشتیبان', system: 'سیستم',
          maintenance: 'نگهداری', update: 'تنظیمات', reset: 'ریست', cleanup: 'پاکسازی',
          watchlist_add: 'رادار', watchlist_remove: 'رادار', watchlist_update: 'رادار',
          faq_add: 'پاسخ خودکار', faq_update: 'پاسخ خودکار', faq_delete: 'پاسخ خودکار',
          macro_add: 'ماکرو', macro_update: 'ماکرو', macro_delete: 'ماکرو',
        };
        const enMap = {
          user_action: 'ACTION', security: 'SECURITY', backup: 'BACKUP', system: 'SYSTEM',
          maintenance: 'MAINT', update: 'CONFIG', reset: 'RESET', cleanup: 'CLEANUP',
          watchlist_add: 'RADAR', watchlist_remove: 'RADAR', watchlist_update: 'RADAR',
          faq_add: 'FAQ', faq_update: 'FAQ', faq_delete: 'FAQ',
          macro_add: 'MACRO', macro_update: 'MACRO', macro_delete: 'MACRO',
        };
        const typeLabel = (raw) => {
          const key = String(raw || 'log').toLowerCase();
          return fa ? (faMap[key] || 'رویداد') : (enMap[key] || key.toUpperCase());
        };
        stream.innerHTML = data.recentLogs.map((l) => {
          const d = new Date((l.createdAt || 0) * 1000);
          const timeStr = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
          return `<div class="event-row">
            <span class="event-time mono">${timeStr}</span>
            <span class="event-type">${escapeHtml(typeLabel(l.type))}</span>
            <span class="event-text">${escapeHtml(l.details)}</span>
          </div>`;
        }).join('');
      } else {
        stream.innerHTML = `<div class="empty-inline">${fa ? 'رویدادی ثبت نشده است' : 'No recent events'}</div>`;
      }
    }

    if (data.trends) {
      updateOpsCharts({ trends: data.trends, lang: state.currentLanguage, theme: state.currentTheme });
    }
    if (data.insights) {
      renderOpsInsights(data.insights);
    }
    nav.renderSystemBreakdown();
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export async function runSystemMaintenance(actionName, targetBoxId = 'vacuum-console-out') {
  try {
    const res = await callEndpoint('systemOps', { action: actionName });
    if (actionName === 'healthCheck') {
      const lines = (res.checks || []).map((c) => `${c.ok ? '[OK]' : '[WARN]'} ${isFa() ? c.labelFa : c.labelEn} — ${c.detail}`);
      showOutputBox(targetBoxId, lines.join('\n'));
      triggerToast(isFa() ? 'تست سلامت انجام شد' : 'Health check completed');
    } else if (actionName === 'execBriefing') {
      const s = res.summary || {};
      const report = isFa()
        ? `گزارش مدیریتی زنده:\n• پیام‌های بایگانی: ${s.totalMessages} (ویرایش: ${s.totalEdits} · حذف: ${s.totalDeleted})\n• مخاطبان: ${s.totalCustomers} (VIP: ${s.vipCustomers} · بی‌صدا: ${s.mutedCustomers})\n• ماکروهای فعال: ${s.activeMacros} · قوانین FAQ: ${s.activeFaqs} · رادار: ${s.watchedKeywords}\n• فضای رسانه‌ها: ${s.formattedStorage} (${s.vaultedFiles} فایل گاوصندوق)`
        : `Executive Briefing:\n• Archived Messages: ${s.totalMessages} (Edits: ${s.totalEdits} · Deleted: ${s.totalDeleted})\n• Customers: ${s.totalCustomers} (VIP: ${s.vipCustomers} · Muted: ${s.mutedCustomers})\n• Active Macros: ${s.activeMacros} · FAQ Rules: ${s.activeFaqs} · Watchlist: ${s.watchedKeywords}\n• Media Storage: ${s.formattedStorage} (${s.vaultedFiles} vaulted files)`;
      showOutputBox(targetBoxId, report);
      triggerToast(isFa() ? 'گزارش مدیریتی آماده شد' : 'Executive briefing generated');
    } else {
      const msg = localizeServerMsg(res.message, isFa() ? 'انجام شد' : 'Operation completed');
      showOutputBox(targetBoxId, msg);
      triggerToast(msg);
    }
    loadOperationsDashboard();
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export async function runCleanupNow() {
  try {
    const res = await callEndpoint('systemOps', { action: 'cleanupNow' });
    const msg = localizeServerMsg(res.message, isFa() ? 'پاکسازی انجام شد' : 'Cleanup completed');
    triggerToast(msg);
    showOutputBox('ops-action-output', msg);
    loadOperationsDashboard();
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export async function exportFullBackup() {
  try {
    const res = await callEndpoint('systemOps', { action: 'exportBackup' });
    const blob = new Blob([JSON.stringify(res.backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tg-business-ops-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    triggerToast(isFa() ? 'فایل پشتیبان JSON دانلود شد' : 'JSON backup downloaded');
    loadOperationsDashboard();
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

export function promptClearLogs() {
  openConfirmModal(
    isFa() ? 'پاکسازی لاگ‌های فعالیت' : 'Clear Activity Logs',
    isFa() ? 'تمامی رویدادهای قبلی از تاریخچه پاک خواهند شد.' : 'All prior activity events will be cleared.',
    isFa() ? 'پاکسازی' : 'Clear Logs',
    async () => {
      const res = await callEndpoint('systemOps', { action: 'clearLogs' });
      triggerToast(localizeServerMsg(res.message, isFa() ? 'لاگ‌ها پاک شدند' : 'Activity logs cleared'));
      loadOperationsDashboard();
    }
  );
}

registerNav({ loadOperationsDashboard });

registerActions({
  'ops:quick-toggle': async (el) => {
    const prop = el.dataset.prop;
    if (!prop) return;
    try {
      const res = await callEndpoint('systemOps', { action: 'updateSettings', settings: { [prop]: el.checked } });
      state.systemData = res;
      nav.renderSystemControls(res);
      loadOperationsDashboard();
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  },
  'ops:quick-action': (el) => runSystemMaintenance(el.dataset.op, 'ops-action-output'),
  'ops:cleanup': () => runCleanupNow(),
  'ops:export-backup': () => exportFullBackup(),
  'ops:clear-logs': () => promptClearLogs(),
  'ops:lb-mode': (el) => {
    opsLeaderboardMode = el.dataset.val === 'deleters' ? 'deleters' : 'active';
    highlightSegment('seg-ops-lb', opsLeaderboardMode);
    if (state.dashboardData?.insights) renderOpsInsights(state.dashboardData.insights);
  },
});
