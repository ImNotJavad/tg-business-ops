// src/web/views/drawer.js: Customer Dossier Drawer (Analytics, Reminders, Tags, Replies, Vault, HTML Export & Tech Metadata).
import { callEndpoint } from '../core/api.js';
import { escapeHtml, formatTsShort, highlightSegment, localizeServerMsg, openConfirmModal, skeletonHtml, triggerToast } from '../core/dom.js';
import { registerActions } from '../core/events.js';
import { t } from '../core/i18n.js';
import { nav, registerNav } from '../core/nav.js';
import { isFa, state } from '../core/state.js';

const DRAWER_TOGGLE_MAP = {
  toggleVip: { prop: 'isVip', elId: 'drawer-toggle-vip' },
  toggleIgnore: { prop: 'isIgnored', elId: 'drawer-toggle-ignore' },
  toggleMirror: { prop: 'mirrorMode', elId: 'drawer-toggle-mirror' },
  toggleAntiWipe: { prop: 'antiWipeShield', elId: 'drawer-toggle-shield' },
};

const DRAWER_STATUS_META = {
  archived: { fa: 'بایگانی‌شده', en: 'Archived', cls: '' },
  edited: { fa: 'ویرایش‌شده', en: 'Edited', cls: 'status-warn' },
  deleted: { fa: 'حذف‌شده', en: 'Deleted', cls: 'status-danger' },
  timed_vaulted: { fa: 'رسانه زماندار (گاوصندوق)', en: 'Vaulted Timed Media', cls: 'status-ok' },
};

const DRAWER_IDENTITY_LABELS = {
  fa: { contact: 'ثبت مخاطب', firstName: 'نام', lastName: 'نام خانوادگی', name: 'نام پروفایل', username: 'یوزرنیم', bio: 'بیوگرافی', photo: 'عکس پروفایل' },
  en: { contact: 'New Contact', firstName: 'First Name', lastName: 'Last Name', name: 'Display Name', username: 'Username', bio: 'Bio', photo: 'Profile Photo' },
};

function syncDrawerToggles(c) {
  for (const { prop, elId } of Object.values(DRAWER_TOGGLE_MAP)) {
    const el = document.getElementById(elId);
    if (el && c) el.checked = prop === 'antiWipeShield' ? c[prop] !== false : Boolean(c[prop]);
  }
}

function renderDrawerAnalytics(analytics) {
  const container = document.getElementById('drawer-analytics-body');
  if (!container) return;
  const fa = isFa();
  if (!analytics) {
    container.innerHTML = `<div class="empty-inline">${fa ? 'داده‌ای برای تحلیل موجود نیست' : 'No analytics available'}</div>`;
    return;
  }
  const presenceLabels = fa
    ? { very_active: 'بسیار فعال', regular: 'منظم', occasional: 'پراکنده', quiet: 'کم‌فعالیت' }
    : { very_active: 'Very Active', regular: 'Regular', occasional: 'Occasional', quiet: 'Quiet' };
  const mediaLabels = fa
    ? { text: 'متن', photo: 'تصویر', video: 'ویدیو', voice: 'ویس', video_note: 'ویدیو نوت', document: 'سند' }
    : { text: 'Text', photo: 'Photo', video: 'Video', voice: 'Voice', video_note: 'Video Note', document: 'Doc' };

  const delRateCls = analytics.deletionRate >= 20 ? 'status-danger' : (analytics.deletionRate >= 8 ? 'status-warn' : 'status-ok');
  const peakLabel = fa ? analytics.peakWindowFa : analytics.peakWindowEn;
  const respHtml = analytics.avgResponseSec > 0
    ? (analytics.avgResponseSec >= 60
        ? `<span class="mono">${Math.round(analytics.avgResponseSec / 60)}</span> ${fa ? 'دقیقه' : 'min'}`
        : `<span class="mono">${analytics.avgResponseSec}</span> ${fa ? 'ثانیه' : 's'}`)
    : '—';
  const mediaParts = Object.entries(analytics.mediaBreakdown || {})
    .filter(([, cnt]) => cnt > 0)
    .map(([k, cnt]) => `${mediaLabels[k] || k} <span class="mono">${cnt}</span>`);

  container.innerHTML = `
    <div class="analytics-grid">
      <div class="analytics-cell"><span class="analytics-lbl">${fa ? 'نرخ حذف پیام' : 'Deletion Rate'}</span><span class="analytics-val mono ${delRateCls}">${analytics.deletionRate}%</span></div>
      <div class="analytics-cell"><span class="analytics-lbl">${fa ? 'اوج فعالیت' : 'Peak Window'}</span><span class="analytics-val">${escapeHtml(peakLabel)}</span></div>
      <div class="analytics-cell"><span class="analytics-lbl">${fa ? 'میانگین پاسخ' : 'Avg Response'}</span><span class="analytics-val">${respHtml}</span></div>
      <div class="analytics-cell"><span class="analytics-lbl">${fa ? 'جلسات · سطح حضور' : 'Sessions · Activity'}</span><span class="analytics-val"><span class="mono">${analytics.activeSessions}</span> · ${escapeHtml(presenceLabels[analytics.presenceLevel] || analytics.presenceLevel)}</span></div>
    </div>
    <div class="day-night-block">
      <div class="day-night-head">
        <span>${fa ? 'الگوی روز و شب (تهران)' : 'Day vs. Night Pattern'}</span>
        <span class="mono">${fa ? `روز ${analytics.dayPct}% · شب ${analytics.nightPct}%` : `Day ${analytics.dayPct}% · Night ${analytics.nightPct}%`}</span>
      </div>
      <div class="day-night-bar" role="img" aria-label="Day ${analytics.dayPct}% Night ${analytics.nightPct}%">
        <div class="day-fill" style="width: ${analytics.dayPct}%"></div>
        <div class="night-fill" style="width: ${analytics.nightPct}%"></div>
      </div>
    </div>
    ${mediaParts.length > 0 ? `<div class="analytics-media-line">${fa ? 'ترکیب رسانه‌ها:' : 'Media mix:'} ${mediaParts.join(' · ')}</div>` : ''}
  `;
}

