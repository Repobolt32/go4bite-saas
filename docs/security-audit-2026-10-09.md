# Security Audit — RestoLoop

**Date:** 2026-10-09
**Scope:** Full deep dive — secrets/config, auth, input validation, money flows, DB/RLS, dependencies. Static code review + live dynamic probes against local dev (test mode, no production writes, no live payments).
**Method:** Manual code-path verification of every lead (file:line evidence), local HTTP probes, live anon-key REST probes against the configured Supabase project (read-only), `npm audit`, git-history secret scan.
**Confidence labels:** CONFIRMED = verified in code/live probe; SUSPECTED = plausible but not fully proven.

## Severity Summary

| Severity | Count |
|----------|-------|
| CRITICAL | 1 |
| IMPORTANT | 7 |
| LOW | 12 |

---

## CRITICAL

### C1. Desktop installer ships the full `.env` (all server secrets) — CONFIRMED
- **Files:** `package.json:95-97` (`extraResources: .env`), `electron/main.js:28-32` (loads `process.resourcesPath/.env`), `electron/main.js:139-148` (parses and injects into child env)
- **Description:** The Electron/NSIS build copies the real `.env` — containing `SUPABASE_SERVICE_ROLE_KEY`/`SUPABASE_SECRET_KEY` (219-char keys verified present), `JWT_SECRET`, `ADMIN_PASSWORD`, `SUPABASE_DB_PASSWORD`, `SUPABASE_ACCESS_TOKEN`, and `CENTRAL_SUPABASE_SERVICE_ROLE_KEY` — as plaintext `extraResources` in the distributed installer.
- **Exploit:** Extract the NSIS installer (or read `resources/.env` on any machine that installed it) → full takeover of the restaurant DB (service role bypasses RLS), forged admin JWTs (`JWT_SECRET`), admin login (`ADMIN_PASSWORD`), and — via the **central** service-role key — compromise of the platform-wide license database affecting all tenants.
- **Remediation:** Stop shipping `.env`. Ship only `NEXT_PUBLIC_*` values; have the owner supply secrets at first run (or read them from the server they point at). Rotate `JWT_SECRET`, `ADMIN_PASSWORD`, both Supabase service keys, and the central key **if any installer was ever distributed**.
- **Category:** Breach + money + system

---

## IMPORTANT

### I1. COD orders are instantly confirmed on a public, captcha-less endpoint — CONFIRMED
- **File:** `src/app/actions/orderActions.ts:307-309` (`payment_method === 'cod' → order_status: 'confirmed'`), rate limit `:157` (10/min per phone)
- **Exploit:** Anyone can place COD orders with arbitrary victim phone numbers/addresses; the limit is trivially bypassed by rotating phone numbers. The restaurant prepares food and dispatches a rider with no payment. Stale confirmed orders are auto-cancelled after the reject window (`20260919000005_auto_cancel_stale_orders.sql`), but the window is enough to cause real loss during business hours; phone-number harassment also works.
- **Remediation:** Per-phone lifetime COD cap, CAPTCHA on checkout, require verified phone (OTP) before COD, and an owner toggle for COD.

### I2. Rate limiting is in-memory per serverless instance — CONFIRMED
- **File:** `src/lib/rateLimit.ts:40-56` (documented limitation)
- **Exploit:** On Vercel, each warm instance has its own Map — distributed brute force against `login`/`loginRider` and order spam far exceed the nominal 5/min and 10/min caps.
- **Remediation:** Upstash/Redis (or DB-backed) limiter; keep the in-memory one as a fallback only.

### I3. `/admin/orders` server page has no session check — CONFIRMED
- **File:** `src/app/admin/orders/page.tsx:10-42` — queries via `supabaseAdmin` with no `verifyAdminSession`, unlike `settings/page.tsx:15` and `offers/page.tsx:8`. Protected only by `src/proxy.ts` (matcher `/admin/:path*`, verified live: no cookie → 307 redirect).
- **Exploit:** Defense-in-depth failure — any future proxy matcher regression, E2E-flag misconfiguration, or framework routing change immediately exposes the last 50 orders (names, phones, addresses, amounts) with no second gate.
- **Remediation:** Add `verifyAdminSession()` (redirect on failure) to the page, matching sibling pages.

