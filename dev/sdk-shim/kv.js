const KEY_RE = /^[A-Za-z0-9_.\-:/]{1,128}$/;

export class CacheError extends Error {
  constructor(type, description, parameters = {}) {
    super(description || type);
    this.name = 'CacheError';
    this.type = type;
    this.description = description || type;
    this.parameters = parameters;
  }
}

export class KvError extends Error {
  constructor(type, description, parameters = {}) {
    super(description || type);
    this.name = 'KvError';
    this.type = type;
    this.description = description || type;
    this.parameters = parameters;
  }
}

function createKvStore(ErrorClass, isPersistent) {
  const store = new Map(); // key -> { value, expiresAt: number | null }

  function assertKey(key) {
    if (typeof key !== 'string') throw new TypeError('Key must be a string');
    if (key.length > 128) throw new ErrorClass('LIMIT_EXCEEDED', 'Key too long', { limit: 'key_size' });
    if (!KEY_RE.test(key)) throw new ErrorClass('INVALID_REQUEST', 'Invalid key characters');
  }

  function validateTtl(ttl) {
    if (ttl === undefined) return null;
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 2592000) {
      throw new ErrorClass('LIMIT_EXCEEDED', 'Invalid TTL', { limit: 'ttl' });
    }
    return Date.now() + ttl * 1000;
  }

  function serializeClone(value) {
    if (value === null || value === undefined) throw new TypeError('null/undefined cannot be stored');
    if (typeof value === 'bigint') return value;
    const raw = JSON.stringify(value);
    if (Buffer.byteLength(raw) > 65536) {
      throw new ErrorClass('LIMIT_EXCEEDED', 'Value exceeds 64 KB', { limit: 'value_size' });
    }
    return JSON.parse(raw);
  }

  function readEntry(key) {
    const entry = store.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
      store.delete(key);
      return null;
    }
    return entry;
  }

  const apiObj = {
    async get(key) {
      assertKey(key);
      const entry = readEntry(key);
      return entry ? (typeof entry.value === 'bigint' ? entry.value : structuredClone(entry.value)) : null;
    },
    async getMany(keys) {
      if (!Array.isArray(keys)) throw new TypeError('keys must be an array');
      if (keys.length > 100) throw new ErrorClass('LIMIT_EXCEEDED', 'Too many keys', { limit: 'keys_per_get' });
      return Promise.all(keys.map(k => apiObj.get(k)));
    },
    async set(key, value, opts = {}) {
      assertKey(key);
      const expiresAt = validateTtl(opts?.ttl);
      store.set(key, { value: serializeClone(value), expiresAt });
      return true;
    },
    async add(key, value, opts = {}) {
      assertKey(key);
      if (readEntry(key) !== null) return false;
      const expiresAt = validateTtl(opts?.ttl);
      store.set(key, { value: serializeClone(value), expiresAt });
      return true;
    },
    async replace(key, value, opts = {}) {
      assertKey(key);
      if (readEntry(key) === null) return false;
      const expiresAt = validateTtl(opts?.ttl);
      store.set(key, { value: serializeClone(value), expiresAt });
      return true;
    },
    async delete(key) {
      assertKey(key);
      const existed = readEntry(key) !== null;
      store.delete(key);
      return existed;
    },
    async incr(key, delta = 1, opts = {}) {
      assertKey(key);
      if (!Number.isInteger(delta)) throw new TypeError('delta must be an integer');
      const create = opts?.create !== false;
      if (!create && opts?.ttl !== undefined) throw new TypeError('ttl cannot be used with create: false');
      const existing = readEntry(key);
      if (!existing) {
        if (!create) return null;
        const expiresAt = validateTtl(opts?.ttl);
        store.set(key, { value: delta, expiresAt });
        return delta;
      }
      if (typeof existing.value !== 'number' || !Number.isInteger(existing.value)) {
        throw new ErrorClass('NOT_A_NUMBER', 'Value is not an integer');
      }
      existing.value += delta;
      return existing.value;
    },
    async decr(key, delta = 1) {
      return apiObj.incr(key, -delta, { create: false });
    },
    async compareAndSwap(key, expected, value, opts = {}) {
      assertKey(key);
      const existing = readEntry(key);
      const cur = existing ? existing.value : null;
      const match = expected === null ? cur === null : JSON.stringify(cur) === JSON.stringify(expected);
      if (!match) {
        return { ok: false, value: cur === null ? null : structuredClone(cur) };
      }
      const next = serializeClone(value);
      const expiresAt = validateTtl(opts?.ttl);
      store.set(key, { value: next, expiresAt });
      return { ok: true, value: structuredClone(next) };
    },
    _clear() {
      store.clear();
    },
  };

  if (isPersistent) {
    apiObj.list = async ({ prefix = '', limit = 100 } = {}) => {
      const matched = [];
      for (const k of Array.from(store.keys()).sort()) {
        if (readEntry(k) !== null && k.startsWith(prefix)) matched.push(k);
      }
      return { keys: matched.slice(0, limit), cursor: null };
    };
    apiObj.entries = async ({ prefix = '', limit = 100 } = {}) => {
      const { keys } = await apiObj.list({ prefix, limit });
      const entries = keys.map(k => [k, structuredClone(readEntry(k).value)]);
      return { entries, cursor: null };
    };
  }

  return apiObj;
}

export const cache = createKvStore(CacheError, false);
export const kv = createKvStore(KvError, true);

export function resetKvStores() {
  cache._clear();
  kv._clear();
}

export default cache;
