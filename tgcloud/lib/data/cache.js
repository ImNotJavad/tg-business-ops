// tgcloud/lib/data/cache.js: Resilient distributed cache wrapper over sdk/cache with per-isolate fallback.
import * as sdk from 'sdk';

const nativeCache = sdk?.cache && typeof sdk.cache.get === 'function' ? sdk.cache : null;
const localFallback = new Map(); // key -> { value, expiresAt }

function localGet(key) {
  const entry = localFallback.get(key);
  if (!entry) return null;
  if (entry.expiresAt && Date.now() >= entry.expiresAt) {
    localFallback.delete(key);
    return null;
  }
  return entry.value;
}

function localSet(key, value, ttlSec) {
  const expiresAt = ttlSec ? Date.now() + ttlSec * 1000 : 0;
  localFallback.set(key, { value, expiresAt });
}

export function clearLocalCache() {
  localFallback.clear();
}

export async function cacheGet(key) {
  if (nativeCache) {
    try {
      return await nativeCache.get(key);
    } catch {}
  }
  return localGet(key);
}

export async function cacheSet(key, value, ttlSec = 60) {
  const ttl = Math.max(1, Math.min(2592000, Math.trunc(ttlSec || 60)));
  localSet(key, value, ttl);
  if (nativeCache) {
    try {
      await nativeCache.set(key, value, { ttl });
    } catch {}
  }
  return true;
}

export async function cacheAdd(key, value = 1, ttlSec = 60) {
  const ttl = Math.max(1, Math.min(2592000, Math.trunc(ttlSec || 60)));
  if (nativeCache) {
    try {
      const added = await nativeCache.add(key, value, { ttl });
      if (added) localSet(key, value, ttl);
      return Boolean(added);
    } catch {}
  }
  if (localGet(key) !== null) return false;
  localSet(key, value, ttl);
  return true;
}

export async function cacheIncr(key, delta = 1, ttlSec = 60) {
  const ttl = Math.max(1, Math.min(2592000, Math.trunc(ttlSec || 60)));
  if (nativeCache) {
    try {
      return await nativeCache.incr(key, delta, { ttl });
    } catch {}
  }
  const cur = localGet(key);
  const next = (typeof cur === 'number' ? cur : 0) + delta;
  if (cur === null) {
    localSet(key, next, ttl);
  } else {
    const entry = localFallback.get(key);
    if (entry) entry.value = next;
  }
  return next;
}

export async function cacheDel(key) {
  localFallback.delete(key);
  if (nativeCache) {
    try {
      await nativeCache.delete(key);
    } catch {}
  }
  return true;
}
