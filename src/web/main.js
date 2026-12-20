// src/web/main.js: Lightweight boot entry point with dynamic code-split view routing & centralized event delegation.
import { callEndpoint, invalidateClientReadCache } from './core/api.js';
import {
  closeConfirmModal,
  closeMobileSidebar,
  escapeHtml,
  executePendingConfirm,
  highlightSegment,
  toggleMobileSidebar,
  triggerToast,
} from './core/dom.js';
import { initEventDelegation, registerActions, registerLazyActionPrefix } from './core/events.js';
import { applyDeclarativeI18n, applyLanguage, ensureLocaleLoaded, getViewTitle, t } from './core/i18n.js';
import { nav, registerNav } from './core/nav.js';
import { isFa, state, tg } from './core/state.js';
import { updateOpsCharts } from './ui/charts.js';
import { loadOperationsDashboard } from './views/ops.js';
import { loadSystemControls, renderSystemControls } from './views/controls.js';

// Lazy-loaded view module cache (code-split into separate hashed chunks by esbuild!)
const viewCache = {};
async function loadView(key, loader) {
  if (!viewCache[key]) viewCache[key] = await loader();
  return viewCache[key];
}

const getInboxMod = () => loadView('inbox', () => import('./views/inbox.js'));
const getArchiveMod = () => loadView('archive', () => import('./views/archive.js'));
const getSecretaryMod = () => loadView('secretary', () => import('./views/secretary.js'));
const getLedgerMod = () => loadView('ledger', () => import('./views/ledger.js'));
const getDrawerMod = () => loadView('drawer', () => import('./views/drawer.js'));
const getMacrosMod = () => loadView('macros', () => import('./views/macros.js'));
const getSystemMod = () => loadView('system', () => import('./views/system.js'));
const getOwnerMod = () => loadView('owner', () => import('./views/owner.js'));

// Auto-import owning chunk if any action button is clicked before its tab was explicitly loaded
registerLazyActionPrefix('inbox:', getInboxMod);
registerLazyActionPrefix('archive:', getArchiveMod);
registerLazyActionPrefix('sec:', getSecretaryMod);
registerLazyActionPrefix('ledger:', getLedgerMod);
registerLazyActionPrefix('drawer:', getDrawerMod);
registerLazyActionPrefix('macro:', getMacrosMod);
registerLazyActionPrefix('sys:', getSystemMod);
registerLazyActionPrefix('owner:', getOwnerMod);

// Theme
function syncThemeButtonUI() {
  const isLight = state.currentTheme === 'light';
  const lbl = document.getElementById('theme-toggle-lbl');
  const sun = document.getElementById('theme-icon-sun');
  const moon = document.getElementById('theme-icon-moon');
  const btn = document.getElementById('btn-theme-toggle');
  if (lbl) lbl.innerText = isLight ? t('themeDark') : t('themeLight');
  if (sun) sun.style.display = isLight ? 'none' : 'inline-block';
  if (moon) moon.style.display = isLight ? 'inline-block' : 'none';
  if (btn) {
    btn.setAttribute('aria-label', isLight ? t('themeDark') : t('themeLight'));
    btn.setAttribute('aria-pressed', String(isLight));
  }
}

function applyTheme(theme) {
  state.currentTheme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', state.currentTheme);
  try { localStorage.setItem('tg_biz_ops_theme', state.currentTheme); } catch {}
  if (tg?.setHeaderColor) {
    try { tg.setHeaderColor(state.currentTheme === 'light' ? '#f8fafc' : '#0b0f17'); } catch {}
  }
  syncThemeButtonUI();
  updateOpsCharts({ theme: state.currentTheme, lang: state.currentLanguage });
}

function renderOwnerIdentity() {
  const ownerEl = document.getElementById('owner-name');
  if (!ownerEl) return;
  const uid = state.currentUserId || '';
  if (state.myRole === 'owner') {
    ownerEl.innerHTML = isFa()
      ? `مالک · <span class="mono" dir="ltr">${uid}</span>`
      : `Owner · <span class="mono" dir="ltr">${uid}</span>`;
  } else {
    const roleLabels = {
      viewer: isFa() ? 'فقط‌مشاهده' : 'Viewer',
      operator: isFa() ? 'عملیاتی' : 'Operator',
      admin: isFa() ? 'مدیر' : 'Admin',
    };
    ownerEl.innerHTML = `${escapeHtml(state.currentUserFirstName || 'Assistant')} · ${isFa() ? 'دستیار' : 'Assistant'} (${roleLabels[state.myRole] || state.myRole}) · <span class="mono" dir="ltr">${uid}</span>`;
  }
}

