import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const shimDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(shimDir, '../..');

function loadDotEnv() {
  const envPath = path.join(repoRoot, '.env');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    let key = trimmed.slice(0, eqIdx).trim();
    if (key.startsWith('export ')) key = key.slice(7).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    } else {
      const commentIdx = val.search(/\s+#/);
      if (commentIdx !== -1) val = val.slice(0, commentIdx).trim();
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

const SPECIFIER_MAP = new Map([
  ['sdk', pathToFileURL(path.join(shimDir, 'index.js')).href],
  ['sdk/db', pathToFileURL(path.join(shimDir, 'db.js')).href],
  ['sdk/api', pathToFileURL(path.join(shimDir, 'api.js')).href],
  ['sdk/fetch', pathToFileURL(path.join(shimDir, 'fetch.js')).href],
  ['sdk/cache', pathToFileURL(path.join(shimDir, 'kv.js')).href],
  ['sdk/kv', pathToFileURL(path.join(shimDir, 'kv-entry.js')).href],
]);

let installed = false;

export function installSdkShim() {
  if (installed) return;
  installed = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const mapped = SPECIFIER_MAP.get(specifier);
      if (mapped) {
        return { url: mapped, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

installSdkShim();
