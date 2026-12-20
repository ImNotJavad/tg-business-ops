# Contributing to TG Business Ops

Thank you for your interest in contributing to **TG Business Ops** (`tg-business-ops`)! Please follow the architectural rules and verification checklist below so all contributions stay compatible with both local Node.js parity and the TGCloud V8 runtime.

---

## Architectural Conventions

### 1. Layered Cycle-Free Backend DAG (`tgcloud/lib/`)
Backend library modules under `tgcloud/lib/` must maintain a strict one-way dependency DAG with **zero import cycles**:
```
core  ──▶  data  ──▶  telegram  ──▶  domain  ──▶  export
```
- `core/` (`config.js`, `auth.js`, `endpoint.js`, `format.js`, `icons.js`, `persian.js`, `time.js`) may only import from `sdk`, `schema.js`, or other `core/` modules.
- `data/` (`cache.js`, `settings.js`, `connections.js`, `activity.js`, `rules.js`, `stats.js`) may import from `core/`.
- `telegram/` (`sender.js`, `media.js`, `vault.js`, `offsite.js`, `forum.js`, `panels.js`) may import from `core/` and `data/`.
- `domain/` (`housekeeping.js`, `identity.js`, `panic.js`, `reminders.js`, `secretary.js`, `threats.js`) may import from `core/`, `data/`, and `telegram/`.
- `export/` (`dbDump.js`, `htmlReport.js`, `maintenance.js`) may import from lower layers.
- The automated test suite verifies zero circular imports across `tgcloud/`.

### 2. SQLite & TGCloud SDK Rules
- **No foreign keys**: `tgcloud/schema.js` must not use `.references()` or `foreignKey()`. Enforce referential integrity in application code.
- **Always `await` DB calls**: `.all()`, `.get()`, `.values()`, `.run()`, `db.$count()`, and raw SQL helpers return Promises.
- **Explicit `.js` extensions**: All relative imports inside `tgcloud/` must include `.js`.
- **No SSRF / unguarded timers**: Do not introduce arbitrary user-controlled `fetch()` targets or unguarded `setTimeout()` loops in serverless handlers/endpoints.
- **RBAC everywhere**: Every action inside `tgcloud/endpoints/` must declare `access: 'read' | 'operate' | 'admin' | 'owner'` via `defineEndpoint()`.

### 3. Pure-Button Telegram UX & RTL Formatting
- **No `/` or `!` text commands**: All bot controls operate via inline buttons, callback queries, and the 3-row Reply Keyboard.
- Use `formatRtlHtml()`, `ltrToken()`, and `formatPvLink()` from `tgcloud/lib/core/format.js` so RTL Persian/English messages render cleanly without unwanted `@username` tags or link previews.
- Respect `CUSTOM_BUTTON_ICONS` and `custom_button_icons` by building inline keyboards through `btn()`, `btnUrl()`, and `cleanInlineKeyboard()` in `tgcloud/lib/core/icons.js`.

### 4. Frontend & Bilingual i18n Parity (`src/web/`)
- Vanilla ES modules under `src/web/` are bundled by `esbuild` (`scripts/build.mjs`) into `dist/` with content-hashed `/assets/*`.
- **No inline event handlers** (`onclick`, `onchange`, etc.) in HTML or JS templates; use declarative `data-action` / `data-change` delegation via `src/web/core/events.js`.
- **100% FA/EN i18n parity**: Any UI key added to `src/web/i18n/fa.js` must also be added to `src/web/i18n/en.js` (and vice versa). `en.js` must contain **zero** Persian/Arabic characters.
- Never hardcode personal IDs, URLs, or credentials in `src/web/`.

---

## Verification Checklist

Before opening a pull request, verify:

```bash
npm run build && npm test
```

Ensure:
1. `npm run build` succeeds (`esbuild` bundle + `node --check` syntax lint across all JS/MJS modules).
2. `npm test` passes all automated tests (real-SQLite handler/endpoint regressions, RBAC checks, i18n parity, and DAG cycle check).
3. No `.env`, `*.db`, personal Telegram IDs, or AI/memory workspace files are staged.