function syncTelegramViewport() {
  const h = Number(tg?.viewportStableHeight || tg?.viewportHeight || window.innerHeight || 0);
  if (h > 200) {
    document.documentElement.style.setProperty('--tg-viewport-stable-height', `${Math.round(h)}px`);
  }
}

// Security Guard (Strict Zero-Bypass Telegram Mini App Exclusivity)
async function verifyTerminalSecurity() {
  await ensureLocaleLoaded(state.currentLanguage);
  document.documentElement.lang = state.currentLanguage;
  document.documentElement.dir = state.currentLanguage === 'fa' ? 'rtl' : 'ltr';

  const rawInitData = typeof tg?.initData === 'string' ? tg.initData.trim() : '';
  const user = tg?.initDataUnsafe?.user || null;
  const userId = user ? Number(user.id) : 0;
  const inTelegramWebView = Boolean(tg && rawInitData.length > 0 && Number.isSafeInteger(userId) && userId > 0);

  const showLock = (note, hasTgClose = false) => {
    const lockEl = document.getElementById('lock-screen');
    const appRoot = document.getElementById('app-root');
    const closeBtn = document.getElementById('btn-lockout-close');
    if (appRoot) appRoot.style.display = 'none';
    if (lockEl) {
      applyDeclarativeI18n(lockEl);
      lockEl.style.display = 'flex';
    }
    if (closeBtn) closeBtn.style.display = hasTgClose ? 'inline-flex' : 'none';
    const info = document.getElementById('unauth-user-info');
    if (info) {
      info.innerText = note || '';
    }
  };

  if (!inTelegramWebView) {
    showLock(
      isFa()
        ? 'TELEGRAM_MINI_APP_ONLY — باز شدن خارج از تلگرام مسدود است'
        : 'TELEGRAM_MINI_APP_ONLY — External browser access is disabled',
      false
    );
    return false;
  }

  try {
    tg.ready();
    tg.expand();
    syncTelegramViewport();
    tg.onEvent?.('viewportChanged', syncTelegramViewport);
    window.addEventListener('resize', syncTelegramViewport, { passive: true });
  } catch {}

  let whoamiRes = null;
  try {
    whoamiRes = await callEndpoint('systemOps', { action: 'whoami' }, { bypassCache: true });
    state.myRole = whoamiRes.isOwner ? 'owner' : (whoamiRes.role || 'viewer');
  } catch (err) {
    const name = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || 'UNKNOWN';
    showLock(`ACCESS_DENIED · ID:${userId} (${name}) — ${err.message || 'FORBIDDEN'}`, true);
    return false;
  }

  const lockEl = document.getElementById('lock-screen');
  const appRoot = document.getElementById('app-root');
  if (lockEl) lockEl.style.display = 'none';
  if (appRoot) appRoot.style.display = '';

  state.currentUserId = Number(whoamiRes?.userId) || userId;
  state.currentUserFirstName = user.first_name || 'Assistant';
  renderOwnerIdentity();

  const setShow = (id, cond, disp = 'inline-flex') => {
    const el = document.getElementById(id);
    if (el) el.style.display = cond ? disp : 'none';
  };
  setShow('nav-btn-owner', state.myRole === 'owner', 'flex');
  setShow('btn-view-all-logs', state.myRole === 'owner');
  setShow('btn-ops-open-queues', state.myRole === 'owner');
  setShow('btn-dr-pv-backup', state.myRole === 'owner' || state.myRole === 'admin');
  document.getElementById('kpi-conn-card')?.classList.toggle('kpi-clickable', state.myRole === 'owner');
  return true;
}

