# Deployment

Practical guide for the go4bite template: Next.js on Vercel, Supabase for
Postgres/Storage, and two schedulers (Vercel Cron plus database `pg_cron`). Values
below are placeholders; never commit real credentials.

## Prerequisites and topology

| Component | Role |
|-----------|------|
| Vercel | Hosts the Next.js app and four daily HTTP crons. Region is fixed to `bom1` by [`vercel.json`](../vercel.json). |
| Supabase project | Postgres 17 ([`supabase/config.toml`](../supabase/config.toml)), Storage bucket, RLS, and `pg_cron` jobs. |
| Central license Supabase | Project read by [`src/lib/license.ts`](../src/lib/license.ts); required in production unless licensing is explicitly disabled. |
| Razorpay | Optional online payments; keys can live in env or in Admin -> Settings -> Payments. |
| Capacitor / Electron | Optional rider APK and owner desktop shell, both pointing at the deployed origin. |

- Node.js 22 (the CI [`quality` job](../.github/workflows/ci.yml) uses it), Supabase
  CLI, and a database password for migration work.
- A Vercel project linked to the clone's Git repository.
- `.env.example` is a reference, not a file to copy wholesale; set values per environment.

## Environment variables

`NEXT_PUBLIC_*` values are inlined into the browser bundle at **build time**, so
rotating one requires a new build. Server secrets must never use the
`NEXT_PUBLIC_` prefix. See [`.env.example`](../.env.example).

### Core (required)

