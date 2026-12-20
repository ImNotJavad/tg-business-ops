// src/web/views/owner.js: Lazily-mounted Owner-Exclusive Deep Inspector (HTML + Logic code-split out of initial bundle!).
import { callEndpoint } from '../core/api.js';
import { escapeHtml, formatTsShort, highlightSegment, localizeServerMsg, openConfirmModal, skeletonHtml, triggerToast } from '../core/dom.js';
import { registerActions } from '../core/events.js';
import { applyDeclarativeI18n, t } from '../core/i18n.js';
import { nav } from '../core/nav.js';
import { isFa, state } from '../core/state.js';

let mounted = false;
let ownerLogsDebounce = null;
let lastLiveVerifyMap = new Map();

const TABLE_LABELS_EN = {
  business_connections: 'Business Connections',
  business_messages: 'Business Messages',
  message_edits: 'Message Edits',
  customer_profiles: 'CRM Customer Profiles',
  identity_history: 'Identity History',
  customer_reminders: 'CRM Reminders',
  saved_macros: 'Chat Macros',
  faq_rules: 'FAQ Rules',
  scheduled_deletions: 'Scheduled Deletions',
  keyword_watchlist: 'Keyword Watchlist',
  daily_stats: 'Daily Analytics',
  secondary_admins: 'Secondary Admins',
  spam_radar_state: 'Spam Radar State',
  bot_settings: 'Raw Bot Settings',
  activity_logs: 'Activity Logs',
};