// View Router (dynamically imports lazy view chunks on demand)
async function switchView(targetTabId) {
  if (targetTabId === 'tab-owner' && state.myRole !== 'owner') {
    targetTabId = 'tab-ops';
  }
  state.currentActiveView = targetTabId;
  closeMobileSidebar();

  document.querySelectorAll('.nav-item').forEach((btn) => {
    const isActive = btn.getAttribute('data-view') === targetTabId;
    btn.classList.toggle('active', isActive);
    if (isActive) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  document.querySelectorAll('.tab-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === targetTabId);
  });

  const heading = document.getElementById('header-main-title');
  if (heading) heading.innerText = getViewTitle(targetTabId);

  if (targetTabId === 'tab-ops') {
    loadOperationsDashboard();
    loadSystemControls();
  } else if (targetTabId === 'tab-inbox') {
    const mod = await getInboxMod();
    mod.loadInboxTab();
  } else if (targetTabId === 'tab-archive') {
    const mod = await getArchiveMod();
    mod.loadArchiveTab();
  } else if (targetTabId === 'tab-controls') {
    loadSystemControls();
  } else if (targetTabId === 'tab-secretary') {
    const mod = await getSecretaryMod();
    mod.loadSecretaryTab();
  } else if (targetTabId === 'tab-ledger') {
    const [ledgerMod] = await Promise.all([getLedgerMod(), getDrawerMod()]);
    ledgerMod.loadLedgerTab();
  } else if (targetTabId === 'tab-macros') {
    const mod = await getMacrosMod();
    mod.loadMacroDeck();
  } else if (targetTabId === 'tab-system') {
    const mod = await getSystemMod();
    mod.loadSystemTab();
  } else if (targetTabId === 'tab-owner') {
    const mod = await getOwnerMod();
    mod.loadOwnerSection(state.activeOwnerSection);
  }
}

async function openOwnerSection(section) {
  if (state.myRole !== 'owner') return;
  state.activeOwnerSection = section || 'connections';
  await switchView('tab-owner');
}

async function openCustomerFromArchive(chatId) {
  const [ledgerMod, drawerMod] = await Promise.all([getLedgerMod(), getDrawerMod()]);
  await switchView('tab-ledger');
  await ledgerMod.loadCustomerLedger();
  if (!state.customersList.some((x) => x.chatId === chatId)) {
    try {
      const ensured = await callEndpoint('updateCustomer', { action: 'ensureCustomer', chatId });
      if (ensured.customer) state.customersList.unshift(ensured.customer);
    } catch {}
  }
  drawerMod.openCustomerDrawer(chatId);
}

registerNav({
  switchView,
  openOwnerSection,
  openCustomerFromArchive,
  openCustomerDrawer: async (chatId) => {
    const mod = await getDrawerMod();
    return mod.openCustomerDrawer(chatId);
  },
  loadMacroDeck: async (silent) => {
    const mod = await getMacrosMod();
    return mod.loadMacroDeck(silent);
  },
  openVaultPreviewById: async (itemId) => {
    const mod = await getArchiveMod();
    return mod.openVaultPreviewById(itemId);
  },
  openBroadcastWithSelected: async (ids) => {
    const mod = await getMacrosMod();
    return mod.openBroadcastWithSelected(ids);
  },
});

// Command Palette (Ctrl+K)
const PALETTE_ACTIONS = [
  { icon: '📊', label: { fa: 'داشبورد عملیات و تحلیل ۲۴ ساعته', en: 'Operations & Analytics' }, run: () => switchView('tab-ops') },
  { icon: '💬', label: { fa: 'صندوق چت زنده (Inbox)', en: 'Live Chat Inbox' }, run: () => switchView('tab-inbox') },
  { icon: '🗂', label: { fa: 'آرشیو سراسری و گاوصندوق', en: 'Global Archive & Vault' }, run: () => switchView('tab-archive') },
  { icon: '👥', label: { fa: 'مخاطبان، فیلتر هوشمند و CRM', en: 'Customers CRM' }, run: () => switchView('tab-ledger') },
  { icon: '📢', label: { fa: 'ارسال پیام گروهی هدفمند (Broadcast)', en: 'Targeted Broadcast Studio' }, run: async () => { state.macrosSubMode = 'broadcast'; await switchView('tab-macros'); } },
  { icon: '🎨', label: { fa: 'قالب پیام‌های ربات و ارسال بی‌صدا', en: 'Bot Log Formatter & Controls' }, run: () => switchView('tab-controls') },
  { icon: '🕰', label: { fa: 'منشی خودکار و رادار کلمات', en: 'Auto Secretary & Radar' }, run: () => switchView('tab-secretary') },
  { icon: '⚡️', label: { fa: 'استودیوی ماکروها', en: 'Macro Studio' }, run: async () => { state.macrosSubMode = 'deck'; await switchView('tab-macros'); } },
  { icon: '🤖', label: { fa: 'تغییر سریع وضعیت منشی خودکار', en: 'Quick Toggle Secretary' }, run: async () => {
    const cur = Boolean(state.dashboardData?.system?.secretaryEnabled);
    await callEndpoint('systemOps', { action: 'updateSettings', settings: { secretaryEnabled: !cur } });
    triggerToast(isFa() ? (!cur ? 'منشی خودکار روشن شد' : 'منشی خودکار خاموش شد') : 'Secretary toggled');
    loadOperationsDashboard();
  } },
  { icon: '🌙', label: { fa: 'فعال‌سازی سکوت ۱ ساعته (DND)', en: 'Enable 1h DND Mode' }, run: async () => {
    await callEndpoint('secretaryOps', { action: 'setDnd', minutes: 60 });
    triggerToast(isFa() ? 'حالت سکوت برای ۱ ساعت فعال شد 🌙' : 'DND enabled for 1h');
    loadOperationsDashboard();
  } },
  { icon: '🛠', label: { fa: 'نگهداری، گروه آرشیو و پشتیبان', en: 'Maintenance & Backup' }, run: () => switchView('tab-system') },
  { icon: '💾', label: { fa: 'بک‌آپ کامل دیتابیس', en: 'Full DB Backup' }, run: async () => { await switchView('tab-system'); (await getSystemMod()).runFullDbBackup(); } },
  { icon: '🔌', ownerOnly: true, label: { fa: 'مدیریت اتصالات بیزینس', en: 'Business Connections Manager' }, run: () => openOwnerSection('connections') },
  { icon: '🛡️', ownerOnly: true, label: { fa: 'کنترل جامع مالک و بازرس دیتابیس', en: 'Owner Deep Inspector' }, run: () => switchView('tab-owner') },
];

let paletteDebounceTimer = null;
let paletteResults = [];
let paletteActiveIndex = 0;

function closeCommandPalette() {
  const modal = document.getElementById('command-palette-modal');
  if (modal) modal.style.display = 'none';
}

function executePaletteItem(item) {
  closeCommandPalette();
  if (item) item.run();
}

function renderPaletteResults(query) {
  const container = document.getElementById('palette-results');
  if (!container) return;
  const fa = isFa();
  const q = (query || '').trim().toLowerCase();

  const actions = PALETTE_ACTIONS
    .filter((a) => (!a.ownerOnly || state.myRole === 'owner') && (!q || a.label[fa ? 'fa' : 'en'].toLowerCase().includes(q)))
    .map((a) => ({ kind: 'action', label: `${a.icon} ${a.label[fa ? 'fa' : 'en']}`, sub: fa ? 'عملیات' : 'Action', run: a.run }));

  const customers = (state.customersList || [])
    .filter((c) => !q || String(c.chatId).includes(q) || (c.fullName || c.name || '').toLowerCase().includes(q) || (c.username || '').toLowerCase().includes(q))
    .slice(0, 6)
    .map((c) => ({
      kind: 'customer',
      label: escapeHtml(c.fullName || c.name || ''),
      sub: `${c.chatId}${c.username ? ` · @${c.username}` : ''}`,
      run: () => nav.openCustomerDrawer(c.chatId),
    }));

  const macros = (state.macrosList || [])
    .filter((m) => q && ((m.trigger || '').toLowerCase().includes(q) || (m.title || '').toLowerCase().includes(q) || (m.content || '').toLowerCase().includes(q)))
    .slice(0, 4)
    .map((m) => ({
      kind: 'macro',
      label: `⚡️ ${escapeHtml(m.trigger)} — ${escapeHtml(m.title)}`,
      sub: fa ? 'کپی ماکرو' : 'Copy Macro',
      run: () => {
        navigator.clipboard?.writeText(m.content || '').then(() => triggerToast(t('toastCopied'))).catch(() => {});
      },
    }));

  paletteResults = [...actions, ...macros, ...customers];
  paletteActiveIndex = 0;

  if (paletteResults.length === 0) {
    container.innerHTML = `<div class="empty-inline">${fa ? 'موردی یافت نشد' : 'No matches'}</div>`;
    return;
  }

  container.innerHTML = paletteResults.map((r, i) => `
    <button type="button" class="palette-item ${i === paletteActiveIndex ? 'active' : ''}" data-action="shell:palette-pick" data-index="${i}">
      <span class="palette-item-label">${r.label}</span>
      <span class="palette-item-sub mono" dir="ltr">${escapeHtml(r.sub)}</span>
    </button>
  `).join('');
}

function openCommandPalette() {
  const modal = document.getElementById('command-palette-modal');
  if (!modal) return;
  modal.style.display = 'flex';
  const input = document.getElementById('palette-input');
  if (input) { input.value = ''; setTimeout(() => input.focus(), 30); }
  renderPaletteResults('');
}

async function paletteServerSearch(query) {
  if (!query || query.length < 2) return;
  try {
    const res = await callEndpoint('getCustomers', { search: query, pageSize: 8, filter: 'all' });
    state.customersList = [...(res.items || []), ...state.customersList.filter((c) => !(res.items || []).some((x) => x.chatId === c.chatId))];
    renderPaletteResults(query);
  } catch {}
}

function handlePaletteKeydown(e) {
  const modal = document.getElementById('command-palette-modal');
  if (!modal || modal.style.display === 'none') return false;
  if (e.key === 'Escape') { closeCommandPalette(); return true; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!paletteResults.length) return true;
    paletteActiveIndex = (paletteActiveIndex + (e.key === 'ArrowDown' ? 1 : -1) + paletteResults.length) % paletteResults.length;
    renderPaletteResults(document.getElementById('palette-input')?.value || '');
    document.getElementById('palette-results')?.querySelector('.palette-item.active')?.scrollIntoView({ block: 'nearest' });
    return true;
  }
  if (e.key === 'Enter') { executePaletteItem(paletteResults[paletteActiveIndex]); return true; }
  return false;
}

