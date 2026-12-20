// src/web/core/api.js: Unified TGCloud Serverless / local dev endpoint caller with read cache & deduplication.
import { tg } from './state.js';

const CLIENT_READ_CACHE = new Map();
const CLIENT_INFLIGHT_MAP = new Map();
const CLIENT_CACHE_TTL_MS = 15000;

function getCacheableKey(name, payload) {
  const act = payload?.action || '';
  if (name === 'getDashboard') return `getDashboard:${Boolean(payload?.compactTrends)}`;
  if (name === 'systemOps' && act === 'get') return 'systemOps:get';
  if (name === 'secretaryOps' && (!act || act === 'get')) return 'secretaryOps:get';
  if ((name === 'macroOps' || name === 'faqOps' || name === 'watchlistOps') && (!act || act === 'list')) {
    return `${name}:list`;
  }
  return null;
}

function isPureReadEndpoint(name, payload) {
  const act = payload?.action || '';
  if (name === 'getDashboard' || name === 'getCustomers' || name === 'archiveOps' || name === 'vaultMedia') return true;
  if (name === 'getMacros') return !payload?.toggleId;
  if (name === 'systemOps') return act === 'get' || act === 'whoami' || act === 'listAdmins' || act === 'healthCheck' || act === 'dbIntegrity';
  if (name === 'secretaryOps') return !act || act === 'get';
  if (name === 'macroOps' || name === 'faqOps' || name === 'watchlistOps') return !act || act === 'list';
  if (name === 'ownerOps') {
    return ['connectionsList', 'activityLogsList', 'scheduledDeletionsList', 'spamRadarList', 'remindersList', 'settingsList', 'tablesSummary', 'tableRows'].includes(act);
  }
  return false;
}

export function invalidateClientReadCache() {
  CLIENT_READ_CACHE.clear();
  CLIENT_INFLIGHT_MAP.clear();
}

export async function callEndpoint(name, payload = {}, opts = {}) {
  const rawInitData = typeof tg?.initData === 'string' ? tg.initData.trim() : '';
  if (!rawInitData) {
    return Promise.reject(new Error('TELEGRAM_WEBAPP_REQUIRED'));
  }

  const cacheKey = opts?.bypassCache ? null : getCacheableKey(name, payload);
  if (cacheKey) {
    const cached = CLIENT_READ_CACHE.get(cacheKey);
    if (cached && (Date.now() - cached.ts < CLIENT_CACHE_TTL_MS)) {
      return cached.data;
    }
    if (CLIENT_INFLIGHT_MAP.has(cacheKey)) {
      return CLIENT_INFLIGHT_MAP.get(cacheKey);
    }
  }

  const execPromise = new Promise((resolve, reject) => {
    if (tg?.initData && tg?.Serverless?.call) {
      tg.Serverless.call(name, payload, (err, res) => {
        if (err) return reject(new Error(err.message || 'GATEWAY_ERROR'));
        resolve(res);
      });
      return;
    }

    const initDataRaw = tg?.initData || '';
    fetch(`/api/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `tma ${initDataRaw}`,
      },
      body: JSON.stringify(payload),
    })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json.description || json.error || `STATUS_${res.status}`);
        }
        resolve(json.result !== undefined ? json.result : json);
      })
      .catch(reject);
  })
    .then((result) => {
      if (!isPureReadEndpoint(name, payload)) {
        invalidateClientReadCache();
      } else if (cacheKey) {
        CLIENT_READ_CACHE.set(cacheKey, { ts: Date.now(), data: result });
      }
      return result;
    })
    .finally(() => {
      if (cacheKey) CLIENT_INFLIGHT_MAP.delete(cacheKey);
    });

  if (cacheKey) CLIENT_INFLIGHT_MAP.set(cacheKey, execPromise);
  return execPromise;
}