const OWNER_TEMPLATE = `
  <div class="surface-panel">
    <div class="panel-header">
      <div>
        <h2 class="panel-title" id="lbl-owner-main-title" data-i18n="ownerTitle">مرکز کنترل جامع مالک و بازرس کل</h2>
        <p class="panel-sub" id="lbl-owner-main-sub" data-i18n="ownerSub">دسترسی مستقیم و مدیریت کامل تمام اتصالات، صف‌ها، تنظیمات خام، لاگ‌ها و جداول دیتابیس (انحصاری مالک)</p>
      </div>
    </div>
    <div class="panel-body">
      <div class="segmented-bar" id="seg-owner-section">
        <button type="button" class="seg-btn active" data-val="connections" data-action="owner:section" id="btn-owner-sec-conn">🔌 اتصالات بیزینس</button>
        <button type="button" class="seg-btn" data-val="logs" data-action="owner:section" id="btn-owner-sec-logs">📊 لاگ‌ها و Meta</button>
        <button type="button" class="seg-btn" data-val="queues" data-action="owner:section" id="btn-owner-sec-queues">⏳ صف‌ها، رادار و یادآور</button>
        <button type="button" class="seg-btn" data-val="settings" data-action="owner:section" id="btn-owner-sec-settings">⚙️ DND و تنظیمات خام</button>
        <button type="button" class="seg-btn" data-val="tables" data-action="owner:section" id="btn-owner-sec-tables">🗄 جداول دیتابیس</button>
      </div>
    </div>
  </div>

  <div id="owner-pane-connections" class="surface-panel">
    <div class="panel-header">
      <div>
        <h2 class="panel-title" id="lbl-owner-conn-title" data-i18n="ownerConnTitle">مدیریت اتصالات تلگرام بیزینس</h2>
        <p class="panel-sub" id="owner-conn-summary" data-i18n="ownerConnLoading">در حال بارگذاری اتصالات...</p>
      </div>
      <div class="crm-row-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="owner:conn-verify-all" id="btn-owner-conn-verify" data-i18n="ownerConnVerify">🔄 بررسی زنده با تلگرام</button>
        <button type="button" class="btn btn-outline-danger btn-sm" data-action="owner:conn-prune" id="btn-owner-conn-prune" data-i18n="ownerConnPrune">🧹 پاکسازی غیرفعال‌ها</button>
      </div>
    </div>
    <div id="owner-connections-list" class="panel-body">
      <div class="empty-inline" data-i18n="loadingConns">در حال بارگذاری اتصالات بیزینس...</div>
    </div>
  </div>

  <div id="owner-pane-logs" class="surface-panel" style="display: none;">
    <div class="panel-header">
      <div>
        <h2 class="panel-title" data-i18n="ownerLogsTitle">گزارش کامل لاگ‌های فعالیت و Meta</h2>
        <p class="panel-sub" id="owner-logs-summary" data-i18n="ownerLogsSub">جستجو و فیلتر در تمامی رویدادهای ذخیره‌شده</p>
      </div>
      <button type="button" class="btn btn-outline-danger btn-sm" data-action="ops:clear-logs" data-i18n="ownerLogsClearAll">پاکسازی کل لاگ‌ها</button>
    </div>
    <div class="panel-body">
      <div class="archive-filters-row" style="margin-bottom: 12px;">
        <input type="text" id="owner-logs-query" class="input-field" data-i18n-ph="ownerLogsPh" placeholder="جستجو در متن یا نوع لاگ..." style="flex: 1 1 220px;" data-input="owner:logs-search">
        <select id="owner-logs-type" class="select-field" style="flex: 0 1 180px;" data-change="owner:logs-load">
          <option value="all">همه دسته‌ها</option>
        </select>
        <button type="button" class="btn btn-subtle btn-sm" data-action="owner:logs-load" data-i18n="ownerSearchBtn">جستجو</button>
      </div>
      <div id="owner-logs-list" class="event-stream"></div>
      <div id="owner-logs-pagination" class="pagination-bar" style="display: none;">
        <button type="button" class="btn btn-subtle btn-sm" data-action="owner:logs-page" data-delta="-1" data-i18n="btnPrev">قبلی</button>
        <span id="owner-logs-page-status" class="muted-meta"></span>
        <button type="button" class="btn btn-subtle btn-sm" data-action="owner:logs-page" data-delta="1" data-i18n="btnNext">بعدی</button>
      </div>
    </div>
  </div>

  <div id="owner-pane-queues" class="stack-col" style="display: none;">
    <div class="surface-panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title" data-i18n="ownerSchedTitle">⏳ صف حذف‌های زمان‌دار (Scheduled Deletions)</h2>
          <p class="panel-sub" id="owner-sched-summary" data-i18n="ownerSchedLoading">بارگذاری صف...</p>
        </div>
        <div class="crm-row-actions">
          <select id="owner-sched-status" class="select-field" style="width: auto;" data-change="owner:queues-load">
            <option value="all">همه وضعیت‌ها</option>
            <option value="pending">در انتظار (Pending)</option>
            <option value="done">انجام‌شده (Done)</option>
            <option value="failed">ناموفق (Failed)</option>
          </select>
          <button type="button" class="btn btn-primary btn-sm" data-action="owner:sched-run" data-i18n="ownerSchedRun">⚡ اجرای سررسیدها</button>
          <button type="button" class="btn btn-subtle btn-sm" data-action="owner:sched-prune" data-i18n="ownerSchedPrune">🧹 پاکسازی غیرفعال</button>
        </div>
      </div>
      <div id="owner-sched-list" class="panel-body"></div>
    </div>

    <div class="surface-panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title" data-i18n="ownerRadarTitle">🛡️ رادار زنده اسپم و ضدحذف (Spam Radar State)</h2>
          <p class="panel-sub" id="owner-radar-state-summary" data-i18n="ownerRadarSub">پنجره‌های فعال در حال پایش</p>
        </div>
        <button type="button" class="btn btn-outline-danger btn-sm" data-action="owner:radar-clear" data-i18n="ownerRadarReset">🧹 ریست همه</button>
      </div>
      <div id="owner-spam-radar-list" class="panel-body"></div>
    </div>

    <div class="surface-panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title" data-i18n="ownerRemTitle">⏰ مدیریت یکپارچه تمام یادآورها (CRM Reminders)</h2>
          <p class="panel-sub" id="owner-rem-summary" data-i18n="ownerRemSub">همه یادآورهای ثبت‌شده در کل مشتریان</p>
        </div>
        <select id="owner-rem-status" class="select-field" style="width: auto;" data-change="owner:queues-load">
          <option value="all">همه یادآورها</option>
          <option value="pending">در انتظار (Pending)</option>
          <option value="dismissed">تکمیل‌شده (Dismissed)</option>
        </select>
      </div>
      <div id="owner-all-reminders-list" class="panel-body"></div>
    </div>
  </div>

  <div id="owner-pane-settings" class="stack-col" style="display: none;">
    <div class="surface-panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title" data-i18n="ownerDndTitle">🔕 حالت مزاحم نشو (DND) و تنظیمات مخفی عملیاتی</h2>
          <p class="panel-sub" id="owner-dnd-status" data-i18n="ownerDndInit">وضعیت DND و تنظیمات مستقیم سامانه</p>
        </div>
      </div>
      <div class="panel-body">
        <div class="control-block">
          <div class="control-block-label" data-i18n="ownerDndLabel">حالت مزاحم نشو (DND) — توقف موقت پاسخ‌های خودکار منشی و FAQ</div>
          <div class="button-strip">
            <button type="button" class="btn btn-subtle btn-sm" data-action="owner:dnd" data-minutes="30" data-i18n="ownerDnd30m">۳۰ دقیقه</button>
            <button type="button" class="btn btn-subtle btn-sm" data-action="owner:dnd" data-minutes="60" data-i18n="ownerDnd1h">۱ ساعت</button>
            <button type="button" class="btn btn-subtle btn-sm" data-action="owner:dnd" data-minutes="180" data-i18n="ownerDnd3h">۳ ساعت</button>
            <button type="button" class="btn btn-subtle btn-sm" data-action="owner:dnd" data-minutes="720" data-i18n="ownerDnd12h">۱۲ ساعت</button>
            <button type="button" class="btn btn-outline-danger btn-sm" data-action="owner:dnd" data-minutes="0" data-i18n="ownerDndOff">خاموش کردن DND</button>
          </div>
        </div>
        <div class="credentials-grid" style="margin-top: 12px;">
          <div class="form-inline-save">
            <input type="text" id="owner-admin-chat-input" class="input-field mono" data-i18n-ph="ownerAdminChatPh" placeholder="admin_chat_id (چت پیوی اعلان‌های مالک)" dir="ltr">
            <button type="button" class="btn btn-primary btn-sm" data-action="owner:save-admin-chat" data-i18n="ownerSaveAdminChat">ذخیره چت مالک</button>
          </div>
          <div class="form-inline-save">
            <input type="number" id="owner-backup-days-input" class="input-field mono" min="0" max="365" data-i18n-ph="ownerBackupDaysPh" placeholder="auto_backup_days (روز، 0 = خاموش)">
            <button type="button" class="btn btn-primary btn-sm" data-action="owner:save-backup-days" data-i18n="ownerSaveBackupDays">ذخیره دوره بک‌آپ خودکار</button>
          </div>
        </div>
      </div>
    </div>

    <div class="surface-panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title" data-i18n="ownerKvTitle">🗝 جدول خام تنظیمات دیتابیس (bot_settings)</h2>
          <p class="panel-sub" data-i18n="ownerKvSub">مشاهده، ویرایش، افزودن یا حذف مستقیم هر کلید در bot_settings</p>
        </div>
      </div>
      <div class="panel-body">
        <div class="crm-direct-lookup" style="flex-wrap: wrap; margin-bottom: 12px;">
          <input type="text" id="owner-kv-key" class="input-field mono" data-i18n-ph="ownerKvKeyPh" placeholder="نام کلید (Key)..." dir="ltr" style="flex: 1 1 180px;">
          <input type="text" id="owner-kv-val" class="input-field mono" data-i18n-ph="ownerKvValPh" placeholder="مقدار (Value)..." style="flex: 2 1 220px;">
          <button type="button" class="btn btn-primary btn-sm" data-action="owner:kv-save" data-i18n="ownerKvSave">ذخیره کلید</button>
        </div>
        <input type="text" id="owner-kv-filter" class="input-field" data-i18n-ph="ownerKvFilterPh" placeholder="فیلتر کلیدها..." style="margin-bottom: 10px;" data-input="owner:kv-filter">
        <div id="owner-kv-list" class="raw-kv-table"></div>
      </div>
    </div>
  </div>

  <div id="owner-pane-tables" class="stack-col" style="display: none;">
    <div class="surface-panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title" data-i18n="ownerTablesTitle">🗄 نمای کلی تمام ۱۵ جدول دیتابیس SQLite</h2>
          <p class="panel-sub" data-i18n="ownerTablesSub">تعداد ردیف‌های زنده هر جدول — روی هر جدول کلیک کنید تا ردیف‌های خام آن را ببینید</p>
        </div>
        <div class="crm-row-actions" style="flex-wrap: wrap;">
          <button type="button" class="btn btn-subtle btn-sm" data-action="owner:sync-counters" data-i18n="ownerSyncCounters">🔄 همگام‌سازی شمارنده‌های مشتریان</button>
          <button type="button" class="btn btn-primary btn-sm" data-action="owner:rebuild-stats" data-i18n="ownerRebuildStats">📊 بازسازی آمار نمودار از داده‌ها</button>
        </div>
      </div>
      <div id="owner-tables-grid" class="owner-tables-grid panel-body"></div>
    </div>

    <div class="surface-panel" id="owner-table-preview-panel" style="display: none;">
      <div class="panel-header">
        <div>
          <h2 class="panel-title mono" dir="ltr" id="owner-preview-table-name">table</h2>
          <p class="panel-sub" id="owner-preview-table-meta" data-i18n="ownerTableMetaInit">نمایش ردیف‌های خام جدول</p>
        </div>
        <button type="button" class="btn btn-subtle btn-sm" data-action="owner:table-refresh" data-i18n="ownerTableRefresh">🔄 تازه‌سازی جدول</button>
      </div>
      <div id="owner-table-rows-wrap" class="raw-table-wrap panel-body"></div>
    </div>
  </div>
`;

