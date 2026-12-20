// src/web/core/state.js: Shared application state (modular, zero window globals).
export const tg = typeof window !== 'undefined' ? window.Telegram?.WebApp : null;

export const state = {
  myRole: 'owner',
  currentUserId: 0,
  terminalAuthenticated: false,
  currentActiveView: 'tab-ops',
  currentLanguage: (typeof localStorage !== 'undefined' && localStorage.getItem('term_lang')) || 'fa',
  currentTheme: (typeof localStorage !== 'undefined' && localStorage.getItem('tg_biz_ops_theme') === 'light') ? 'light' : 'dark',

  // Cached domain payloads
  dashboardData: null,
  systemData: null,
  secretaryData: null,
  macrosList: [],
  faqList: [],
  customersList: [],
  watchlist: [],
  archiveItems: [],
  vaultItems: [],
  archiveCustomersLoaded: false,
  vaultCustomersLoaded: false,

  // View filters & pagination
  ledgerSearchQuery: '',
  ledgerFilterMode: 'all',
  ledgerCurrentPage: 1,
  selectedChatIds: [],
  archiveSubMode: 'search',
  archiveStatusFilter: 'all',
  archivePage: 1,
  archiveTotalPages: 1,
  vaultMediaFilter: 'all',
  vaultPage: 1,
  vaultTotalPages: 1,
  vaultLightboxIndex: -1,

  // Inbox & Broadcast state
  inboxThreads: [],
  inboxActiveChatId: null,
  inboxFilter: 'all',
  inboxSearch: '',
  inboxMessages: [],
  inboxOldestDbId: null,
  inboxHasMore: false,
  macrosSubMode: 'deck',
  broadcastSelectedChatIds: [],

  // Drawer & Owner view state
  activeDrawerChatId: null,
  drawerFeedMode: 'messages',
  selectedReminderPreset: '3600',
  activeOwnerSection: 'connections',
  ownerConnections: [],
  ownerLogsPage: 1,
  ownerLogsTotalPages: 1,
  ownerRawSettings: [],
  activeInspectedTable: '',
};

export function isFa() {
  return state.currentLanguage === 'fa';
}