function renderDrawerReminders(reminders) {
  const container = document.getElementById('drawer-reminders-list');
  if (!container) return;
  const fa = isFa();
  if (!reminders || reminders.length === 0) {
    container.innerHTML = `<div class="empty-inline">${fa ? 'یادآور پیگیری فعالی ثبت نشده است' : 'No follow-up reminders yet'}</div>`;
    return;
  }
  const statusMeta = {
    pending: { fa: 'در انتظار', en: 'Pending', cls: 'status-warn' },
    snoozed: { fa: 'تعویق‌شده', en: 'Snoozed', cls: '' },
    fired: { fa: 'ارسال‌شده', en: 'Fired', cls: 'status-warn' },
    dismissed: { fa: 'انجام‌شده', en: 'Done', cls: 'status-ok' },
  };
  container.innerHTML = reminders.map((r) => {
    const st = statusMeta[r.status] || statusMeta.pending;
    const due = new Date((r.remindAt || 0) * 1000).toLocaleString(fa ? 'fa-IR' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const isDone = r.status === 'dismissed';
    return `
      <div class="reminder-row ${isDone ? 'is-done' : ''}">
        <div class="dossier-msg-head">
          <span class="status-text ${st.cls}">${fa ? st.fa : st.en}</span>
          <span class="mono">${escapeHtml(due)}</span>
        </div>
        <div class="dossier-msg-text">${escapeHtml(r.text)}</div>
        <div class="reminder-actions">
          ${!isDone ? `<button type="button" class="btn btn-subtle btn-xs" data-action="drawer:rem-done" data-id="${r.id}">${fa ? 'انجام شد' : 'Done'}</button>` : ''}
          ${!isDone ? `<button type="button" class="btn btn-subtle btn-xs" data-action="drawer:rem-snooze" data-id="${r.id}" data-offset="3600">${fa ? 'اسنوز ۱س' : '+1h'}</button>` : ''}
          ${!isDone ? `<button type="button" class="btn btn-subtle btn-xs" data-action="drawer:rem-snooze" data-id="${r.id}" data-offset="86400">${fa ? 'اسنوز فردا' : '+24h'}</button>` : ''}
          <button type="button" class="btn btn-subtle btn-xs danger-text" data-action="drawer:rem-del" data-id="${r.id}">${fa ? 'حذف' : 'Delete'}</button>
        </div>
      </div>
    `;
  }).join('');
}

function renderDrawerTags(tags) {
  const container = document.getElementById('drawer-tags-container');
  if (!container) return;
  if (!tags || tags.length === 0) {
    container.innerHTML = `<span class="muted-meta">${isFa() ? 'بدون برچسب' : 'No tags'}</span>`;
    return;
  }
  // Safe attribute-based delegation: zero inline JS string interpolation!
  container.innerHTML = tags.map((tag) => `
    <span class="removable-item">
      <span>${escapeHtml(tag)}</span>
      <button type="button" class="removable-del" data-action="drawer:tag-del" data-tag="${escapeHtml(tag)}" aria-label="${isFa() ? 'حذف برچسب' : 'Remove tag'} ${escapeHtml(tag)}">×</button>
    </span>
  `).join('');
}

function renderMessageActionControls(chatId, m, techLabel, fa) {
  const canVault = state.myRole !== 'viewer' && chatId && m.status !== 'timed_vaulted';
  const canDel = (state.myRole === 'owner' || state.myRole === 'admin') && chatId;
  if (!techLabel && !canVault && !canDel) return '';
  const dbId = Number(m.dbId || 0);
  const msgId = Number(m.messageId || m.id || 0);
  const vaultBtn = canVault
    ? `<button type="button" class="btn btn-subtle btn-xs" data-action="drawer:vault-msg" data-chat-id="${Number(chatId)}" data-db-id="${dbId}" data-msg-id="${msgId}">📌 ${fa ? 'گاوصندوق' : 'Vault'}</button>`
    : '';
  const delBtn = canDel
    ? `<button type="button" class="btn btn-outline-danger btn-xs" data-action="drawer:del-msg" data-db-id="${dbId}" data-msg-id="${msgId}">${fa ? 'حذف' : 'Delete'}</button>`
    : '';
  return `<div class="dossier-msg-actions"><span class="muted-meta mono" dir="ltr">${escapeHtml(techLabel)}</span><div class="crm-row-actions">${vaultBtn}${delBtn}</div></div>`;
}

function renderDrawerTimeline(c) {
  const container = document.getElementById('drawer-messages-feed');
  if (!container) return;
  const fa = isFa();
  const events = [];
  for (const m of c.recentMessages || []) events.push({ ts: Number(m.createdAt) || 0, kind: 'msg', m });
  for (const h of c.identityHistory || []) events.push({ ts: Number(h.changedAt ?? h.date ?? 0) || 0, kind: 'identity', h });
  events.sort((a, b) => (b.ts || 0) - (a.ts || 0));

  if (events.length === 0) {
    container.innerHTML = `<div class="empty-inline">${fa ? 'رویدادی برای تایم‌لاین ثبت نشده است' : 'No timeline events yet'}</div>`;
    return;
  }
  const identityLabels = DRAWER_IDENTITY_LABELS[fa ? 'fa' : 'en'];
  const changeTypeLabels = fa ? { new: 'ثبت جدید', edit: 'ویرایش', delete: 'حذف شد' } : { new: 'New', edit: 'Edited', delete: 'Deleted' };

  container.innerHTML = events.map((ev) => {
    const dt = ev.ts > 0 ? new Date(ev.ts * 1000).toLocaleString(fa ? 'fa-IR' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
    if (ev.kind === 'identity') {
      const h = ev.h;
      const prev = h.oldValue ?? h.oldVal ?? '';
      const next = h.newValue ?? h.newVal ?? '';
      return `
        <div class="dossier-msg-row timeline-row-identity">
          <div class="dossier-msg-head">
            <span class="status-text status-warn">🪪 ${escapeHtml(identityLabels[h.field] || h.field)} · ${escapeHtml(changeTypeLabels[h.changeType] || h.changeType)}</span>
            <span class="mono" dir="ltr">${escapeHtml(dt)}</span>
          </div>
          ${prev ? `<div class="dossier-msg-diff">${escapeHtml(prev)}</div>` : ''}
          <div class="dossier-msg-text">${escapeHtml(next)}</div>
        </div>
      `;
    }
    const m = ev.m;
    const meta = DRAWER_STATUS_META[m.status || m.type] || DRAWER_STATUS_META.archived;
    const dirLbl = m.direction === 'out' ? (fa ? 'خروجی' : 'Sent') : (fa ? 'ورودی' : 'Received');
    const icon = m.status === 'deleted' ? '🗑' : (m.status === 'edited' ? '✏️' : (m.status === 'timed_vaulted' ? '⚡️' : (m.direction === 'out' ? '📤' : '💬')));
    const editsHtml = Array.isArray(m.edits) && m.edits.length > 0
      ? `<div class="dossier-edit-list">${m.edits.map((ed) => `<div class="dossier-msg-diff">${escapeHtml(ed.oldText)}</div>`).join('')}</div>`
      : (m.oldText ? `<div class="dossier-msg-diff">${escapeHtml(m.oldText)}</div>` : '');
    const reactHtml = Array.isArray(m.reactions) && m.reactions.length > 0
      ? `<div class="muted-meta" style="margin-top:4px;">${m.reactions.map((r) => escapeHtml(r.emoji || '👍')).join(' ')}</div>`
      : '';
    const techParts = [];
    if (m.messageId) techParts.push(`#${Number(m.messageId)}`);
    if (m.connectionId) techParts.push(`conn:${m.connectionId.slice(0, 10)}…`);
    if (m.fileId) techParts.push('fileId');
    return `
      <div class="dossier-msg-row">
        <div class="dossier-msg-head">
          <span class="status-text ${meta.cls}">${icon} ${fa ? meta.fa : meta.en} · ${dirLbl}</span>
          <span class="mono" dir="ltr">${escapeHtml(dt)}</span>
        </div>
        ${editsHtml}
        <div class="dossier-msg-text">${escapeHtml(m.text)}</div>
        ${reactHtml}
        ${renderMessageActionControls(c.chatId, m, techParts.join(' · '), fa)}
      </div>
    `;
  }).join('');
}

function renderDrawerMessages(messages) {
  const container = document.getElementById('drawer-messages-feed');
  if (!container) return;
  const fa = isFa();
  if (!messages || messages.length === 0) {
    container.innerHTML = `<div class="empty-inline">${fa ? 'پیام بایگانی‌شده‌ای ثبت نشده است' : 'No archived messages yet'}</div>`;
    return;
  }
  container.innerHTML = messages.map((m) => {
    const meta = DRAWER_STATUS_META[m.status || m.type] || DRAWER_STATUS_META.archived;
    const d = new Date((m.createdAt || 0) * 1000);
    const timeStr = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
    const dirLbl = m.direction === 'out' ? (fa ? 'خروجی' : 'Sent') : (fa ? 'ورودی' : 'Received');
    const editsHtml = Array.isArray(m.edits) && m.edits.length > 0
      ? `<div class="dossier-edit-list">${m.edits.map((ed) => `<div class="dossier-msg-diff">${escapeHtml(ed.oldText)}</div>`).join('')}</div>`
      : (m.oldText ? `<div class="dossier-msg-diff">${escapeHtml(m.oldText)}</div>` : '');
    const reactHtml = Array.isArray(m.reactions) && m.reactions.length > 0
      ? `<div class="muted-meta" style="margin-top:4px;">${m.reactions.map((r) => escapeHtml(r.emoji || '👍')).join(' ')}</div>`
      : '';
    const techParts = [];
    if (m.messageId) techParts.push(`#${Number(m.messageId)}`);
    if (m.connectionId) techParts.push(`conn:${m.connectionId.slice(0, 10)}…`);
    if (m.fileId) techParts.push('fileId');
    return `
      <div class="dossier-msg-row">
        <div class="dossier-msg-head">
          <span class="status-text ${meta.cls}">${fa ? meta.fa : meta.en} · ${dirLbl}</span>
          <span class="mono" dir="ltr">${timeStr}</span>
        </div>
        ${editsHtml}
        <div class="dossier-msg-text">${escapeHtml(m.text)}</div>
        ${reactHtml}
        ${renderMessageActionControls(state.activeDrawerChatId, m, techParts.join(' · '), fa)}
      </div>
    `;
  }).join('');
}

function renderDrawerFeed(c) {
  if (!c) return;
  if (state.drawerFeedMode === 'timeline') renderDrawerTimeline(c);
  else renderDrawerMessages(c.recentMessages || []);
}

function setDrawerFeedMode(mode, customerOverride = null) {
  state.drawerFeedMode = mode === 'timeline' ? 'timeline' : 'messages';
  document.getElementById('seg-drawer-messages')?.classList.toggle('active', state.drawerFeedMode === 'messages');
  document.getElementById('seg-drawer-timeline')?.classList.toggle('active', state.drawerFeedMode === 'timeline');
  const c = customerOverride || state.customersList.find((x) => x.chatId === state.activeDrawerChatId);
  renderDrawerFeed(c);
}

function renderDrawerIdentity(history) {
  const container = document.getElementById('drawer-identity-feed');
  if (!container) return;
  const fa = isFa();
  if (!history || history.length === 0) {
    container.innerHTML = `<div class="empty-inline">${fa ? 'تغییر هویتی برای این مخاطب ثبت نشده است' : 'No identity changes recorded'}</div>`;
    return;
  }
  const fieldLabels = DRAWER_IDENTITY_LABELS[fa ? 'fa' : 'en'];
  const canDel = (state.myRole === 'owner' || state.myRole === 'admin') && state.activeDrawerChatId;
  container.innerHTML = history.map((h) => {
    const d = new Date((h.changedAt ?? h.date ?? 0) * 1000);
    const dateStr = d.toLocaleDateString(fa ? 'fa-IR' : 'en-US', { month: 'short', day: 'numeric' });
    const prev = h.oldValue ?? h.oldVal ?? '';
    const next = h.newValue ?? h.newVal ?? '';
    return `
      <div class="identity-row">
        <div class="dossier-msg-head">
          <span>${escapeHtml(fieldLabels[h.field] || h.field)}</span>
          <div class="crm-row-actions">
            <span class="mono">${escapeHtml(dateStr)}</span>
            ${(canDel && h.id) ? `<button type="button" class="btn btn-outline-danger btn-xs" data-action="drawer:del-identity" data-id="${Number(h.id)}">×</button>` : ''}
          </div>
        </div>
        <div class="dossier-msg-diff">${escapeHtml(prev)}</div>
        <div class="dossier-msg-text">${escapeHtml(next)}</div>
      </div>
    `;
  }).join('');
}

async function renderDrawerTechDetails(c) {
  const sec = document.getElementById('drawer-tech-section');
  const grid = document.getElementById('drawer-tech-grid');
  const assignRow = document.getElementById('drawer-conn-assign-row');
  const connSel = document.getElementById('drawer-conn-select');
  if (!sec || !grid || !c) return;

  const fa = isFa();
  const showAdminDetails = state.myRole === 'owner' || state.myRole === 'admin';
  sec.style.display = showAdminDetails ? 'block' : 'none';
  if (!showAdminDetails) return;

  grid.innerHTML = [
    [fa ? 'مسیر اتصال بیزینس' : 'Connection ID', c.connectionId ? String(c.connectionId) : (fa ? 'پیش‌فرض خودکار' : 'Auto fallback')],
    [fa ? 'اولین مشاهده' : 'First Seen', formatTsShort(c.firstSeenAt)],
    [fa ? 'آخرین فعالیت' : 'Last Seen', formatTsShort(c.lastSeenAt)],
    [fa ? 'کل ری‌اکشن‌ها' : 'Reactions', Number(c.totalReactions || 0)],
    [fa ? 'آخرین پاسخ منشی' : 'Last Auto-Reply', formatTsShort(c.lastAutoReplyAt)],
    [fa ? 'حذف در پنجره آنتی‌وایپ' : 'Recent Delete Hits', Number(c.recentDeleteTimestampsCount || 0)],
  ].map(([k, v]) => `
    <div class="drawer-tech-item">
      <span class="muted-meta">${escapeHtml(k)}</span>
      <span class="mono" dir="ltr">${escapeHtml(String(v))}</span>
    </div>
  `).join('');

  if (assignRow && connSel && state.myRole === 'owner') {
    assignRow.style.display = 'flex';
    if (state.ownerConnections.length === 0) {
      try {
        const res = await callEndpoint('ownerOps', { action: 'connectionsList' });
        state.ownerConnections = res.items || [];
      } catch {}
    }
    const opts = [
      `<option value="">${fa ? 'پیش‌فرض خودکار (اصلی/آخرین فعال)' : 'Auto (Primary/Latest Active)'}</option>`,
      ...state.ownerConnections.map((cn) => {
        const label = `${cn.connectionId} (${cn.isEnabled ? (fa ? 'فعال' : 'Active') : (fa ? 'خاموش' : 'Off')}${cn.isPrimary ? ' ⭐' : ''})`;
        return `<option value="${escapeHtml(cn.connectionId)}">${escapeHtml(label)}</option>`;
      }),
    ];
    connSel.innerHTML = opts.join('');
    connSel.value = c.connectionId || '';
  } else if (assignRow) {
    assignRow.style.display = 'none';
  }
}

export async function openCustomerDrawer(chatId) {
  state.activeDrawerChatId = chatId;
  const c = state.customersList.find((x) => x.chatId === chatId);
  if (!c) return;

  const setText = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
  setText('drawer-name', c.fullName || c.name);
  setText('drawer-id', `ID: ${c.chatId}`);
  setText('drawer-username-wrap', c.username ? ` · @${c.username}` : '');
  setText('drawer-stat-msgs', Number(c.totalMessages || 0).toLocaleString('en-US'));
  setText('drawer-stat-edits', Number(c.totalEdits || 0).toLocaleString('en-US'));
  setText('drawer-stat-del', Number(c.totalDeleted || 0).toLocaleString('en-US'));
  setText('drawer-stat-timed', Number(c.totalTimedMedia || 0).toLocaleString('en-US'));

  const bioBox = document.getElementById('drawer-bio-box');
  if (bioBox) {
    if (c.bio) { setText('drawer-bio-text', c.bio); bioBox.style.display = 'flex'; }
    else bioBox.style.display = 'none';
  }

  const pipelineEl = document.getElementById('drawer-pipeline-select');
  if (pipelineEl) pipelineEl.value = c.pipelineStage || 'active';

  syncDrawerToggles(c);
  highlightSegment('drawer-seg-retention', c.retentionDays === null ? 'null' : String(c.retentionDays));
  renderDrawerTags(c.tags || []);
  const notesEl = document.getElementById('drawer-notes-input');
  if (notesEl) notesEl.value = c.notes || '';

  const macroSelect = document.getElementById('drawer-macro-select');
  if (macroSelect) {
    const enabledMacros = state.macrosList.filter((m) => m.isEnabled);
    macroSelect.innerHTML = enabledMacros.length
      ? enabledMacros.map((m) => `<option value="${m.id}">${escapeHtml(m.trigger)} — ${escapeHtml(m.title)}</option>`).join('')
      : `<option value="">${isFa() ? 'ماکروی فعالی موجود نیست' : 'No active macros'}</option>`;
  }

  const chatLink = document.getElementById('drawer-open-chat-link');
  if (chatLink) {
    if (c.username) {
      chatLink.href = `https://t.me/${c.username}`;
      chatLink.innerText = isFa() ? 'چت در تلگرام' : 'Open Telegram';
      chatLink.removeAttribute('data-action');
    } else {
      chatLink.href = '#';
      chatLink.innerText = isFa() ? 'کپی شناسه عددی' : 'Copy ID';
      chatLink.setAttribute('data-action', 'drawer:copy-id');
    }
  }

  const drawer = document.getElementById('customer-detail-drawer');
  if (drawer) {
    drawer.setAttribute('aria-hidden', 'false');
    drawer.classList.add('show');
  }

  if (c.analytics === undefined || c.recentMessages === undefined) {
    ['drawer-messages-feed', 'drawer-identity-feed', 'drawer-reminders-list', 'drawer-analytics-body'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.innerHTML = skeletonHtml(3);
    });
    try {
      const res = await callEndpoint('getCustomers', { action: 'getDetail', chatId });
      if (res.customer) Object.assign(c, res.customer);
    } catch (err) {
      triggerToast(`ERR: ${err.message}`, true);
    }
  }

  renderDrawerAnalytics(c.analytics);
  renderDrawerReminders(c.reminders || []);
  renderDrawerTechDetails(c);
  setDrawerFeedMode(state.drawerFeedMode, c);
  renderDrawerIdentity(c.identityHistory || []);
}

export function closeCustomerDrawer() {
  const drawer = document.getElementById('customer-detail-drawer');
  if (!drawer) return;
  drawer.classList.remove('show');
  drawer.setAttribute('aria-hidden', 'true');
  state.activeDrawerChatId = null;
}

async function updateDrawerCustomer(payload) {
  if (!state.activeDrawerChatId) return;
  const c = state.customersList.find((x) => x.chatId === state.activeDrawerChatId);
  const toggleKey = Object.keys(DRAWER_TOGGLE_MAP).find((k) => payload[k] !== undefined);
  let optimisticOld = null;
  if (c && toggleKey) {
    const { prop } = DRAWER_TOGGLE_MAP[toggleKey];
    optimisticOld = prop === 'antiWipeShield' ? (c[prop] !== false) : Boolean(c[prop]);
    c[prop] = !optimisticOld;
    syncDrawerToggles(c);
  }
  try {
    const res = await callEndpoint('updateCustomer', { chatId: state.activeDrawerChatId, ...payload });
    if (c && res.customer) {
      Object.assign(c, res.customer);
      const pipelineEl = document.getElementById('drawer-pipeline-select');
      if (pipelineEl) pipelineEl.value = c.pipelineStage || 'active';
      highlightSegment('drawer-seg-retention', c.retentionDays === null ? 'null' : String(c.retentionDays));
      syncDrawerToggles(c);
      renderDrawerTags(c.tags || []);
      renderDrawerFeed(c);
    }
    triggerToast(t('toastSaved'));
    nav.loadCustomerLedger();
  } catch (err) {
    if (c && optimisticOld !== null && toggleKey) {
      c[DRAWER_TOGGLE_MAP[toggleKey].prop] = optimisticOld;
      syncDrawerToggles(c);
    }
    triggerToast(`ERR: ${err.message}`, true);
  }
}

async function addReminderFromDrawer() {
  if (!state.activeDrawerChatId) return;
  const input = document.getElementById('drawer-reminder-input');
  const text = input?.value.trim() || '';
  if (!text) {
    triggerToast(isFa() ? 'متن یادآور را وارد کنید' : 'Enter a reminder note', true);
    return;
  }
  const payload = { action: 'addReminder', chatId: state.activeDrawerChatId, text };
  if (state.selectedReminderPreset === 'tomorrow') payload.preset = 'tomorrow';
  else payload.offsetSec = Number(state.selectedReminderPreset) || 3600;
  try {
    const res = await callEndpoint('updateCustomer', payload);
    if (input) input.value = '';
    const c = state.customersList.find((x) => x.chatId === state.activeDrawerChatId);
    if (c && res.reminders) { c.reminders = res.reminders; renderDrawerReminders(c.reminders); }
    triggerToast(localizeServerMsg(res.message, t('toastSaved')));
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

async function addTagFromDrawerInput() {
  const input = document.getElementById('drawer-tag-input');
  const tag = input?.value.trim();
  if (!tag) return;
  input.value = '';
  await updateDrawerCustomer({ toggleTag: tag });
}

async function sendDirectReplyFromDrawer() {
  if (!state.activeDrawerChatId) return;
  const input = document.getElementById('drawer-reply-input');
  const ttlEl = document.getElementById('drawer-reply-ttl');
  const text = input?.value.trim() || '';
  const selfDestructSec = Number(ttlEl?.value || 0) || 0;
  if (!text) {
    triggerToast(isFa() ? 'متن پیام را وارد کنید' : 'Enter a message to send', true);
    return;
  }
  try {
    const res = await callEndpoint('updateCustomer', {
      action: 'sendDirectReply',
      chatId: state.activeDrawerChatId,
      text,
      selfDestructSec: selfDestructSec > 0 ? selfDestructSec : undefined,
    });
    if (input) input.value = '';
    if (ttlEl) ttlEl.value = '0';
    if (res.customer) {
      const existing = state.customersList.find((x) => x.chatId === state.activeDrawerChatId);
      if (existing) Object.assign(existing, res.customer);
      const statEl = document.getElementById('drawer-stat-msgs');
      if (statEl) statEl.innerText = Number(res.customer.totalMessages || 0).toLocaleString('en-US');
      renderDrawerFeed(existing || res.customer);
    }
    triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    nav.loadCustomerLedger();
    nav.loadOperationsDashboard();
  } catch (err) {
    triggerToast(`ERR: ${err.message}`, true);
  }
}

registerNav({ openCustomerDrawer });

registerActions({
  'drawer:open': (el) => openCustomerDrawer(Number(el.dataset.chatId)),
  'drawer:close': () => closeCustomerDrawer(),
  'drawer:copy-id': (_el, e) => {
    e?.preventDefault();
    if (!state.activeDrawerChatId) return;
    navigator.clipboard?.writeText(String(state.activeDrawerChatId)).catch(() => {});
    triggerToast(t('toastCopied'));
  },
  'drawer:rem-preset': (el) => {
    state.selectedReminderPreset = el.dataset.val || '3600';
    highlightSegment('seg-rem-preset', state.selectedReminderPreset);
  },
  'drawer:rem-add': () => addReminderFromDrawer(),
  'drawer:rem-done': async (el) => {
    if (!state.activeDrawerChatId) return;
    try {
      const res = await callEndpoint('updateCustomer', { action: 'completeReminder', chatId: state.activeDrawerChatId, reminderId: Number(el.dataset.id) });
      const c = state.customersList.find((x) => x.chatId === state.activeDrawerChatId);
      if (c && res.reminders) { c.reminders = res.reminders; renderDrawerReminders(c.reminders); }
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'drawer:rem-snooze': async (el) => {
    if (!state.activeDrawerChatId) return;
    try {
      const res = await callEndpoint('updateCustomer', {
        action: 'snoozeReminder', chatId: state.activeDrawerChatId,
        reminderId: Number(el.dataset.id), offsetSec: Number(el.dataset.offset || 3600),
      });
      const c = state.customersList.find((x) => x.chatId === state.activeDrawerChatId);
      if (c && res.reminders) { c.reminders = res.reminders; renderDrawerReminders(c.reminders); }
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'drawer:rem-del': async (el) => {
    if (!state.activeDrawerChatId) return;
    try {
      const res = await callEndpoint('updateCustomer', { action: 'deleteReminder', chatId: state.activeDrawerChatId, reminderId: Number(el.dataset.id) });
      const c = state.customersList.find((x) => x.chatId === state.activeDrawerChatId);
      if (c && res.reminders) { c.reminders = res.reminders; renderDrawerReminders(c.reminders); }
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'drawer:pipeline': (el) => updateDrawerCustomer({ pipelineStage: el.value }),
  'drawer:toggle': (el) => {
    const field = el.dataset.field;
    if (field) updateDrawerCustomer({ [field]: true });
  },
  'drawer:retention': (el) => {
    const raw = el.dataset.val;
    updateDrawerCustomer({ retentionDays: raw === 'null' ? null : Number(raw) });
  },
  'drawer:tag-add': () => addTagFromDrawerInput(),
  'drawer:tag-del': (el) => updateDrawerCustomer({ toggleTag: el.dataset.tag || '' }),
  'drawer:send-reply': () => sendDirectReplyFromDrawer(),
  'drawer:send-macro': async () => {
    if (!state.activeDrawerChatId) return;
    const macroId = document.getElementById('drawer-macro-select')?.value;
    if (!macroId) return;
    try {
      const res = await callEndpoint('updateCustomer', { chatId: state.activeDrawerChatId, sendMacroId: Number(macroId) });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      nav.loadCustomerLedger();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'drawer:save-conn': async () => {
    if (!state.activeDrawerChatId) return;
    const connId = document.getElementById('drawer-conn-select')?.value || '';
    try {
      const res = await callEndpoint('updateCustomer', { action: 'setConnectionId', chatId: state.activeDrawerChatId, connectionId: connId || null });
      const c = state.customersList.find((x) => x.chatId === state.activeDrawerChatId);
      if (c) { c.connectionId = res.connectionId || null; renderDrawerTechDetails(c); }
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'drawer:feed-mode': (el) => setDrawerFeedMode(el.dataset.mode),
  'drawer:save-notes': () => updateDrawerCustomer({ notes: document.getElementById('drawer-notes-input')?.value || '' }),
  'drawer:open-vault': async () => {
    if (!state.activeDrawerChatId) return;
    const targetChatId = state.activeDrawerChatId;
    closeCustomerDrawer();
    state.archiveSubMode = 'vault';
    await nav.switchView('tab-archive');
    const custSel = document.getElementById('vault-customer-select');
    if (custSel) {
      if (!Array.from(custSel.options).some((o) => o.value === String(targetChatId))) {
        const opt = document.createElement('option');
        opt.value = String(targetChatId);
        opt.textContent = `#${targetChatId}`;
        custSel.appendChild(opt);
      }
      custSel.value = String(targetChatId);
    }
    nav.loadTimedVault();
  },
  'drawer:vault-msg': async (el) => {
    const chatId = Number(el.dataset.chatId);
    const dbId = Number(el.dataset.dbId);
    const messageId = Number(el.dataset.msgId);
    try {
      const res = await callEndpoint('updateCustomer', {
        action: 'vaultMessage', chatId, dbId: dbId || undefined, messageId: messageId || undefined,
      });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
      const cached = state.customersList.find((x) => x.chatId === chatId);
      if (cached) delete cached.recentMessages;
      if (state.activeDrawerChatId === chatId) await openCustomerDrawer(chatId);
      if (state.currentActiveView === 'tab-archive') nav.loadArchiveSearch();
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'drawer:del-msg': (el) => {
    if (!state.activeDrawerChatId) return;
    const chatId = state.activeDrawerChatId;
    const dbId = Number(el.dataset.dbId);
    const messageId = Number(el.dataset.msgId);
    openConfirmModal(
      isFa() ? 'حذف پیام از آرشیو' : 'Delete Archived Message',
      isFa() ? `آیا از حذف پیام #${messageId || dbId} از دیتابیس آرشیو اطمینان دارید؟` : `Delete message #${messageId || dbId} permanently from archive DB?`,
      isFa() ? 'حذف پیام' : 'Delete',
      async () => {
        try {
          const res = await callEndpoint('updateCustomer', { action: 'deleteMessage', chatId, dbId, messageId });
          const fresh = await callEndpoint('getCustomers', { action: 'getDetail', chatId });
          const c = state.customersList.find((x) => x.chatId === chatId);
          if (c && fresh.customer) Object.assign(c, fresh.customer);
          if (state.activeDrawerChatId === chatId) openCustomerDrawer(chatId);
          triggerToast(localizeServerMsg(res.message, t('toastSaved')));
          nav.loadCustomerLedger();
        } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
      }
    );
  },
  'drawer:del-identity': (el) => {
    const entryId = Number(el.dataset.id);
    if (!state.activeDrawerChatId || !entryId) return;
    const chatId = state.activeDrawerChatId;
    openConfirmModal(
      isFa() ? 'حذف سابقه هویتی' : 'Delete Identity Entry',
      isFa() ? 'این ردیف از تاریخچه تغییرات هویتی حذف شود؟' : 'Remove this identity history record?',
      isFa() ? 'حذف' : 'Delete',
      async () => {
        try {
          const res = await callEndpoint('updateCustomer', { action: 'deleteIdentityEntry', chatId, entryId });
          const c = state.customersList.find((x) => x.chatId === chatId);
          if (c && Array.isArray(c.identityHistory)) {
            c.identityHistory = c.identityHistory.filter((h) => Number(h.id) !== entryId);
            renderDrawerIdentity(c.identityHistory);
            if (state.drawerFeedMode === 'timeline') renderDrawerTimeline(c);
          }
          triggerToast(localizeServerMsg(res.message, t('toastSaved')));
        } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
      }
    );
  },
  'drawer:export-html': async () => {
    if (!state.activeDrawerChatId) return;
    try {
      const res = await callEndpoint('updateCustomer', { action: 'exportChatHtml', chatId: state.activeDrawerChatId, lang: state.currentLanguage });
      const blob = new Blob([res.html || ''], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename || `chat-${state.activeDrawerChatId}.html`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      triggerToast(isFa() ? `فایل HTML چت آماده و دانلود شد (${res.messageCount || 0} پیام)` : `Chat HTML exported (${res.messageCount || 0} messages)`);
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'drawer:pv-backup': async () => {
    if (!state.activeDrawerChatId) return;
    try {
      triggerToast(isFa() ? 'در حال ارسال پکیج بک‌آپ چت به گروه...' : 'Sending PV backup package...');
      const res = await callEndpoint('updateCustomer', { action: 'runPvBackup', chatId: state.activeDrawerChatId, days: 0 });
      triggerToast(localizeServerMsg(res.message, t('toastSaved')));
    } catch (err) { triggerToast(`ERR: ${err.message}`, true); }
  },
  'drawer:purge': () => {
    if (!state.activeDrawerChatId) return;
    const targetId = state.activeDrawerChatId;
    openConfirmModal(
      isFa() ? 'پاکسازی تاریخچه مخاطب' : 'Purge Customer History',
      isFa() ? 'تمامی شمارنده‌های پیام و سوابق آرشیو این مخاطب پاکسازی خواهند شد. آیا اطمینان دارید؟' : 'All archived message counts and history for this customer will be cleared. Continue?',
      isFa() ? 'تایید پاکسازی' : 'Confirm Purge',
      async () => {
        const res = await callEndpoint('updateCustomer', { chatId: targetId, action: 'purgeCustomer' });
        triggerToast(localizeServerMsg(res.message, t('toastSaved')));
        closeCustomerDrawer();
        nav.loadCustomerLedger();
      }
    );
  },
});