function ensureMounted() {
  if (mounted) return;
  const host = document.getElementById('tab-owner');
  if (!host) return;
  host.innerHTML = OWNER_TEMPLATE;
  applyDeclarativeI18n(host);
  mounted = true;
}

function renderOwnerConnections(res) {
  state.ownerConnections = res.items || [];
  const wrap = document.getElementById('owner-connections-list');
  const sum = document.getElementById('owner-conn-summary');
  if (!wrap) return;
  const fa = isFa();
  if (sum) {
    sum.innerText = fa
      ? `${res.activeCount || 0} اتصال فعال از مجموع ${res.totalCount || 0} اتصال ثبت‌شده در دیتابیس`
      : `${res.activeCount || 0} active out of ${res.totalCount || 0} saved connections`;
  }
  if (state.ownerConnections.length === 0) {
    wrap.innerHTML = `<div class="empty-inline">${fa ? 'هیچ اتصال تلگرام بیزینسی ثبت نشده است.' : 'No business connections recorded.'}</div>`;
    return;
  }

  wrap.innerHTML = `<div class="owner-card-list">${state.ownerConnections.map((c, idx) => {
    const live = lastLiveVerifyMap.get(c.id);
    const liveBadge = live
      ? (live.liveOk
        ? `<span class="owner-badge owner-badge-ok">🟢 ${fa ? 'تأیید زنده تلگرام' : 'TG Live OK'}</span>`
        : `<span class="owner-badge owner-badge-danger">🔴 ${escapeHtml(live.error || (fa ? 'منقضی/نامعتبر' : 'Revoked/Invalid'))}</span>`)
      : '';
    return `
      <div class="owner-conn-card ${c.isPrimary ? 'is-primary' : ''} ${c.isEnabled ? '' : 'is-disabled'}">
        <div class="owner-conn-head">
          <div><strong>#${idx + 1} · </strong><span class="mono" dir="ltr">${escapeHtml(c.connectionId)}</span></div>
          <div class="owner-conn-badges">
            ${c.isPrimary ? `<span class="owner-badge owner-badge-primary">⭐ ${fa ? 'پیش‌فرض اصلی' : 'Primary'}</span>` : ''}
            <span class="owner-badge ${c.isEnabled ? 'owner-badge-ok' : 'owner-badge-danger'}">${c.isEnabled ? (fa ? 'فعال' : 'Enabled') : (fa ? 'غیرفعال' : 'Disabled')}</span>
            <span class="owner-badge ${c.canReply ? 'owner-badge-ok' : 'owner-badge-warn'}">${c.canReply ? (fa ? 'پاسخ‌دهی مجاز' : 'Can Reply') : (fa ? 'بدون مجوز پاسخ' : 'No Reply')}</span>
            ${liveBadge}
          </div>
        </div>
        <div class="owner-conn-meta">
          <span>${fa ? 'شناسه مالک:' : 'User ID:'} <code class="mono">${Number(c.userId)}</code></span>
          <span>${fa ? 'چت مالک:' : 'User Chat:'} <code class="mono">${Number(c.userChatId)}</code></span>
          <span>${fa ? 'مخاطبان متصل:' : 'Linked Customers:'} <strong class="mono">${Number(c.customerCount || 0)}</strong></span>
          <span>${fa ? 'پیام‌ها:' : 'Messages:'} <strong class="mono">${Number(c.messageCount || 0)}</strong></span>
          <span>${fa ? 'ثبت:' : 'Created:'} ${escapeHtml(formatTsShort(c.createdAt))}</span>
          <span>${fa ? 'بروزرسانی:' : 'Updated:'} ${escapeHtml(formatTsShort(c.updatedAt))}</span>
        </div>
        <div class="owner-conn-actions">
          <button type="button" class="btn btn-subtle btn-xs" data-action="owner:conn-verify-one" data-id="${c.id}">🔄 ${fa ? 'تست زنده' : 'Verify'}</button>
          ${!c.isPrimary ? `<button type="button" class="btn btn-subtle btn-xs" data-action="owner:conn-primary" data-id="${c.id}">⭐ ${fa ? 'انتخاب پیش‌فرض' : 'Set Primary'}</button>` : ''}
          <button type="button" class="btn btn-subtle btn-xs" data-action="owner:conn-toggle" data-id="${c.id}" data-next="${c.isEnabled ? 'false' : 'true'}">${c.isEnabled ? (fa ? '⏸ غیرفعال‌کردن' : 'Disable') : (fa ? '▶️ فعال‌کردن' : 'Enable')}</button>
          <button type="button" class="btn btn-outline-danger btn-xs" data-action="owner:conn-del" data-id="${c.id}">🗑 ${fa ? 'حذف' : 'Delete'}</button>
        </div>
      </div>
    `;
  }).join('')}</div>`;
}

