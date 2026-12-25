# IsItDown

<p align="center">
  <img src="public/favicon.svg" alt="IsItDown Logo" width="88" height="88" />
</p>

A lightweight, self-hosted server uptime monitor and telemetry dashboard running **100% on the Cloudflare free tier** (Workers + D1 + Static Assets + Access), with instant Telegram alerts and dead-man's-switch heartbeat monitoring.

Built with zero runtime dependencies, plain HTML/CSS/JS, and a clean Swiss Industrial Print UI.

---

## Features

- **External HTTP monitoring** every 2 minutes (`*/2 * * * *` cron trigger)
  - `GET` requests with 10s timeout (including body read), `redirect: "manual"`, no cache
  - Up to 6 concurrent checks per cycle
  - Supports custom `expectedStatus` and optional response body `keyword` check
  - Treats `HTTP 401` as **UP** (with an explanatory note that the server is alive and only requires auth) unless overridden by `expectedStatus`
  - Human-readable Indonesian descriptions for common HTTP status codes (including Cloudflare `520`–`530`) and network/TLS/DNS errors
- **Alert deduplication & outbox queue**
  - Requires **2 consecutive failures** to mark a target `DOWN` and open an incident (prevents single-blip false alarms)
  - Requires **2 consecutive successes** to mark a target `UP` and send a recovery alert with exact downtime duration
  - Telegram messages are queued in D1 (`outbox`) and drained oldest-first; failed sends are retried next cycle without losing alerts
  - External heartbeat ping (e.g. Healthchecks.io) is sent **only** when the cycle completes cleanly and the outbox is empty
- **Dynamic target management from the dashboard**
  - Add, edit (name, URL, expected HTTP status, keyword, enabled/disabled), and delete targets directly from the **`[=] PENGATURAN`** modal — persisted in D1 (no redeploy needed)
  - Native `<dialog>` confirmation before deletion and inline validation errors
- **Compact, mobile-first dashboard**
  - Clean light Swiss Industrial Print theme (`#F4F4F0` substrate, `#0E0E0E` ink, `#E61919` hazard red accent, `0px` border-radius)
  - Dynamic grid: 3 columns on desktop (or 2 columns for 2/4 targets) showing status badge, last down time, and ping
  - Tap any card to open a detail modal with full stats, uptime 24h/7d, **responsive 24h SVG latency chart**, and per-server incident history
  - Stacked responsive incident table on mobile, auto-refresh countdown bar (60s, paused when tab is hidden), and stale-data warning banner (>6 min)
  - Purposeful Material 3 motion tokens (first-paint stagger only; change-only ticks/flashes on refresh; full `prefers-reduced-motion` support)
- **Zero-trust security**
  - Protected behind **Cloudflare Access** (email OTP) with `run_worker_first: true` so static assets and API routes are both verified
  - In-Worker RS256 JWT verification (`Cf-Access-Jwt-Assertion`: signature via JWKS, `iss`, `aud`, `exp`)
  - `Origin` header validation on all mutating endpoints (`POST`, `PUT`, `DELETE`)
  - `Cache-Control: no-store` on all API responses
  - Secrets never logged or returned in error messages

---

## Architecture

| Layer | Technology |
|---|---|
| Compute & Cron | Cloudflare Workers (TypeScript, `*/2 * * * *`) |
| Database | Cloudflare D1 (SQLite) — `target_state`, `checks`, `hourly`, `incidents`, `outbox`, `targets` |
| Frontend | Static Assets (`public/`) — vanilla HTML/CSS/JS, inline SVG chart & favicon |
| Alerts | Telegram Bot API (HTML formatting, escaped, max 4000 chars) |
| Dead-man Switch | Healthchecks.io (or any HTTP ping URL) |
| Auth | Cloudflare Access (Zero Trust) + Web Crypto RS256 JWT verification |

### Project Structure

```text
src/
  index.ts        # Worker fetch & scheduled handlers + monitor cycle
  config.ts       # TargetConfig type, Env interface, default targets & validator
  checker.ts      # HTTP checker with timeout, concurrency cap & error hints
  evaluate.ts     # Pure state-machine evaluation (UP <-> DOWN transitions)
  store.ts        # D1 multi-row batch writes, retention cleanup & queries
  notify.ts       # Telegram HTML formatter/sender & heartbeat ping
  auth.ts         # Cloudflare Access RS256 JWT verifier with JWKS cache
  api.ts          # JSON API + dynamic target CRUD endpoints
public/
  index.html      # Dashboard markup & native <dialog> modals
  style.css       # Swiss Industrial Print styles & motion tokens
  app.js          # Vanilla JS client, responsive SVG chart & modal logic
  favicon.svg     # Inline vector favicon
migrations/
  0001_init.sql   # Core monitoring tables & indexes
  0002_targets.sql# Dynamic targets table
test/             # Vitest unit & integration tests (44 tests)
```

---

## Free-Tier Efficiency (Cloudflare D1)

- All per-cycle writes (`target_state`, `checks`, `hourly`, `incidents`, `outbox`) run inside a **single `db.batch()`** using multi-row inserts (well under 50 queries/cycle and 100 params/query).
- Uptime 24h / 7d is aggregated from `hourly` rather than scanning raw `checks`.
- Daily retention cleanup runs once per day around `00:00 UTC`:
  - `checks`: 7 days
  - `hourly`: 30 days
  - `incidents`: 90 days
  - `outbox`: deleted immediately after successful Telegram delivery

---

## Deployment Guide

