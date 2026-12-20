import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OWNER_ID,
  EndpointError,
  loadEndpoints,
  resetRuntimeState,
} from './dev/sdk-shim/loader.js';
import { buildFrontend } from './scripts/build.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.join(__dirname, 'dist');
const assetsDir = path.join(distDir, 'assets');

const ERROR_STATUS_MAP = {
  FORBIDDEN: 403,
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
};

function parseInitDataContext(authHeader) {
  const raw = typeof authHeader === 'string' && authHeader.startsWith('tma ')
    ? authHeader.slice(4).trim()
    : '';

  if (raw) {
    try {
      const params = new URLSearchParams(raw);
      const userJson = params.get('user');
      if (userJson) {
        const user = JSON.parse(userJson);
        if (user && Number.isSafeInteger(Number(user.id)) && Number(user.id) > 0) {
          return { initData: { user } };
        }
      }
    } catch {
      return { initData: {} };
    }
  }

  // Strict Telegram Mini App exclusivity: requests without valid Telegram initData are rejected (403)
  return { initData: {} };
}

export async function createApp({ seedDemo = true, initDb = true, ensureBuild = true } = {}) {
  const app = express();
  if (initDb) {
    await resetRuntimeState({ seedDemo });
  }
  const endpoints = await loadEndpoints();

  if (ensureBuild && !fs.existsSync(path.join(distDir, 'index.html'))) {
    await buildFrontend({ quiet: true });
  }

  app.use(express.json({ limit: '4mb' }));

  app.post('/api/:name', async (req, res) => {
    const handler = endpoints[req.params.name];
    if (!handler) {
      return res.status(404).json({ error: `Unknown endpoint: ${req.params.name}` });
    }

    const ctx = parseInitDataContext(req.headers.authorization);
    try {
      const result = await handler(req.body || {}, ctx);
      return res.json({ result });
    } catch (err) {
      if (err instanceof EndpointError || err?.name === 'EndpointError') {
        const code = err.code || err.parameters?.code || 'BAD_REQUEST';
        const status = ERROR_STATUS_MAP[code] || 400;
        return res.status(status).json({ error: code, description: err.description || err.message });
      }
      console.error(`[api/${req.params.name}] error:`, err);
      return res.status(500).json({ error: 'INTERNAL_ERROR', description: 'Internal server error' });
    }
  });

  // Content-hashed immutable bundles matching tgcloud.jsonc ("immutable": ["/assets/*"])
  app.use('/assets', express.static(assetsDir, {
    maxAge: '1y',
    immutable: true,
    fallthrough: false,
  }));

  app.use(express.static(distDir, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));

  // SPA fallback matching tgcloud.jsonc ("spa": true), excluding static file extensions
  app.get('/{*splat}', (req, res) => {
    if (path.extname(req.path)) {
      return res.status(404).type('text/plain').send('Not Found');
    }
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(path.join(distDir, 'index.html'));
  });

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  // SECURITY: bind to localhost by default. This dev server enforces `Authorization: tma ...`
  // presence (403 without it), but does NOT verify the Telegram HMAC bot-token signature in
  // local dev, so exposing it on 0.0.0.0 would expose the local CRM preview to the LAN.
  // Set HOST=0.0.0.0 explicitly if needed.
  const host = process.env.HOST || '127.0.0.1';
  const app = await createApp();
  app.listen(port, host, () => {
    console.log(`TG Business Ops listening on http://${host}:${port}`);
    if (OWNER_ID === 0) {
      console.warn('[WARN] OWNER_ID is 0 (fail-closed mode): all owner/admin endpoints will reject requests until OWNER_ID is configured.');
    } else if (OWNER_ID === 100000001) {
      console.info('[DEV] Using synthetic demo OWNER_ID=100000001 (set OWNER_ID in .env to override for local dev).');
    }
  });
}
