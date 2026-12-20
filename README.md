# TG Business Ops (`tg-business-ops`)

> **English** | [فارسی (Persian)](README.fa.md)

A production-ready **Telegram Business Operations Suite** combining real-time Telegram Business message auditing, an 8-category Supergroup Forum Topic hub, a pure-button DM control panel, CRM & auto-reply secretary, timed-media vault, threat/anti-wipe radar, and a bilingual (FA/EN) Telegram Web Mini App — built for **TGCloud** serverless isolates with full local **Node.js (`node:sqlite`)** parity.

---

## Key Features

- **Telegram Business Message Auditing**
  - Captures incoming and outgoing Business messages, media metadata, edits (before/after diffs), deletions (restoring original content & media), and emoji reactions.
  - **Owner Self-Edit Silence (Default On)**: By default (`log_owner_self_edits: 'false'`), edits made by the business owner silently update stored message content/media without inflating edit counters, creating `message_edits` noise, or firing edit/watchlist alerts. Owners can opt back into full self-edit logging anytime from the Mini App **Bot Controls** UI.
- **Pure-Button DM Hub & Smart Reply Keyboard**
  - Zero `/` or `!` text commands — every bot operation is driven by glass inline button menus and a 3-row Reply Keyboard in the owner's DM.
  - **Custom Button Icons Toggle**: Supports Telegram custom emoji button icons with automatic graceful fallback to clean standard Unicode emojis via `CUSTOM_BUTTON_ICONS` (env/config) or the runtime `custom_button_icons` setting.
- **8-Topic Supergroup Forum Router**
  - Automatically creates, pins, health-checks, and self-heals 8 dedicated forum topics:
    1. `deleted` — Deleted Messages
    2. `edited` — Edited Messages
    3. `backups` — Backups & Exports
    4. `maintenance` — Maintenance & Resets
    5. `notifications` — System Alerts
    6. `activity` — Activity Stream
    7. `reports` — Analytics & Reports
    8. `identity` — Identity Radar
  - Supports configurable delivery modes (`group_prefer`, `direct_only`, `both`) with automatic DM fallback and per-category silent notifications (`silent_log_categories`).
- **Bilingual Telegram Web Mini App (`FA` / `EN`)**
  - **Live Chat Inbox**: Incremental sync, in-place edit/delete/reaction diffs, inline media previews/voice playback, reply quotes, CRM stage/mute/+1h reminder shortcuts, and 1-click macro replies.
  - **CRM & Macro Studio**: Customer pipeline stages, VIP/ignore/mirror flags, smart segments, bulk actions, `{نام}`/`{name}` variable broadcast studio with optional TTL, and regex/keyword FAQ auto-replies.
  - **Vault, Exports & Threat Radar**: Auto-vault for timed/view-once media, HTML/CSV/JSON/SQL exports, Anti-Wipe Burst Shield, Keyword Watchlist Radar, Identity Change Radar (name/username/bio/photo), Panic Lockdown, and Offsite Mirroring.
  - **Multi-Tier RBAC & Owner Inspector**: Scoped `viewer`, `operator`, `admin`, and `owner` access levels, secret masking for offsite credentials, and owner-only database inspection/maintenance tools.
- **Fail-Closed Production Defaults**
  - Unconfigured `OWNER_ID` defaults to `0` across all auth guards, handlers, and alerts so an unconfigured deployment never grants unintended access.

---

## Architecture

```text
├── tgcloud/                  # TGCloud deployable backend (V8 isolate)
│   ├── schema.js             # SQLite tables (zero foreign keys)
│   ├── handlers/             # Telegram Bot API & Business update handlers
│   ├── endpoints/            # Mini App POST /api/<name> endpoints (defineEndpoint RBAC)
│   └── lib/                  # Strict cycle-free layered DAG:
│       ├── core/             #   config, auth, endpoint, format, icons, persian, time
│       ├── data/             #   cache (sdk/cache), settings, connections, activity, rules, stats
│       ├── telegram/         #   sender, media, vault, offsite, forum, panels
│       ├── domain/           #   housekeeping, identity, panic, reminders, secretary, threats
│       └── export/           #   dbDump, htmlReport, maintenance
├── src/web/                  # Vanilla ESM + CSS Mini App (bundled to dist/ via esbuild)
│   ├── core/                 # API client, DOM helpers, event delegation, i18n, nav, state
│   ├── i18n/                 # 100% parity FA & EN dictionaries (lazy-loaded EN chunk)
│   ├── views/                # Code-split views (inbox, archive, controls, crm, macros, system, owner)
│   └── styles/               # Modular CSS design system
├── dev/sdk-shim/             # Zero-mock local parity layer backed by node:sqlite
├── server.js                 # Local Express dev server (static dist/ + /api/*)
├── server/endpoints.test.mjs # Real-SQLite automated test suite
├── scripts/                  # esbuild bundler & syntax checker
└── tgcloud.jsonc             # TGCloud static hosting config (dist/, SPA + immutable /assets/*)
```

---

## Local Development & Testing

### Prerequisites
- **Node.js `>= 22.5.0`** (uses built-in `node:sqlite` and `node --test`)

### Setup & Run
1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Configure local environment** (optional for dev — defaults to synthetic demo owner `100000001` when `OWNER_ID` is unset):
   ```bash
   cp .env.example .env
   ```
3. **Build & syntax-check**:
   ```bash
   npm run build
   ```
4. **Run the local dev server**:
   ```bash
   npm start
   # or build + start:
   npm run dev
   ```
   By default `server.js` binds to `http://127.0.0.1:3000`.
5. **Run the automated test suite**:
   ```bash
   npm test
   ```

> **Note on `.env` in Local Dev vs Tests**:
> `dev/sdk-shim/register.js` loads `.env` only when `process.env[key]` is not already defined, so explicit shell environment variables always take precedence. In local dev/test (`dev/sdk-shim/seed.js`), an unset `OWNER_ID` defaults to the synthetic demo ID `100000001`; set `OWNER_ID=0` to test fail-closed mode.

---

## Deploying to TGCloud (Important)

> **Critical:** The `tgcloud` CLI has **no** environment-variable or secret-management command, and TGCloud V8 isolates deploy **only** `tgcloud/` (plus static `dist/`) with **no `.env` file**.

`.env` only configures local development and tests (`server.js` / `npm test`). Before deploying to TGCloud, you **must** configure your production values directly inside `tgcloud/lib/core/config.js`:

1. Open `tgcloud/lib/core/config.js` and set your real Telegram numeric `OWNER_ID` and deployed Mini App `WEB_URL` (and optionally `CUSTOM_BUTTON_ICONS`).
2. Build and push:
   ```bash
   npm run build
   npx tgcloud push
   ```
3. Apply any pending SQLite schema migrations:
   ```bash
   npx tgcloud migrate
   ```
4. Keep committed repository defaults fail-closed (`0` / placeholder URL) if pushing to a public Git remote.

---

## Security & Contributing

- Read [SECURITY.md](SECURITY.md) for Mini App `tma` auth boundaries, `HOST=127.0.0.1` guidance, fail-closed `OWNER_ID === 0` behavior, and vulnerability reporting.
- Read [CONTRIBUTING.md](CONTRIBUTING.md) for DAG layering rules, SQLite conventions, i18n parity requirements, and PR checks.

## License

## Built with AI

This project was designed, architected, debugged, and documented in collaboration with **Google Antigravity (Gemini)**. All features, security boundaries, and open-source hygiene checks are verified locally by the automated test suite (`npm test`) and build checks (`npm run build`).

Licensed under the [MIT License](LICENSE).