// Language hook
async function applyLangFull(lang) {
  await applyLanguage(lang, {
    onAfterLanguage: async (next) => {
      state.archiveCustomersLoaded = false;
      state.vaultCustomersLoaded = false;
      renderOwnerIdentity();
      syncThemeButtonUI();
      updateOpsCharts({ lang: next, theme: state.currentTheme });
      if (state.systemData) {
        renderSystemControls(state.systemData);
      } else {
        const ps = document.getElementById('sidebar-panic-state');
        const pb = document.getElementById('btn-sidebar-panic');
        if (ps) ps.innerText = t('panicNormal');
        if (pb) pb.innerText = t('panicBtnOn');
      }
      if (state.dashboardData) {
        viewCache.system?.renderSystemBreakdown?.();
      }
      const palModal = document.getElementById('command-palette-modal');
      if (palModal && palModal.style.display !== 'none') {
        renderPaletteResults(document.getElementById('palette-input')?.value || '');
      }
      const studioModal = document.getElementById('macro-studio-modal');
      if (studioModal && studioModal.style.display !== 'none') {
        viewCache.macros?.updateLiveBubblePreview?.();
      }
      if (state.activeDrawerChatId) {
        await nav.openCustomerDrawer(state.activeDrawerChatId);
      }
    },
  });
}