### I4. npm audit: 1 critical, 18 high, 15 moderate — CONFIRMED
- `@capacitor/android` 6.0.0–6.2.1 **CRITICAL** (GHSA-rvm3-566m-v7fv): remote content loadable at app origin — directly affects the rider APK session token.
- `next` 16.3.7 (installed) in range of a **high** advisory (`use cache` Draft Mode content leak); `electron` 42.x sandbox-inheritance high; remaining highs are mostly build-chain (`braces`, `micromatch`, `fast-glob`, `js-yaml`, `axios`, `undici`, …).
- **Remediation:** `npm audit fix`; upgrade `@capacitor/android` ≥6.2.2, `next` to >16.3.7, `electron` to the patched 42.x. Verify the rider APK after the Capacitor bump.

### I5. `updateRefundStatus` marks orders refunded without any provider call — CONFIRMED
- **File:** `src/app/actions/orderActions.ts:909-947` — admin-gated; flips `paid → refunded` purely in DB.
- **Exploit:** A compromised/rogue admin session (or simple operator error) records money as returned while Razorpay still holds it; the customer never gets a refund but the books say otherwise. Reconciliation cron can detect the divergence — **but see I6** (crons currently fail closed because `CRON_SECRET` is unset in env files).
- **Remediation:** Perform the refund through the Razorpay API from this path, or require a provider refund-id input; ensure reconcile cron actually runs.

### I6. `CRON_SECRET` unset in `.env`/`.env.local` → auto-refund, reconcile, stuck-order crons are dead — CONFIRMED (local)
- **Files:** `src/app/api/cron/recover-refunds/route.ts:4-7`, `reconcile-payments/route.ts:6-9`, `complete-stuck-orders/route.ts:5-8` — all fail closed when unset (verified live: 401).
- **Impact:** Customers owed refunds (`requires_refund`) are never auto-refunded and payment divergences are never swept. This is fail-**closed** for security (good) but silently breaks money-return flows — verify the production/Vercel cron config immediately.
- **Remediation:** Set a long random `CRON_SECRET` in prod, wire Vercel cron headers, switch comparison to `timingSafeEqual`.

### I7. Broad default `GRANT SELECT` to anon/authenticated — defense rests on RLS alone — CONFIRMED
- **Files:** `supabase/migrations/20260918000002_fix_role_grants.sql:3-6` (+ default privileges). Live anon probe: `orders`/`riders`/`rider_locations` → 401 (revoked); `customers`, `owner_credentials`, `restaurant_payment_settings` → HTTP 200 with **0 rows** (RLS blocks, grant allows); `restaurants`/`app_settings`/`menu_items` → readable by design.
- **Exploit:** Any future migration that forgets a policy (or a `SECURITY DEFINER` slip) instantly exposes PII/credentials — there is no second layer on most tables.
- **Remediation:** Revoke the blanket grant; grant per-table minimums to `anon`/`authenticated`; add a regression test asserting the exposure matrix.

---

## LOW

| ID | Finding | Evidence | Note |
|----|---------|----------|------|
| L1 | License check fails **open** on exception | `orderActions.ts:148-156` (closed only if `LICENSE_FAIL_MODE=closed`) | Ordering continues when the license service is unreachable — intentional, tune for prod. |
| L2 | Cron secret compared with `===` (not timing-safe) | `recover-refunds/route.ts:8`, siblings | Minor; fix alongside I6. |
| L3 | `verifyPaymentSignature` has no rate limit | `orderActions.ts:541` | HMAC not brute-forceable; each call does a DB lookup — small DoS surface. |
| L4 | Webhook has no event-id dedupe ledger | `webhook/razorpay/route.ts` | Acceptable: signature + provider-truth capture check + status-guarded updates make replays idempotent. |
| L5 | `refreshRiderToken` skips the DB epoch check | `auth.ts:112-127` | Benign — the stale `token_version` is copied into the new token, so `verifyRiderToken` still rejects it. Cleanup only. |
| L6 | Customer session minted from unverified phone (no OTP) | `orderActions.ts:301,345-352` | IDOR impact is limited: `cancelOrder`, `getOrderById`, `getOrdersByPhone`, `getRiderLocationForOrder`, `sendHelpMessage` all require `orderIds` cookie membership + phone match (`trackActions.ts:12,72,97`, `orderActions.ts:736,865`). Verified by code and live redirect probes. Accepted design; OTP would close residual spoofing. |
| L7 | Dish-image upload trusts client extension, no magic-byte check | `adminActions.ts:445-455` | Whitelist + 10 MB cap present; storage bucket is public-read but service-role-only write. |
| L8 | Raw `error.message` returned to clients | e.g. `riderManagementActions.ts`, `onboardingActions.ts:55,64` | Info disclosure to unauthenticated/authenticated callers. |
| L9 | `setupGate` length check before `timingSafeEqual` | `setupGate.ts:16` | Token-length oracle; setup is non-prod-only (`NODE_ENV!==production && !VERCEL`). |
| L10 | CSP weaknesses: rider pages always `unsafe-eval`; main CSP `script-src 'unsafe-inline'`, broad `img-src https:` | `next.config.ts:116-187` | Prod vs dev split verified; hardening opportunity (nonces/hashes). |
| L11 | `createRider`: phone not validated, password floor = 4 chars | `riderManagementActions.ts:33` | Login is rate-limited (5/min); tighten policy. |
| L12 | Public `restaurants` row exposes plan/licensing terms (`plan_id`, `plan_expiry`, `overage_rate`, `included_orders`) to anon | live anon REST probe, 1 row; policy `20260918000000_license_table.sql:10-12` | PII-free but business intel; trim columns if undesired. Realtime publication still lists `orders`/`riders` (latent — RLS currently returns nothing). |