| Variable | Scope | Notes |
|----------|-------|-------|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public | Project URL `https://<PROJECT-REF>.supabase.co` and preferred API key; legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY` is a fallback. |
| `SUPABASE_SECRET_KEY` | Server only | Service-role-equivalent key; legacy `SUPABASE_SERVICE_ROLE_KEY` is a fallback. Bypasses RLS. |
| `ADMIN_PASSWORD` | Server only | Initial owner login; a persisted `owner_credentials` hash supersedes it after a password change. |
| `JWT_SECRET` | Server only | Signs admin/rider/customer sessions; changing it invalidates sessions. |
| `CRON_SECRET` | Server only | Shared secret for `/api/cron/*`. Missing means 503 and degraded health. |
| `NEXT_PUBLIC_RESTO_ID` | Public | Tenant id; must match `restaurants.restaurant_id`. |
| `NEXT_PUBLIC_RESTO_NAME`, `NEXT_PUBLIC_RESTO_CITY`, `NEXT_PUBLIC_RESTO_PHONE` | Public | Branding; phone is E.164 and appears on legal pages. |
| `NEXT_PUBLIC_RESTO_LAT`, `NEXT_PUBLIC_RESTO_LNG` | Public | Required by checkout validation; must match `app_settings` coordinates. |
| `NEXT_PUBLIC_ALLOWED_ORIGINS` | Public | Exact comma-separated deploy origins; narrows production Server Actions, CSP, and rider CORS in [`next.config.ts`](../next.config.ts). |
| `NEXT_PUBLIC_APP_BUILD_ID` | Public | Build identifier such as a Git SHA; served by `/api/version` for stale-bundle detection. |

### Conditional and operational

| Variable | Scope | Requirement |
|----------|-------|-------------|
| `NEXT_PUBLIC_LICENSE_URL`, `NEXT_PUBLIC_LICENSE_ANON_KEY` | Public | Required in production unless `LICENSE_ALLOW_UNCONFIGURED=true`. |
| `LICENSE_ALLOW_UNCONFIGURED` | Server only | `true` opts out of licensing; otherwise unconfigured production fails closed. |
| `LICENSE_CACHE_TTL_MS`, `LICENSE_FAIL_OPEN_MAX_MS` | Server only | Cache override (default 6h) and fail-open budget override (default 6h). |
| `NEXT_PUBLIC_RAZORPAY_KEY_ID`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `NEXT_PUBLIC_ENABLE_COD` | Public/Server | Optional payments; dashboard credentials win over env; COD needs `NEXT_PUBLIC_ENABLE_COD=true`. |
| `GOOGLE_MAPS_API_KEY`, `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Server/Public | Optional; server key for Routes, browser key for Maps JS. |
| `TRUST_PROXY` | Server only | For off-Vercel deployments only, behind a proxy that overwrites `x-real-ip` or `cf-connecting-ip`. |
| `RETURN_FORCE_CLOSE_MINUTES` | Server only | Retired in S2-07. The return SLA is fixed at 120 minutes; the sweep runs every minute. |
| `CAPACITOR_APP_ID`, `CAPACITOR_SERVER_URL`, `NEXT_PUBLIC_CAPACITOR_SERVER_URL` | Build/Public | Rider APK only; see [`capacitor.config.ts`](../capacitor.config.ts). |
| `ELECTRON_SERVER_URL` | Desktop only | Remote dashboard URL; packaged apps read owner-supplied `env.json` (see [`electron/main.js`](../electron/main.js)). |
| `VAPID_*`, `FCM_*`, `NEXT_PUBLIC_NATIVE_PUSH_ENABLED` | Server/Public | Optional rider push notifications. Set `NEXT_PUBLIC_NATIVE_PUSH_ENABLED=true` and `FCM_*` on the **hosted Vercel build** (the APK loads the hosted app, so `NEXT_PUBLIC_*` is inlined there, not in the APK). |
| `RECOVERY_*`, `WHATSAPP_OTP_*` | Server only | Verified WhatsApp order recovery; **off by default**. See [Verified order recovery](#verified-order-recovery-off-by-default). |
| `SUPABASE_DB_*`, `SUPABASE_ACCESS_TOKEN`, `CLONE_*`, `SETUP_TOKEN`, `GEMINI_API_KEY` | Tooling/Server | Migration, cloning, and local `/setup` onboarding; keep `/setup` disabled in production. |
| `E2E_MODE`, `E2E_ALLOWED`, `E2E_VERIFICATION_SECRET` | Test only | Never set in a production environment. |

### Verified order recovery (off by default)

WhatsApp order recovery stays dark until `RECOVERY_OTP_ENABLED=true`. Enable it only when all
three preconditions hold: Meta has approved an Authentication category template
(`WHATSAPP_OTP_TEMPLATE_NAME`), `RECOVERY_OTP_SECRET` is a deployment-unique secret of 32+
characters (never the JWT, pickup-code, or delivery-code secret), and a real-phone staging pass
has succeeded. Every `RECOVERY_*` and `WHATSAPP_OTP_*` variable is server-only, with defaults
and trade-offs documented in
[WHATSAPP-SETUP.md §6](WHATSAPP-SETUP.md#6-verified-order-recovery-whatsapp-otp).

The `recovery_otps` migration is additive and restaurant-neutral; it is registered in the
[legacy apply list](../scripts/apply_migrations.mjs) after
`20261213000000_customer_unreachable.sql` and replays through `npm run db:types`. Rollback is
`RECOVERY_OTP_ENABLED=false` plus a redeploy — no database reversal.

## Supabase setup

1. Create the project and note `<PROJECT-REF>` and the database password; keep the
   hosted Postgres major version aligned with `major_version = 17` in
   [`supabase/config.toml`](../supabase/config.toml).
2. Run `npx supabase link --project-ref <PROJECT-REF>`, then `npx supabase db push`; migrations are canonical and forward-only, so never edit an applied one.
3. Seed generic categories/items from [`supabase/seed.sql`](../supabase/seed.sql) via `supabase db reset` locally, or manually in the hosted SQL editor.
4. Apply per-clone data with [`docs/clone-config.sql`](clone-config.sql): coordinates
   (`app_settings.id = '1'`), delivery settings (`app_settings.id = 'global'`), the local
   `restaurants` row, the `orders.restaurant_id` backfill, and owner defaults; this is
   manual configuration, so replace every placeholder per clone.
5. Storage: [`20260912010000_create_dish_images_bucket.sql`](../supabase/migrations/20260912010000_create_dish_images_bucket.sql)
   creates the public-read `dish-images` bucket; uploads use the service-role key
   server-side, so disallow anonymous direct writes.
6. Licensing: register the clone in the **central** license project
   (`restaurants.restaurant_id = <RESTO-ID>`, `active`, `plan_expiry`); the local row is
   for foreign keys only. Plan columns come from
   [`docs/central-license-plan-fields.sql`](central-license-plan-fields.sql).
7. Verify RLS and server-only key use; e.g.
   [`20261023000003_cron_heartbeats.sql`](../supabase/migrations/20261023000003_cron_heartbeats.sql)
   grants `cron_heartbeats` only to `service_role`.
8. Prefer `supabase db push`. [`scripts/apply_migrations.mjs`](../scripts/apply_migrations.mjs)
   is a legacy fixed-list path with a seeded coordinate row; it can miss newer migrations.

## Vercel deploy

1. Import the clone repository as a Next.js project. Build with `npm run build` on
   Node 22; Vercel uses the default output unless `NEXT_OUTPUT=standalone` for Electron.
2. Add required/conditional variables to **Production** (and Preview if used); rebuild after any `NEXT_PUBLIC_*` change.
3. Keep `bom1` in [`vercel.json`](../vercel.json) unless the clone's Supabase project is
   closer to another region.
4. Set `NEXT_PUBLIC_ALLOWED_ORIGINS` to exact origin(s), including
   `https://<DEPLOY-DOMAIN>`. Server Actions also accept Vercel's production URL, but CSP
   origins and rider CORS read only this list; add preview URLs or they will be blocked.
5. Keep `.env*` out of the repository/build. CI runs lint, static gates, unit tests,
   build, and [`scripts/scan-build-secrets.mjs`](../scripts/scan-build-secrets.mjs).
6. For optional clients, set `CAPACITOR_SERVER_URL` and rebuild the APK; set `ELECTRON_SERVER_URL` and rebuild the desktop app. Vercel does not build these. Because the Capacitor APK loads the hosted origin remotely (`CAPACITOR_SERVER_URL`), native push requires **both**: `android/app/google-services.json` present during the APK build, and `NEXT_PUBLIC_NATIVE_PUSH_ENABLED=true` (plus `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`) set in the **hosted Vercel build** (redeploy Vercel after enabling `NEXT_PUBLIC_NATIVE_PUSH_ENABLED`).

## Crons

Vercel schedules four **daily** GET routes plus the **minute-granularity**
returns sweep, all in `bom1`:

| Route | Schedule | Purpose |
|-------|----------|---------|
| `/api/cron/recover-refunds` | `0 0 * * *` | Recover stuck refunds and revert inconsistent states. |
| `/api/cron/reconcile-payments` | `0 1 * * *` | Compare recent orders with Razorpay truth; confirm or flag divergence. |
| `/api/cron/returns-sla` | `* * * * *` | Auto-close returns after 120 minutes. A handed-back return resolves as `returned`; an unconfirmed one force-closes. No penalty is applied. |
| `/api/cron/reconcile-webhook-events` | `0 3 * * *` | Replay stale webhook events from the ledger. |

`/api/cron/complete-stuck-orders` exists as a route but is **not** in `vercel.json`.
[`20260922000000_schedule_complete_stuck_orders.sql`](../supabase/migrations/20260922000000_schedule_complete_stuck_orders.sql)
registered `complete-stuck-orders` in `pg_cron` every 15 minutes;
[`20261213000003_m7_rpc_tenantization.sql`](../supabase/migrations/20261213000003_m7_rpc_tenantization.sql)
re-registers the same job so it loops active tenants and calls
`public.auto_complete_stuck_orders(p_restaurant_id)` once per tenant. The route does
the same enumeration for manual or self-hosted use. This keeps the 2-hour sweep at
15-minute granularity without a sub-daily Vercel cron. Other `pg_cron` jobs:
`auto-reject-expired-orders`, `purge-old-rider-locations`.

Cron authentication and heartbeats:

- Vercel Cron sends `Authorization: Bearer $CRON_SECRET`; manual callers may send
  `x-cron-secret` (see [`src/lib/cronAuth.ts`](../src/lib/cronAuth.ts)).
- Missing `CRON_SECRET` returns **503** and degrades `/api/health`; a wrong secret is **401**.
- Runs upsert `public.cron_heartbeats` via [`src/lib/cronHeartbeat.ts`](../src/lib/cronHeartbeat.ts);
  write failures are logged but never change the cron response.
- `recover-refunds` and `reconcile-payments` return `200` with `skipped:
  razorpay-not-configured` when Razorpay is absent, and record a `skipped` heartbeat.

Vercel plan limits, from the [cron usage and pricing page](https://vercel.com/docs/cron-jobs/usage-and-pricing)
(last updated 2026-07-15):

| Plan | Cron jobs per project | Minimum interval | Scheduling precision |
|------|-----------------------|------------------|----------------------|
| Hobby | 100 | Once per day | Per-hour (±59 minutes) |
| Pro / Enterprise | 100 | Once per minute | Per-minute |

Hobby expressions that run more than once per day fail at deployment. The four daily
Vercel crons fit Hobby; sub-daily Vercel crons require Pro. `pg_cron` jobs are
database-side and not subject to Vercel plan limits.

Run `npm run verify:scheduler` after changing `vercel.json` or a cron route. It checks
the three refund/payment/webhook entries, schedules, route files, `checkCronAuth`,
heartbeat calls, and Bearer support. It does not assert `returns-sla`, so inspect
`vercel.json` directly as well.

## Health checks and monitoring

| Check | Expected | Meaning |
|-------|----------|---------|
| `GET /api/health` | `200 {"status":"ok"}` / `503 {"status":"degraded"}` | 503 means `CRON_SECRET` is unset, or production is off-Vercel without a trusted IP source. |
| `GET /api/version` | `{"buildId":"..."}` | Build id from `NEXT_PUBLIC_APP_BUILD_ID`; `"unversioned"` when unset. |
| `cron_heartbeats` | Recent rows with `last_status` | Detects a disabled or misconfigured scheduler. |
| `npm run verify:scheduler` | Exit 0 | Scheduler wiring static check. |
| CI `quality` | Green | Lint, static gates, unit tests, build, secret scan. |

`/api/health` is a configuration readiness check, not a database/provider probe. It
reports `checks.cron` and `checks.ipBuckets` from
[`src/app/api/health/route.ts`](../src/app/api/health/route.ts); the IP check comes from
[`src/lib/clientIp.ts`](../src/lib/clientIp.ts). Alert on non-200 responses and stale
`last_run_at` values.

License behavior is separate (see [`src/lib/license.ts`](../src/lib/license.ts)): active
until `plan_expiry`, then 3 days of grace, then locked. If the central service is
unreachable, orders fail open for up to 6 hours, then lock until it responds. Cached
active/grace states last 6 hours; fail-open is rechecked after 60 seconds. Unconfigured
production is locked unless `LICENSE_ALLOW_UNCONFIGURED=true`.

For a stale bundle, compare the client's bundled build id with `/api/version`; a mismatch
means the browser runs an older deployment and should reload. A rollback changes that id.

## Rollback and recovery

- **Application:** promote the previous deployment in Vercel. Environment changes are
  not retroactive, so redeploy after editing. Rollback restores the older build id
  (when set), so stale clients refresh naturally.
- **Database:** migrations are forward-only and `supabase db push` has no down
  migrations. Take a Supabase backup/snapshot before a risky push; restore from that
  snapshot or ship a corrective migration. Never edit an applied migration.
- **Crons:** check Vercel cron logs and `select jobname, schedule, active from cron.job;`.
  The `pg_cron` migration uses a `DO` guard so re-runs do not duplicate
  `complete-stuck-orders`. Invoke a route manually with `x-cron-secret`, then confirm
  its heartbeat row changed.
- **Order recovery:** set `RECOVERY_OTP_ENABLED=false` and redeploy. The additive
  `recovery_otps` table and RPCs stay in place, outstanding codes expire at
  `RECOVERY_OTP_TTL_SECONDS`, and phone-verified sessions end at `RECOVERY_SESSION_TTL_SECONDS`.
  No migration reversal or data cleanup is required.
- **Secrets:** `JWT_SECRET` rotation logs out admin, rider, and customer sessions;
  `ADMIN_PASSWORD` rotates only when no persisted owner hash exists; service-role key
  rotation requires a Vercel env update and redeploy; a `CRON_SECRET` change must match
  what Vercel injects. Razorpay settings saved in the dashboard take precedence over env.
- **Money state:** prefer reconciliation (`reconcile-payments`, `recover-refunds`) over
  manual edits to payment or order state. If a license row is wrong, fix the central row
  rather than disabling checks in code.

## Security checklist

- [ ] No secret appears in a `NEXT_PUBLIC_*` variable or in Git.
- [ ] `npm run verify:build-secrets` is clean for the production build.
- [ ] `NEXT_PUBLIC_ALLOWED_ORIGINS` lists exact origins; no wildcard.
- [ ] Service-role keys are server-only, RLS is enabled, and `cron_heartbeats` is not
  readable by `anon`.
- [ ] `CRON_SECRET` is long and random; cron routes return 503 when it is missing.
- [ ] `TRUST_PROXY` is set only when a trusted proxy overwrites `x-real-ip`/`cf-connecting-ip`.
- [ ] `E2E_MODE`, `E2E_ALLOWED`, and test secrets are absent from production.
- [ ] The central license row and local `restaurants` row match `NEXT_PUBLIC_RESTO_ID`.
- [ ] Rotate leaked keys immediately; `JWT_SECRET` rotation invalidates sessions.
