// tgcloud/lib/data/settings.js: Two-tier cached settings store (L1 isolate RAM + L2 sdk/cache + SQLite).
import { db } from 'sdk';
import { inArray, sql } from 'sdk/db';
import { botSettings } from '../../schema.js';
import { DEFAULT_SETTINGS } from '../core/config.js';
import { setCustomButtonIconsEnabled } from '../core/icons.js';
import { cacheGet, cacheSet, cacheDel } from './cache.js';

const SETTINGS_CACHE_KEY = 'bot:settings:v1';
const SETTINGS_L1_TTL_MS = 20000;
const SETTINGS_L2_TTL_SEC = 60;

let _cachedSettings = null;
let _cachedSettingsTime = 0;

function syncIconPrefs(map) {
  setCustomButtonIconsEnabled(map?.custom_button_icons !== 'false');
}

export function invalidateSettingsCache() {
  _cachedSettings = null;
  _cachedSettingsTime = 0;
  setCustomButtonIconsEnabled(DEFAULT_SETTINGS.custom_button_icons !== 'false');
}

async function loadSettingsMapRaw(forceFresh = false) {
  const now = Date.now();
  if (!forceFresh && _cachedSettings && (now - _cachedSettingsTime < SETTINGS_L1_TTL_MS)) {
    syncIconPrefs(_cachedSettings);
    return _cachedSettings;
  }

  if (!forceFresh) {
    const l2 = await cacheGet(SETTINGS_CACHE_KEY);
    if (l2 && typeof l2 === 'object' && !Array.isArray(l2)) {
      _cachedSettings = { ...DEFAULT_SETTINGS, ...l2 };
      _cachedSettingsTime = now;
      syncIconPrefs(_cachedSettings);
      return _cachedSettings;
    }
  }

  try {
    const rows = await db.select({ key: botSettings.key, value: botSettings.value }).from(botSettings).all();
    const map = { ...DEFAULT_SETTINGS };
    for (const r of rows) {
      if (!r.key || r.key.startsWith('flood_') || r.key === 'white_icons_dump') continue;
      map[r.key] = r.value;
    }
    _cachedSettings = map;
    _cachedSettingsTime = now;
    syncIconPrefs(map);
    await cacheSet(SETTINGS_CACHE_KEY, map, SETTINGS_L2_TTL_SEC);
    return map;
  } catch (err) {
    console.error('Failed to getSettingsMap:', err);
    const fallbackMap = { ...DEFAULT_SETTINGS };
    syncIconPrefs(fallbackMap);
    return fallbackMap;
  }
}

export async function getSettingsMap(forceFresh = false) {
  const raw = await loadSettingsMapRaw(forceFresh);
  return { ...raw };
}

export async function getSetting(key, fallback = null) {
  const map = await loadSettingsMapRaw(false);
  if (map && map[key] !== undefined) return map[key];
  return fallback;
}

export async function setSetting(key, value) {
  const valStr = String(value);
  const nowSec = Math.floor(Date.now() / 1000);
  await db.insert(botSettings)
    .values({ key, value: valStr, updatedAt: nowSec })
    .onConflictDoUpdate({
      target: botSettings.key,
      set: { value: valStr, updatedAt: nowSec },
    })
    .run();

  if (_cachedSettings) {
    _cachedSettings[key] = valStr;
    _cachedSettingsTime = Date.now();
    syncIconPrefs(_cachedSettings);
    await cacheSet(SETTINGS_CACHE_KEY, _cachedSettings, SETTINGS_L2_TTL_SEC);
  } else {
    if (key === 'custom_button_icons') {
      setCustomButtonIconsEnabled(valStr !== 'false');
    }
    await cacheDel(SETTINGS_CACHE_KEY);
  }
  return valStr;
}

export async function setSettings(entriesInput) {
  const pairs = Array.isArray(entriesInput)
    ? entriesInput
    : Object.entries(entriesInput || {});
  if (!pairs.length) return;
  if (pairs.length === 1) {
    await setSetting(pairs[0][0], pairs[0][1]);
    return;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const rows = pairs.map(([key, value]) => ({
    key: String(key),
    value: String(value),
    updatedAt: nowSec,
  }));

  await db.insert(botSettings)
    .values(rows)
    .onConflictDoUpdate({
      target: botSettings.key,
      set: {
        value: sql`excluded.value`,
        updatedAt: nowSec,
      },
    })
    .run();

  if (_cachedSettings) {
    for (const r of rows) {
      _cachedSettings[r.key] = r.value;
    }
    _cachedSettingsTime = Date.now();
    syncIconPrefs(_cachedSettings);
    await cacheSet(SETTINGS_CACHE_KEY, _cachedSettings, SETTINGS_L2_TTL_SEC);
  } else {
    const iconRow = rows.find(r => r.key === 'custom_button_icons');
    if (iconRow) {
      setCustomButtonIconsEnabled(iconRow.value !== 'false');
    }
    await cacheDel(SETTINGS_CACHE_KEY);
  }
}

export async function deleteSettings(keys) {
  const list = (Array.isArray(keys) ? keys : [keys]).filter(Boolean);
  if (!list.length) return;

  await db.delete(botSettings).where(inArray(botSettings.key, list)).run();

  if (_cachedSettings) {
    for (const k of list) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k)) {
        _cachedSettings[k] = DEFAULT_SETTINGS[k];
      } else {
        delete _cachedSettings[k];
      }
    }
    _cachedSettingsTime = Date.now();
    syncIconPrefs(_cachedSettings);
    await cacheSet(SETTINGS_CACHE_KEY, _cachedSettings, SETTINGS_L2_TTL_SEC);
  } else {
    if (list.includes('custom_button_icons')) {
      setCustomButtonIconsEnabled(DEFAULT_SETTINGS.custom_button_icons !== 'false');
    }
    await cacheDel(SETTINGS_CACHE_KEY);
  }
}
