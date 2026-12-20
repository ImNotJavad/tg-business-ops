# Security Policy

## Authentication & Mini App Trust Boundaries

### Production (TGCloud Platform)
In production on TGCloud, incoming `POST /api/<endpoint>` requests from the Telegram Mini App carry signed `Telegram.WebApp.initData`. The TGCloud runtime validates the Telegram HMAC-SHA256 bot-token signature before invoking `tgcloud/endpoints/*` and passes the verified payload in `ctx.initData`.

### Local Development (`server.js` & `dev/sdk-shim/`)
The local development server (`server.js`) enforces the **presence** of `Authorization: tma ...` containing a valid positive integer `user.id` and rejects unauthenticated requests with HTTP `403`. However, because local development does not hold a production Telegram bot token, **`server.js` does NOT verify Telegram HMAC signatures**.

For this reason:
- `HOST` defaults to `127.0.0.1` (`localhost`) in both `server.js` and `.env.example`.
- Never bind `server.js` to `0.0.0.0` or expose it to untrusted networks.
- Never deploy `server.js` directly as a public production server.

---

## Fail-Closed `OWNER_ID === 0` Behavior

`tgcloud/lib/core/config.js` defaults `OWNER_ID` to `0` when unconfigured (fail-closed):
- `isOwner(userId)` returns `false` unless `OWNER_ID > 0 && Number(userId) === OWNER_ID`.
- `assertOwner(ctx)` and `assertAccess(ctx, ...)` reject all requests with `403 FORBIDDEN` when `OWNER_ID <= 0`.
- Telegram handlers, forum alerts, housekeeping watchdogs, identity scans, and database dump fallbacks skip owner DM dispatches when `OWNER_ID <= 0`.
- Synthetic demo ID `100000001` exists solely inside the local dev/test shim (`dev/sdk-shim/`) when `OWNER_ID` is unset in local development, and is never embedded in `tgcloud/` or `src/web/`.

---

## Role-Based Access Control (RBAC) & Offsite Secrets

All endpoints use `defineEndpoint()` (`tgcloud/lib/core/endpoint.js`) with explicit per-action access levels:
- `read` (`viewer`) — read-only dashboard, CRM, and archive access
- `operate` (`operator`) — CRM updates, replies, broadcasts, and rule management
- `admin` (`admin`) — cleanup, vacuum, exports, and system settings (excluding secrets)
- `owner` (`owner`) — secondary admin management, database inspector/reset, and offsite mirroring credentials

Sensitive settings listed in `OWNER_SECRET_SETTING_KEYS` (`offsite_bot_token`, `offsite_webhook_url`, `offsite_chat_id`, `offsite_mirror_enabled`) are masked or omitted for non-owner callers and cannot be read or mutated by secondary admins.

---

## TGCloud Deployment Security Model

- The `tgcloud` CLI has **no** environment-variable or secret-management command, and TGCloud V8 isolates deploy only `tgcloud/` (plus static `dist/`) with **no `.env` file**.
- `.env` is used exclusively for local development and tests (`server.js` / `npm test`).
- For TGCloud production deployment, configure `OWNER_ID` and `WEB_URL` directly in `tgcloud/lib/core/config.js` right before running `tgcloud push`.
- Never commit personal Telegram user IDs, bot tokens, webhook URLs, or `.db`/`.env` files to a public repository.

---

## Reporting a Vulnerability

If you discover a security vulnerability in **TG Business Ops**:
1. **Do not** open a public GitHub issue containing exploit details, bot tokens, or personal credentials.
2. Use GitHub's private **Security Advisories** ("Report a vulnerability") feature on the repository if enabled, or contact the repository maintainers privately.
3. Include a clear description of the affected component, reproduction steps, and impact assessment.