### 1. Prerequisites
- A [Cloudflare](https://www.cloudflare.com/) account (custom domain recommended)
- Node.js 20+ and npm
- Authenticate Wrangler:
  ```bash
  npx wrangler login
  ```

### 2. Connect Telegram Bot (Easy In-Dashboard Wizard — Multi-Account!)
1. Open Telegram, message **@BotFather**, send `/newbot`, and copy your **Bot Token**.
2. *(After deploying)* Open **Is-It-Down? → `[=] Settings` → `[ TELEGRAM NOTIFICATIONS ]`**:
   - Paste your **Bot Token** (stored securely in D1 `settings`, never echoed back to the browser).
   - Send `/start` to your new bot in Telegram.
   - Click **Detect Telegram Account** — already-connected accounts are automatically filtered out.
   - Confirm the detected account name & Chat ID, then click **Yes, Confirm & Save**.
   - Repeat for additional family/team accounts or group chats (multi-account supported!).
   - Click **`[!] TEST ALERT`** right inside Settings to verify delivery.

*(Prefer CLI secrets? You can still use `npx wrangler secret put TG_BOT_TOKEN` and `npx wrangler secret put TG_CHAT_ID` as a fallback.)*

### 3. Create D1 Database & Apply Migrations
```bash
npx wrangler d1 create down-monitor-db
```
Replace `database_id` in `wrangler.jsonc` with the ID returned by Wrangler (keep `"binding": "DB"`).

Apply all migrations (`0001_init.sql`, `0002_targets.sql`, `0003_settings.sql`):
```bash
npx wrangler d1 migrations apply down-monitor-db --remote
```

> **Note for public forks:** Edit `migrations/0002_targets.sql` and `src/config.ts` with your own default target URLs before migrating, or manage targets from the dashboard after deploy.

### 4. Create an External Heartbeat Check
1. Sign up free at [healthchecks.io](https://healthchecks.io).
2. Create a check with **Period: 2 minutes** and **Grace time: 5 minutes** (email notification enabled).
3. Copy the **Ping URL** for `HEARTBEAT_URL`.

### 5. Set Up Cloudflare Access (Zero Trust)
1. Go to **Cloudflare Dashboard → Zero Trust → Access controls → Applications → Create new application → Self-hosted**.
2. Set the hostname where you will host the dashboard (e.g. `monitor.example.com`).
3. Create an **Allow** policy limited to your email address (One-time PIN / email OTP).
4. Copy:
   - **Team domain** (`<your-team>.cloudflareaccess.com`) → `ACCESS_TEAM_DOMAIN` in `wrangler.jsonc`
   - **Application Audience (AUD) Tag** → `ACCESS_AUD` in `wrangler.jsonc`

### 6. Set Worker Secrets
```bash
npx wrangler secret put TG_BOT_TOKEN
npx wrangler secret put TG_CHAT_ID
npx wrangler secret put HEARTBEAT_URL
```
Never commit secrets to the repository.

### 7. Deploy
```bash
npm run deploy
```
Then attach your custom domain in **Workers & Pages → down-monitor → Domains → + Add Domain**. Optionally disable the `workers.dev` route so traffic only flows through your Access-protected domain.

---

## Local Development

1. Copy `.dev.vars.example` to `.dev.vars` (gitignored):
   ```env
   DEV_BYPASS_AUTH=true
   ```
   *(Never set `DEV_BYPASS_AUTH` in production.)*
2. Apply local D1 migrations:
   ```bash
   npm run db:migrate:local
   ```
3. Run typecheck and tests:
   ```bash
   npm run typecheck
   npm test
   ```
4. Start the local dev server with manual cron trigger support:
   ```bash
   npx wrangler dev --test-scheduled --port 8787
   ```
   - Dashboard: `http://127.0.0.1:8787/`
   - Trigger cron manually: `http://127.0.0.1:8787/__scheduled`
   - Status API: `http://127.0.0.1:8787/api/status`

---

## Verification Checklist
1. Visiting the dashboard without logging in redirects to Cloudflare Access OTP login.
2. Direct requests to `/api/status` or `/style.css` without a valid Access JWT are rejected.
3. Clicking **`[!] ALERT UJI`** sends a test message to your Telegram chat.
4. After 2–4 minutes, target cards populate and Healthchecks.io turns green.
5. Clicking **`[=] PENGATURAN`** allows adding, editing, toggling, and deleting targets without redeploying.

---

## Internationalization (i18n)

IsItDown includes a lightweight, zero-dependency i18n system under `public/locales/`.

**Built-in languages:**
- `id` — Bahasa Indonesia
- `ms` — Bahasa Melayu
- `en` — English
- `ar` — العربية (with full RTL layout support)
- `zh` — 中文 (简体)
- `ru` — Русский
- `fr` — Français
- `es` — Español

### Adding a New Language
1. Copy `public/locales/en.json` to `public/locales/<code>.json` (e.g. `ja.json`).
2. Translate the values (keep `{name}` placeholders intact).
3. Register the language in `public/locales/index.json`:
   ```json
   { "code": "ja", "label": "JA — 日本語", "dir": "ltr" }
   ```
4. Redeploy with `npm run deploy`.

---

## Security Reminder Before Pushing to a Public Repo
- `.dev.vars` is already in `.gitignore` — double-check with `git status` before pushing.
- Secrets (`TG_BOT_TOKEN`, `TG_CHAT_ID`, `HEARTBEAT_URL`) live only in Cloudflare Worker Secrets, never in this repo.
- If you want a completely generic public template, replace your personal `database_id`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, and default URLs in `wrangler.jsonc`, `src/config.ts`, and `migrations/0002_targets.sql` with placeholders before pushing.

---

<p align="center">
  Crafted with 10L of Coffee by <a href="https://yannottamm.my.id"><strong>YanNotTamm</strong></a>
</p>
