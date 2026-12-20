// src/web/core/nav.js: Zero-cycle navigation & cross-view bridge for lazy-loaded view chunks.
export const nav = {
  switchView: async () => {},
  openOwnerSection: async () => {},
  openCustomerDrawer: async () => {},
  openCustomerFromArchive: async () => {},
  loadOperationsDashboard: async () => {},
  loadSystemControls: async () => {},
  renderSystemControls: () => {},
  loadCustomerLedger: async () => {},
  loadArchiveSearch: async () => {},
  loadTimedVault: async () => {},
  loadMacroDeck: async () => {},
  loadSecretaryStatus: async () => {},
  loadWatchlistRadar: async () => {},
  loadFaqRules: async () => {},
  renderSystemBreakdown: () => {},
  renderSupergroupPanel: () => {},
};

export function registerNav(partial) {
  Object.assign(nav, partial);
}
