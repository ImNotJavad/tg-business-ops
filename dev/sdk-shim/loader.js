// dev/sdk-shim/loader.js: Loads real tgcloud/endpoints/* and tgcloud/handlers/* on top of the local SQLite SDK shim.
import './register.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initTestDatabase, OWNER_ID } from './seed.js';
import { db, eq } from './db.js';
import { api, apiCallLog, setApiMock, resetApiMocks, BotApiError, InputFile } from './api.js';
import { fetch, fetchCallLog, setFetchMock, resetFetchMock } from './fetch.js';
import { cache, kv } from './kv.js';
import { EndpointError } from './index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const tgcloudDir = path.resolve(__dirname, '../../tgcloud');

let _endpointsCache = null;
let _handlersCache = null;
let _cacheResetters = null;

async function clearTgcloudCaches() {
  if (!_cacheResetters) {
    const [settingsMod, cacheMod] = await Promise.all([
      import(pathToFileURL(path.join(tgcloudDir, 'lib/data/settings.js')).href),
      import(pathToFileURL(path.join(tgcloudDir, 'lib/data/cache.js')).href),
    ]);
    _cacheResetters = {
      invalidateSettingsCache: settingsMod.invalidateSettingsCache,
      clearLocalCache: cacheMod.clearLocalCache,
    };
  }
  _cacheResetters.invalidateSettingsCache();
  _cacheResetters.clearLocalCache();
}

export async function loadEndpoints() {
  if (_endpointsCache) return _endpointsCache;
  const dir = path.join(tgcloudDir, 'endpoints');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort();
  const map = {};
  for (const file of files) {
    const name = file.slice(0, -3);
    const mod = await import(pathToFileURL(path.join(dir, file)).href);
    map[name] = mod.default;
  }
  _endpointsCache = map;
  return map;
}

export async function loadHandlers() {
  if (_handlersCache) return _handlersCache;
  const dir = path.join(tgcloudDir, 'handlers');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort();
  const map = {};
  for (const file of files) {
    const name = file.slice(0, -3);
    const mod = await import(pathToFileURL(path.join(dir, file)).href);
    map[name] = mod.default;
  }
  _handlersCache = map;
  return map;
}

export async function resetRuntimeState({ seedDemo = true, filename = ':memory:' } = {}) {
  const schema = await initTestDatabase({ seedDemo, filename });
  await clearTgcloudCaches();
  return schema;
}

export {
  OWNER_ID,
  EndpointError,
  BotApiError,
  InputFile,
  db,
  eq,
  api,
  apiCallLog,
  setApiMock,
  resetApiMocks,
  fetch,
  fetchCallLog,
  setFetchMock,
  resetFetchMock,
  cache,
  kv,
};