// Core shell delegated actions
registerActions({
  'shell:close-tg': () => { if (tg?.close) tg.close(); },
  'shell:sidebar-toggle': () => toggleMobileSidebar(),
  'shell:sidebar-close': () => closeMobileSidebar(),
  'shell:view': (el) => switchView(el.dataset.view),
  'shell:owner-section': (el) => openOwnerSection(el.dataset.section || 'connections'),
  'shell:theme': () => {
    const next = state.currentTheme === 'light' ? 'dark' : 'light';
    applyTheme(next);
    triggerToast(isFa() ? (next === 'light' ? 'تم روشن فعال شد' : 'تم تیره فعال شد') : (next === 'light' ? 'Light theme enabled' : 'Dark theme enabled'));
  },
  'shell:lang': async () => {
    const next = state.currentLanguage === 'fa' ? 'en' : 'fa';
    await applyLangFull(next);
    await switchView(state.currentActiveView);
    triggerToast(next === 'fa' ? 'زبان فارسی فعال شد' : 'Switched to English');
  },
  'shell:refresh': async () => {
    invalidateClientReadCache();
    await switchView(state.currentActiveView);
    triggerToast(t('toastRefreshed'));
  },
  'shell:confirm-close': () => closeConfirmModal(),
  'shell:confirm-ok': () => executePendingConfirm(),
  'shell:palette-open': () => openCommandPalette(),
  'shell:palette-close': () => closeCommandPalette(),
  'shell:palette-input': (el) => {
    const q = el?.value || '';
    renderPaletteResults(q);
    clearTimeout(paletteDebounceTimer);
    paletteDebounceTimer = setTimeout(() => paletteServerSearch(q), 250);
  },
  'shell:palette-pick': (el) => executePaletteItem(paletteResults[Number(el.dataset.index)]),
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    const modal = document.getElementById('command-palette-modal');
    if (modal && modal.style.display !== 'none') closeCommandPalette();
    else openCommandPalette();
    return;
  }
  if (handlePaletteKeydown(e)) return;
  const vaultModal = document.getElementById('vault-preview-modal');
  if (vaultModal && vaultModal.style.display !== 'none') {
    if (e.key === 'ArrowLeft') { e.preventDefault(); viewCache.archive?.navigateVaultLightbox?.(isFa() ? 1 : -1); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); viewCache.archive?.navigateVaultLightbox?.(isFa() ? -1 : 1); return; }
  }
  if (e.key === 'Escape') {
    viewCache.macros?.closeMacroStudioModal?.();
    viewCache.archive?.closeVaultPreview?.();
    viewCache.drawer?.closeCustomerDrawer?.();
    closeConfirmModal();
    closeCommandPalette();
    closeMobileSidebar();
  }
});