async function loadOwnerConnections() {
  const wrap = document.getElementById('owner-connections-list');
  if (wrap) wrap.innerHTML = skeletonHtml(3);
  try {
    renderOwnerConnections(await callEndpoint('ownerOps', { action: 'connectionsList' }));
  } catch (err) {
    if (wrap) wrap.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

async function loadOwnerActivityLogs(page = 1) {
  state.ownerLogsPage = Math.max(1, Number(page) || 1);
  const listEl = document.getElementById('owner-logs-list');
  const sumEl = document.getElementById('owner-logs-summary');
  const typeSel = document.getElementById('owner-logs-type');
  const query = document.getElementById('owner-logs-query')?.value.trim() || '';
  const typeFilter = typeSel?.value || 'all';
  if (listEl) listEl.innerHTML = skeletonHtml(5);

  try {
    const res = await callEndpoint('ownerOps', {
      action: 'activityLogsList', page: state.ownerLogsPage, pageSize: 30, type: typeFilter, query,
    });
    state.ownerLogsTotalPages = res.totalPages || 1;
    const fa = isFa();
    if (sumEl) {
      sumEl.innerText = fa
        ? `${res.total || 0} رویداد ثبت‌شده (صفحه ${res.page || 1} از ${state.ownerLogsTotalPages})`
        : `${res.total || 0} logs (Page ${res.page || 1} of ${state.ownerLogsTotalPages})`;
    }
    if (typeSel && Array.isArray(res.types)) {
      const cur = typeSel.value || 'all';
      typeSel.innerHTML = `<option value="all">${fa ? 'همه دسته‌ها' : 'All Types'}</option>` +
        res.types.map((tp) => `<option value="${escapeHtml(tp.type)}">${escapeHtml(tp.type)} (${tp.count})</option>`).join('');
      typeSel.value = cur;
    }
    const items = res.items || [];
    if (listEl) {
      listEl.innerHTML = items.length === 0
        ? `<div class="empty-inline">${fa ? 'لاگی یافت نشد' : 'No activity logs found'}</div>`
        : items.map((l) => `
          <div class="owner-log-row">
            <div class="owner-log-head">
              <div class="crm-row-actions">
                <span class="event-time mono">#${l.id}</span>
                <span class="event-type mono">${escapeHtml(l.type)}</span>
                <span class="muted-meta mono">${escapeHtml(formatTsShort(l.createdAt))}</span>
              </div>
              <button type="button" class="btn btn-outline-danger btn-xs" data-action="owner:log-del" data-id="${l.id}">${fa ? 'حذف' : 'Delete'}</button>
            </div>
            <div class="event-text">${escapeHtml(l.details)}</div>
            ${l.meta ? `<pre class="owner-meta-pre">${escapeHtml(typeof l.meta === 'string' ? l.meta : JSON.stringify(l.meta, null, 2))}</pre>` : ''}
          </div>
        `).join('');
    }
    const pagBar = document.getElementById('owner-logs-pagination');
    const pagStatus = document.getElementById('owner-logs-page-status');
    if (pagBar && pagStatus) {
      pagBar.style.display = state.ownerLogsTotalPages > 1 ? 'flex' : 'none';
      pagStatus.innerText = fa ? `صفحه ${state.ownerLogsPage} از ${state.ownerLogsTotalPages}` : `Page ${state.ownerLogsPage} of ${state.ownerLogsTotalPages}`;
    }
  } catch (err) {
    if (listEl) listEl.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

async function loadOwnerQueues() {
  const fa = isFa();
  const schedStatus = document.getElementById('owner-sched-status')?.value || 'all';
  const remStatus = document.getElementById('owner-rem-status')?.value || 'all';
  try {
    const [schedRes, radarRes, remRes] = await Promise.all([
      callEndpoint('ownerOps', { action: 'scheduledDeletionsList', status: schedStatus }),
      callEndpoint('ownerOps', { action: 'spamRadarList' }),
      callEndpoint('ownerOps', { action: 'remindersList', status: remStatus }),
    ]);

    const schedEl = document.getElementById('owner-sched-list');
    const schedSum = document.getElementById('owner-sched-summary');
    if (schedSum && schedRes.counts) {
      const c = schedRes.counts;
      schedSum.innerText = fa ? `در انتظار: ${c.pending || 0} · انجام‌شده: ${c.done || 0} · ناموفق: ${c.failed || 0}` : `Pending: ${c.pending || 0} · Done: ${c.done || 0} · Failed: ${c.failed || 0}`;
    }
    if (schedEl) {
      const items = schedRes.items || [];
      schedEl.innerHTML = items.length === 0
        ? `<div class="empty-inline">${fa ? 'صف حذف زمان‌دار خالی است' : 'Scheduled deletion queue is empty'}</div>`
        : `<div class="owner-card-list">${items.map((item) => `
          <div class="sec-admin-row">
            <div class="sec-admin-info">
              <div class="pipeline-card-name">${escapeHtml(item.customerName)} · <span class="mono">#${item.messageId}</span></div>
              <div class="pipeline-card-meta mono" dir="ltr">chat:${item.chatId} · status:${escapeHtml(item.status)} · deleteAt:${escapeHtml(formatTsShort(item.deleteAt))}</div>
            </div>
            <button type="button" class="btn btn-outline-danger btn-xs" data-action="owner:sched-del" data-id="${item.id}">${fa ? 'حذف' : 'Delete'}</button>
          </div>
        `).join('')}</div>`;
    }

    const radarEl = document.getElementById('owner-spam-radar-list');
    const radarSum = document.getElementById('owner-radar-state-summary');
    if (radarSum) radarSum.innerText = fa ? `${radarRes.total || 0} مخاطب در پنجره ضداسپم فعال` : `${radarRes.total || 0} active tracked chat windows`;
    if (radarEl) {
      const items = radarRes.items || [];
      radarEl.innerHTML = items.length === 0
        ? `<div class="empty-inline">${fa ? 'هیچ پنجره ضداسپم فعالی ثبت نشده است' : 'No active spam radar windows'}</div>`
        : `<div class="owner-card-list">${items.map((r) => `
          <div class="sec-admin-row">
            <div class="sec-admin-info">
              <div class="pipeline-card-name">${escapeHtml(r.customerName)} (<span class="mono">${r.chatId}</span>)</div>
              <div class="pipeline-card-meta mono" dir="ltr">hits:${r.hitsCount} · lastAlert:${escapeHtml(formatTsShort(r.lastAlertAt))} · updated:${escapeHtml(formatTsShort(r.updatedAt))}</div>
            </div>
            <button type="button" class="btn btn-subtle btn-xs" data-action="owner:radar-clear" data-chat-id="${r.chatId}">${fa ? 'ریست' : 'Reset'}</button>
          </div>
        `).join('')}</div>`;
    }

    const remEl = document.getElementById('owner-all-reminders-list');
    const remSum = document.getElementById('owner-rem-summary');
    if (remSum && remRes.counts) {
      remSum.innerText = fa ? `در انتظار: ${remRes.counts.pending || 0} · تکمیل‌شده: ${remRes.counts.dismissed || 0}` : `Pending: ${remRes.counts.pending || 0} · Dismissed: ${remRes.counts.dismissed || 0}`;
    }
    if (remEl) {
      const items = remRes.items || [];
      remEl.innerHTML = items.length === 0
        ? `<div class="empty-inline">${fa ? 'یادآوری ثبت نشده است' : 'No reminders found'}</div>`
        : `<div class="owner-card-list">${items.map((r) => `
          <div class="sec-admin-row">
            <div class="sec-admin-info">
              <div class="pipeline-card-name">${escapeHtml(r.customerName)} · ${escapeHtml(r.status)}</div>
              <div>${escapeHtml(r.text)}</div>
              <div class="pipeline-card-meta mono" dir="ltr">chat:${r.chatId} · ${escapeHtml(formatTsShort(r.remindAt))}</div>
            </div>
            <div class="crm-row-actions">
              ${r.status !== 'dismissed' ? `<button type="button" class="btn btn-subtle btn-xs" data-action="owner:rem-op" data-op="complete" data-id="${r.id}">✓</button>` : ''}
              <button type="button" class="btn btn-subtle btn-xs" data-action="owner:rem-op" data-op="snooze" data-id="${r.id}" data-offset="3600">+1h</button>
              <button type="button" class="btn btn-subtle btn-xs" data-action="archive:open-customer" data-chat-id="${r.chatId}">${fa ? 'پرونده' : 'Dossier'}</button>
              <button type="button" class="btn btn-outline-danger btn-xs" data-action="owner:rem-op" data-op="delete" data-id="${r.id}">🗑</button>
            </div>
          </div>
        `).join('')}</div>`;
    }
  } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
}

function renderOwnerRawSettings() {
  const wrap = document.getElementById('owner-kv-list');
  if (!wrap) return;
  const q = (document.getElementById('owner-kv-filter')?.value || '').trim().toLowerCase();
  const fa = isFa();
  const rows = state.ownerRawSettings.filter((r) => !q || String(r.key).toLowerCase().includes(q) || String(r.value).toLowerCase().includes(q));
  if (rows.length === 0) {
    wrap.innerHTML = `<div class="empty-inline">${fa ? 'کلیدی یافت نشد' : 'No settings matched'}</div>`;
    return;
  }
  wrap.innerHTML = rows.map((r) => `
    <div class="raw-kv-row">
      <span class="raw-kv-key mono" dir="ltr">${escapeHtml(r.key)}</span>
      <input type="text" class="input-field mono raw-kv-input" value="${escapeHtml(r.value)}" dir="auto">
      <button type="button" class="btn btn-primary btn-xs" data-action="owner:kv-save-row" data-key="${escapeHtml(r.key)}">${fa ? 'ذخیره' : 'Save'}</button>
      <button type="button" class="btn btn-outline-danger btn-xs" data-action="owner:kv-del" data-key="${escapeHtml(r.key)}">${fa ? 'حذف' : 'Del'}</button>
    </div>
  `).join('');
}

async function loadOwnerSettings() {
  try {
    const res = await callEndpoint('ownerOps', { action: 'settingsList' });
    state.ownerRawSettings = res.items || [];
    const fa = isFa();
    const dndEl = document.getElementById('owner-dnd-status');
    if (dndEl) {
      if (res.dndRemainingSec > 0) {
        const mins = Math.ceil(res.dndRemainingSec / 60);
        dndEl.innerText = fa
          ? `🔕 حالت مزاحم نشو فعال است (حدود ${mins} دقیقه باقی‌مانده تا ${formatTsShort(res.dndUntil)})`
          : `🔕 DND active (~${mins}m left until ${formatTsShort(res.dndUntil)})`;
      } else {
        dndEl.innerText = fa ? '🔔 حالت مزاحم نشو خاموش است' : '🔔 DND is inactive';
      }
    }
    const adminChatIn = document.getElementById('owner-admin-chat-input');
    if (adminChatIn) adminChatIn.value = res.adminChatId || '';
    const backupDaysIn = document.getElementById('owner-backup-days-input');
    if (backupDaysIn) backupDaysIn.value = String(res.autoBackupDays ?? 7);
    renderOwnerRawSettings();
  } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
}

async function saveOwnerRawSetting(keyOverride = null, valOverride = null) {
  const key = keyOverride !== null ? String(keyOverride).trim() : (document.getElementById('owner-kv-key')?.value.trim() || '');
  const value = valOverride !== null ? String(valOverride) : (document.getElementById('owner-kv-val')?.value ?? '');
  if (!key) {
    triggerToast(isFa() ? 'نام کلید را وارد کنید' : 'Setting key is required', true);
    return;
  }
  try {
    const res = await callEndpoint('ownerOps', { action: 'settingsSet', key, value });
    triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    if (keyOverride === null) {
      const kEl = document.getElementById('owner-kv-key');
      const vEl = document.getElementById('owner-kv-val');
      if (kEl) kEl.value = '';
      if (vEl) vEl.value = '';
    }
    loadOwnerSettings();
    nav.loadSystemControls();
    nav.loadOperationsDashboard();
  } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
}

async function loadOwnerTables() {
  const grid = document.getElementById('owner-tables-grid');
  if (grid) grid.innerHTML = skeletonHtml(4);
  try {
    const res = await callEndpoint('ownerOps', { action: 'tablesSummary' });
    const tables = res.tables || [];
    const fa = isFa();
    if (grid) {
      grid.innerHTML = tables.map((tb) => `
        <button type="button" class="owner-table-tile ${state.activeInspectedTable === tb.name ? 'active' : ''}" data-action="owner:table-inspect" data-table="${escapeHtml(tb.name)}">
          <div>
            <div class="topic-name mono" dir="ltr">${escapeHtml(tb.name)}</div>
            <div class="topic-desc">${escapeHtml(fa ? tb.labelFa : (tb.labelEn || TABLE_LABELS_EN[tb.name] || tb.name))}</div>
          </div>
          <span class="owner-badge mono">${Number(tb.rows || 0).toLocaleString('en-US')}</span>
        </button>
      `).join('');
    }
  } catch (err) {
    if (grid) grid.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

async function inspectOwnerTable(tableName) {
  if (!tableName) return;
  state.activeInspectedTable = tableName;
  const panel = document.getElementById('owner-table-preview-panel');
  const title = document.getElementById('owner-preview-table-name');
  const meta = document.getElementById('owner-preview-table-meta');
  const wrap = document.getElementById('owner-table-rows-wrap');
  if (panel) panel.style.display = 'block';
  if (title) title.innerText = tableName;
  if (wrap) wrap.innerHTML = skeletonHtml(4);

  try {
    const res = await callEndpoint('ownerOps', { action: 'tableRows', table: tableName, limit: 25 });
    const rows = res.rows || [];
    const fa = isFa();
    if (meta) meta.innerText = fa ? `نمایش ${rows.length} ردیف اخیر از مجموع ${res.total || 0} ردیف` : `Showing ${rows.length} recent rows of ${res.total || 0}`;
    loadOwnerTables();
    if (!wrap) return;
    if (rows.length === 0) {
      wrap.innerHTML = `<div class="empty-inline">${fa ? 'این جدول خالی است' : 'Table is empty'}</div>`;
      return;
    }
    const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
    wrap.innerHTML = `
      <table class="raw-table mono">
        <thead><tr>${cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>
        <tbody>
          ${rows.map((r) => `<tr>${cols.map((c) => {
            const raw = r[c];
            const txt = raw === null || raw === undefined ? 'NULL' : (typeof raw === 'object' ? JSON.stringify(raw) : String(raw));
            return `<td title="${escapeHtml(txt)}">${escapeHtml(txt.slice(0, 120))}</td>`;
          }).join('')}</tr>`).join('')}
        </tbody>
      </table>
    `;
  } catch (err) {
    if (wrap) wrap.innerHTML = `<div class="empty-inline danger-text">ERR: ${escapeHtml(err.message)}</div>`;
  }
}

export function loadOwnerSection(section = state.activeOwnerSection) {
  ensureMounted();
  const host = document.getElementById('tab-owner');
  if (host) applyDeclarativeI18n(host);
  const target = section || 'connections';
  state.activeOwnerSection = target;
  highlightSegment('seg-owner-section', target);
  ['connections', 'logs', 'queues', 'settings', 'tables'].forEach((s) => {
    const el = document.getElementById(`owner-pane-${s}`);
    if (el) el.style.display = s === target ? (s === 'connections' || s === 'logs' ? 'block' : 'flex') : 'none';
  });
  if (target === 'connections') loadOwnerConnections();
  else if (target === 'logs') loadOwnerActivityLogs(1);
  else if (target === 'queues') loadOwnerQueues();
  else if (target === 'settings') loadOwnerSettings();
  else if (target === 'tables') loadOwnerTables();
}

registerActions({
  'owner:section': (el) => loadOwnerSection(el.dataset.val),
  'owner:conn-verify-all': async () => {
    try {
      triggerToast(isFa() ? 'در حال استعلام زنده اتصالات از تلگرام...' : 'Probing Telegram Business connections...');
      const res = await callEndpoint('ownerOps', { action: 'connectionsVerify' });
      lastLiveVerifyMap = new Map((res.verifyResults || []).map((r) => [r.id, r]));
      renderOwnerConnections(res);
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      nav.loadOperationsDashboard();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:conn-verify-one': async (el) => {
    try {
      const res = await callEndpoint('ownerOps', { action: 'connectionsVerify', id: Number(el.dataset.id) });
      for (const r of (res.verifyResults || [])) lastLiveVerifyMap.set(r.id, r);
      renderOwnerConnections(res);
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      nav.loadOperationsDashboard();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:conn-primary': async (el) => {
    try {
      const res = await callEndpoint('ownerOps', { action: 'connectionUpdate', id: Number(el.dataset.id), setPrimary: true });
      renderOwnerConnections(res);
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      nav.loadOperationsDashboard();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:conn-toggle': async (el) => {
    try {
      const res = await callEndpoint('ownerOps', { action: 'connectionUpdate', id: Number(el.dataset.id), isEnabled: el.dataset.next === 'true' });
      renderOwnerConnections(res);
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      nav.loadOperationsDashboard();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:conn-del': (el) => {
    const id = Number(el.dataset.id);
    openConfirmModal(
      isFa() ? 'حذف اتصال بیزینس' : 'Delete Business Connection',
      isFa() ? 'این رکورد اتصال از دیتابیس حذف و مخاطبان آن به اتصال فعال دیگر منتقل می‌شوند. ادامه می‌دهید؟' : 'Remove this connection record and reassign linked customers to another active connection?',
      isFa() ? 'حذف اتصال' : 'Delete',
      async () => {
        try {
          const res = await callEndpoint('ownerOps', { action: 'connectionDelete', id, reassign: true });
          lastLiveVerifyMap.delete(id);
          renderOwnerConnections(res);
          triggerToast(localizeServerMsg(res.message, t('toastSaved')));
          nav.loadOperationsDashboard();
        } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
      }
    );
  },
  'owner:conn-prune': () => {
    openConfirmModal(
      isFa() ? 'پاکسازی اتصالات غیرفعال' : 'Prune Disabled Connections',
      isFa() ? 'تمام اتصالات غیرفعال یا منقضی‌شده حذف شوند؟' : 'Remove all disabled/revoked business connection rows?',
      isFa() ? 'پاکسازی' : 'Prune',
      async () => {
        try {
          const res = await callEndpoint('ownerOps', { action: 'connectionsPrune' });
          renderOwnerConnections(res);
          triggerToast(localizeServerMsg(res.message, t('toastSaved')));
          nav.loadOperationsDashboard();
        } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
      }
    );
  },
  'owner:logs-search': () => {
    clearTimeout(ownerLogsDebounce);
    ownerLogsDebounce = setTimeout(() => loadOwnerActivityLogs(1), 220);
  },
  'owner:logs-load': () => loadOwnerActivityLogs(1),
  'owner:logs-page': (el) => {
    const next = Math.max(1, Math.min(state.ownerLogsTotalPages, state.ownerLogsPage + Number(el.dataset.delta || 0)));
    if (next !== state.ownerLogsPage) loadOwnerActivityLogs(next);
  },
  'owner:log-del': async (el) => {
    try {
      const res = await callEndpoint('ownerOps', { action: 'activityLogDelete', id: Number(el.dataset.id) });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      loadOwnerActivityLogs(state.ownerLogsPage);
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:queues-load': () => loadOwnerQueues(),
  'owner:sched-run': async () => {
    try {
      const res = await callEndpoint('ownerOps', { action: 'scheduledDeletionsRun' });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      loadOwnerQueues();
      nav.loadOperationsDashboard();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:sched-del': async (el) => {
    try {
      const res = await callEndpoint('ownerOps', { action: 'scheduledDeletionDelete', id: Number(el.dataset.id) });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      loadOwnerQueues();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:sched-prune': async () => {
    try {
      const res = await callEndpoint('ownerOps', { action: 'scheduledDeletionsPrune' });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      loadOwnerQueues();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:radar-clear': async (el) => {
    const chatId = el.dataset.chatId ? Number(el.dataset.chatId) : undefined;
    try {
      const res = await callEndpoint('ownerOps', { action: 'spamRadarClear', chatId });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      loadOwnerQueues();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:rem-op': async (el) => {
    try {
      const res = await callEndpoint('ownerOps', {
        action: 'reminderAction',
        reminderAction: el.dataset.op,
        id: Number(el.dataset.id),
        offsetSec: Number(el.dataset.offset || 3600),
      });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      loadOwnerQueues();
      nav.loadOperationsDashboard();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:dnd': async (el) => {
    const minutes = Number(el.dataset.minutes || 0);
    try {
      const res = await callEndpoint('ownerOps', { action: 'setDnd', off: minutes <= 0, minutes });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      loadOwnerSettings();
      nav.loadOperationsDashboard();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:save-admin-chat': () => saveOwnerRawSetting('admin_chat_id', document.getElementById('owner-admin-chat-input')?.value.trim() || ''),
  'owner:save-backup-days': async () => {
    const raw = Number(document.getElementById('owner-backup-days-input')?.value ?? 7);
    if (!Number.isFinite(raw) || raw < 0 || raw > 365) {
      triggerToast(isFa() ? 'عدد بین 0 تا 365 وارد کنید' : 'Enter days between 0 and 365', true);
      return;
    }
    try {
      const res = await callEndpoint('systemOps', { action: 'updateSettings', settings: { autoBackupDays: Math.trunc(raw) } });
      state.systemData = res;
      nav.renderSystemControls(res);
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      loadOwnerSettings();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:kv-filter': () => renderOwnerRawSettings(),
  'owner:kv-save': () => saveOwnerRawSetting(),
  'owner:kv-save-row': (el) => {
    const row = el.closest('.raw-kv-row');
    const val = row?.querySelector('.raw-kv-input')?.value ?? '';
    saveOwnerRawSetting(el.dataset.key, val);
  },
  'owner:kv-del': (el) => {
    const key = el.dataset.key;
    if (!key) return;
    openConfirmModal(
      isFa() ? 'حذف کلید تنظیمات' : 'Delete Setting Key',
      isFa() ? `کلید «${key}» از bot_settings حذف شود؟` : `Delete "${key}" from bot_settings?`,
      isFa() ? 'حذف' : 'Delete',
      async () => {
        try {
          const res = await callEndpoint('ownerOps', { action: 'settingsDelete', key });
          triggerToast(localizeServerMsg(res.message, t('toastSaved')));
          loadOwnerSettings();
        } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
      }
    );
  },
  'owner:table-inspect': (el) => inspectOwnerTable(el.dataset.table),
  'owner:table-refresh': () => inspectOwnerTable(state.activeInspectedTable),
  'owner:rebuild-stats': async () => {
    try {
      triggerToast(isFa() ? 'در حال بازسازی آمار روزانه از داده‌های واقعی...' : 'Rebuilding daily_stats...');
      const res = await callEndpoint('ownerOps', { action: 'dailyStatsRebuild' });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      nav.loadOperationsDashboard();
      loadOwnerTables();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'owner:sync-counters': async () => {
    try {
      triggerToast(isFa() ? 'در حال بازشماری و همگام‌سازی شمارنده‌های پرونده مشتریان...' : 'Syncing customer counters...');
      const res = await callEndpoint('ownerOps', { action: 'syncCustomerCounters' });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      nav.loadOperationsDashboard();
      loadOwnerTables();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
});
