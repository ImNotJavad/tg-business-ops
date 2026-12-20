// scripts/check-syntax.mjs: Fast syntax check across all backend, shim, frontend, and build JS files.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const rootDir = path.resolve(path.dirname(__filename), '..');

const files = [
  path.join(rootDir, 'server.js'),
  path.join(rootDir, 'server', 'endpoints.test.mjs'),
];

function collectJs(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJs(full);
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) files.push(full);
  }
}

collectJs(path.join(rootDir, 'scripts'));
collectJs(path.join(rootDir, 'dev'));
collectJs(path.join(rootDir, 'tgcloud'));
collectJs(path.join(rootDir, 'src', 'web'));

for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}
console.log(`[lint] Syntax OK across ${files.length} JS/MJS modules.`);