// Auto-refresh active visible dashboard every 30s
setInterval(() => {
  if (!state.terminalAuthenticated) return;
  if (state.currentActiveView !== 'tab-ops') return;
  if (document.visibilityState !== 'visible') return;
  if (document.getElementById('customer-detail-drawer')?.classList.contains('show')) return;
  loadOperationsDashboard();
}, 30000);

// Real-time incremental Live Chat 2.0 sync every 6s while Inbox tab is visible
setInterval(() => {
  if (!state.terminalAuthenticated) return;
  if (state.currentActiveView !== 'tab-inbox') return;
  if (document.visibilityState !== 'visible') return;
  viewCache.inbox?.pollActiveInbox?.();
}, 6000);

// Boot
async function boot() {
  initEventDelegation();
  if (!(await verifyTerminalSecurity())) return;
  state.terminalAuthenticated = true;
  applyTheme(state.currentTheme);
  await applyLangFull(state.currentLanguage);

  const params = new URLSearchParams(window.location.search);
  const rawTab = (params.get('tab') || '').replace(/^tab-/, '');
  const subMode = params.get('sub');
  const deepChatId = params.get('chatId') || params.get('customer');
  const validTabs = ['ops', 'inbox', 'archive', 'controls', 'secretary', 'ledger', 'macros', 'system', ...(state.myRole === 'owner' ? ['owner'] : [])];
  const initialView = validTabs.includes(rawTab) ? `tab-${rawTab}` : 'tab-ops';

  if (initialView === 'tab-archive' && subMode === 'vault') {
    state.archiveSubMode = 'vault';
    highlightSegment('seg-archive-mode', 'vault');
    const sp = document.getElementById('archive-search-pane');
    const vp = document.getElementById('archive-vault-pane');
    if (sp) sp.style.display = 'none';
    if (vp) vp.style.display = 'block';
  }
  if (initialView === 'tab-owner' && subMode) {
    state.activeOwnerSection = subMode;
  }

  await switchView(initialView);

  if (deepChatId && /^-?\d{3,20}$/.test(deepChatId)) {
    await openCustomerFromArchive(Number(deepChatId));
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