---

## Verified Secure (probed or code-proven — no action needed)

- **No secrets in git history**; `.env*` untracked; `.env.example` is placeholders only; real env has no placeholder defaults; critical secrets are 36–219 chars.
- **No service-role keys in client code** (grep: zero hits outside server actions/API/admin server pages).
- **Proxy auth matrix (live):** no cookie → 307; forged signature → 307; rider-claim JWT → 307; valid admin JWT → 200. E2E bypass requires `E2E_MODE=true` + `E2E_ALLOWED=true` + non-prod; production + E2E → 500 hard stop (`proxy.ts:23-34`).
- **Payment integrity:** server-side price recomputation + DB RPC total guard (`create_order_with_items`, `order_total_guard`); webhook HMAC on raw body (`route.ts:41`); checkout signature + **provider-truth capture check with exact-paise comparison** (`paymentVerify.ts:25-52`); guarded status updates + auto-cancel revive/`requires_refund` race handling (`orderActions.ts:603-684`); refund claim is atomic (`ownerActions.ts:1342`); settlement uses advisory locks.
- **Money endpoints (live):** webhook without/fake signature → 500 (fail closed on credential resolution); cron without secret → 401; rider location without auth → 401.
- **RLS (live anon REST):** orders/riders/rider_locations → 401; customers/owner_credentials/payment_settings → 0 rows; only menu/restaurants/app_settings/active offers readable by design.
- **Admin login:** bcrypt owner-hash precedence over env password, timing-safe compare, 5/min rate limit, fail-loud on missing `JWT_SECRET` (`authActions.ts:24-96`).
- No `dangerouslySetInnerHTML`/`eval`/command-injection sinks; no open redirects; no user-controlled fetch URLs (onboarding URL is `https:`-validated, setup-token + non-prod gated).

## Recommended Fix Order
1. **C1** — remove `.env` from installer; rotate keys if distributed.
2. **I6** — confirm/set `CRON_SECRET` in production (money owed to customers depends on it).
3. **I4** — `npm audit fix` + upgrade Capacitor/Next/Electron.
4. **I1** — COD hardening (OTP/CAPTCHA/caps).
5. **I5 + I3 + I7** — refund provider-call, orders-page guard, grant lockdown.
6. **I2** — shared-store rate limiter.

## Remediation status (2026-10-09 follow-up)

| ID | Status | Notes |
|----|--------|-------|
| I6 / SEC-1 | **Done** | `CRON_SECRET` set in local envs; `src/lib/cronAuth.ts` timing-safe compare; all 3 cron routes fail closed if secret unset. |
| SEC-2 | **Closed — declined** | Local `JWT_SECRET` + `ADMIN_PASSWORD` rotated earlier in session; owner declined Supabase service-role / DB / central-key rotation. Dashboard procedure kept in `docs/DEPLOY-CHECKLIST.md` for later. |
| SEC-3 | **Done** | Rider password floor 4→8 in `createRider` / `resetRiderPassword` + admin UI. |
| SEC-4 | **Done** | `verifyAdminSession` guard on `/admin/orders` page (matches settings/offers). |
| C1 | **Fixed (2026-10-09)** | SEC-7 rework: `extraResources .env` removed from `package.json`; `electron/main.js` no longer reads `process.resourcesPath/.env` — dev loads the project `.env`, packaged builds load owner-supplied `env.json` from `app.getPath('userData')`. Verified: `release/` contains no `.env` (asar + resources scanned); guard tests added in `electron-env-exclusion.test.ts`. |

*Audit performed by automated agent review; dynamic probes were read-only except forged-JWT session tests against local dev. No production data was modified.*
