# Per-Restaurant Deploy Checklist — HISTORICAL

> **LEGACY (clone-per-restaurant).** This checklist describes the old
> one-Supabase-project-per-restaurant flow. The multi-tenant SaaS target is one
> shared database with path slugs (`/<slug>`) and `provision_tenant`; see
> `AGENTS.md` and `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md`.
> Do not use this checklist for new SaaS deployments.

## Onboarding pipeline (fast path — spec: docs/superpowers/specs/2026-10-02-five-minute-onboarding.md)

1. Create Supabase project + `npx supabase db push` (schema must exist before the form).
2. Template repo: set `SETUP_TOKEN` in `.env`, `npm run dev`, open `/setup`, fill the form → Create.
3. `npm run clone -- <slug>` → `../go4bite-<slug>` (renames + `.env` + install + verify).
4. Deploy clone to Vercel; smoke-test COD order; hand over links.
Manual fallback: `docs/clone-config.sql` + hand-editing `.env` still work.

1. Copy template repo → new git repo per restaurant.
2. Create per-restaurant Supabase project → run `supabase db reset` (which runs `supabase/seed.sql` for starter menu items) or apply migrations and run `supabase/seed.sql` manually. Create `.env.local` from `.env.example` with restaurant values.
3. Set env vars in Vercel: `NEXT_PUBLIC_RESTO_NAME/CITY/PHONE/LAT/LNG/ID`, `NEXT_PUBLIC_ALLOWED_ORIGINS`, Supabase creds, `ADMIN_PASSWORD`, `JWT_SECRET`.
4. Deploy → place a COD test order end-to-end (menu → checkout → tracker).
5. (Later) Create restaurant's Razorpay account → paste keys in Admin → Settings → Payments (or set Razorpay env vars as fallback) → verify a ₹1 test payment lands.
6. Register the restaurant in the CENTRAL license Supabase: row in `restaurants` (`restaurant_id`, `plan_expiry`, `active=true`). Note: `src/lib/license.ts` queries the central license DB via `NEXT_PUBLIC_LICENSE_URL`; any row in the clone's local DB is for local foreign keys only.
7. Rider APK: set `CAPACITOR_APP_ID` + `CAPACITOR_SERVER_URL` → `npm run cap:sync` → build APK.
8. License drill: set `active=false` in central table → verify admin login blocked and customer lock screen appears → set back `true`.

## Rider APK (per clone)
1. Clone must have `.env` with `CAPACITOR_SERVER_URL=https://<deploy>` (written by `npm run clone` if deployUrl was supplied — otherwise set it now).
2. `npm run build && npm run cap:sync`
3. `cd android && ./gradlew assembleRelease` (Windows: `.\gradlew.bat`)
4. Verify label: aapt dump badging → `<Restaurant> Rider`; package stays `com.resto.rider` (spec D5).
5. Sideload to the rider's phone; uninstall/reinstall if a previous restaurant's APK used the same package id.

The APK is optional. Riders can use the browser at `/rider/login` on any phone; it
supports the full delivery flow (offers, pickup OTP, delivery OTP, earnings). Push
notifications are the only APK advantage. To enable them:

1. Create a Firebase project and add an Android app with package `com.resto.rider`.
2. Download `google-services.json` into `android/app/` (never commit it).
3. Set `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` in the clone's env
   (and Vercel) for server-side sends.
4. Build the APK; browser-only riders receive no background push, so the admin
   should keep the rider dashboard open or call the rider for new offers.

## Local development

- `supabase init && supabase start` (Docker Desktop required) â†’ put local URL/keys in `.env.local`.
- License table can live in the same local Supabase during dev.
- Never commit real credentials; placeholders only.

## Secret rotation (first ship + any suspected leak)

Local app secrets (done in template 2026-10-09; re-do per clone if needed):

1. `JWT_SECRET=$(openssl rand -hex 24)` and a fresh `ADMIN_PASSWORD` (≥16 chars) in the clone's `.env` / `.env.local` (and Vercel env if deployed).
2. `CRON_SECRET=$(openssl rand -hex 32)` — required for auto-refund/reconcile/stuck-order cron routes.
   - `vercel.json` schedules `/api/cron/recover-refunds` every 10 minutes and `/api/cron/reconcile-payments` hourly. Vercel sends `Authorization: Bearer $CRON_SECRET` automatically; manual/self-hosted callers may still use `x-cron-secret`.
   - Every run upserts `public.cron_heartbeats` (`name`, `last_run_at`, `last_status`, `last_detail`). Verify the scheduler is alive with:
     `select name, last_run_at, last_status from public.cron_heartbeats order by name;`
     A stale `last_run_at` means the scheduler is disabled or `CRON_SECRET` does not match Vercel's env.
   - Run `npm run verify:scheduler` after any `vercel.json`/cron-route change.
3. Existing admin/rider/customer cookies die on `JWT_SECRET` change — re-login. Owner bcrypt hash in `owner_credentials` (if set via Settings) still wins over env `ADMIN_PASSWORD`.

Supabase dashboard (per restaurant project — **you** do this in the UI):

1. Project Settings → API → rotate **service_role** key (and legacy `anon` if policy requires); update `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` in `.env` + Vercel.
2. Project Settings → Database → rotate **DB password**; update `SUPABASE_DB_PASSWORD` if used (onboarding/Electron paths).
3. If `CENTRAL_SUPABASE_SERVICE_ROLE_KEY` is set: rotate in the **central** license project and update every clone that holds it.
4. Razorpay: Dashboard → Settings → API Keys → Generate new; update Admin → Settings → Payments (preferred) or `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET`.

**Electron installer (SEC-7 / audit C1 — reworked 2026-10-09):** the installer no longer bundles `.env`. A packaged app reads owner-supplied JSON from `%APPDATA%/Resto Dashboard/env.json` (keys: any env var — `SUPABASE_SECRET_KEY`, `JWT_SECRET`, `NEXT_PUBLIC_RESTO_NAME`, `ELECTRON_SERVER_URL`, etc.) for the window title, tray, and the local standalone server. Ship/installer-verified: `release/` contains no `.env`.


## Per-Restaurant Clone Checklist (before restaurant #N goes live)

### Identity
- [ ] Set all `NEXT_PUBLIC_RESTO_*` + `RESTO_LAT/LNG` envs from the clone intake sheet
- [ ] Rename `android/app/src/main/res/values/strings.xml` â†’ `app_name` to "<RESTO-NAME> Rider" BEFORE building the APK (per-APK rename; the repo default stays "Resto Rider" â€” do not commit per-restaurant values)
- [ ] Electron builder identity lives in `package.json` â†’ `build.appId` (`com.Resto.dashboard`) + `build.productName` (`Resto Dashboard`): edit per-clone at build time, same rule â€” do not commit per-restaurant values
- [ ] Build + install the APK; confirm the app label and login screen show the restaurant name

### Pricing
- [ ] Set `DELIVERY_FEE_UPTO_2KM/3KM/5KM`, `AFTER_5KM_BASE`, `AFTER_5KM_PER_KM`, `DEAD_MILES_PER_KM`, `BONUS_6_ORDERS`, `BONUS_10_ORDERS` envs (defaults live in `src/lib/pricing.ts`; unset = current standard fees)
- [ ] Subscription is flat â‚¹999/month, manual renewal â€” no trial, no auto-billing. Record the renewal date in the tracker.
- Delivery fees are admin-tunable at runtime under **Admin → Settings → Delivery & fees** (5 slabs incl. after-5 base/per-km). The `DELIVERY_FEE_*` envs stay as boot-strap fallbacks: unset env = DB defaults (30/35/45 + 15/7), DB row wins after first save. Hours are set on the same tab — `open_time`/`close_time` blank = always open; set values gate checkout server-side.
### Owner order alerts (2026-10-31)
- Decision: trials require the Resto desktop app (Electron) for order alerts.
- Browser-only admins must keep the dashboard tab open; the bell polls every 15 s.
- Web push / email for owners is deferred to a separate spec (rider push exists, owner push does not).
- Owner delivery override exists for the stale-GPS corner case: **Dispatched card → Override → reason ≥ 3 chars** — the rider is credited once and the audit triple (`delivery_override_at/reason/by`) lands on the order. Use only when the rider is genuinely at the door; normal path stays rider-tap Delivered (server enforces ≤ 0.2 km from the delivery pin).
- Pickup handover: the **rider app shows the code**; the **owner types it into the order-card panel to verify**. Codes are hashed in DB (`otp_code`) + AES-GCM sealed copy (`otp_code_enc`); 3 wrong owner attempts lock the panel for a few minutes.

### Payments
- [ ] COD test order end-to-end on the live deployment (day-one requirement)
- [ ] If online payments: complete ONE â‚¹1 Razorpay test transaction before enabling online pay for real orders

### License
- [ ] Restaurant row exists in the central license DB with `plan_expiry` + `active`
- [ ] Run the lock/unlock drill (docs/superpowers/drills/) and record the report link
- [ ] Know the failure mode: the license layer fails **open** when the central DB is unreachable (`getLicenseState` never throws), so a central outage never blocks orders. `LICENSE_FAIL_MODE=closed` is currently a no-op (S14) — do not rely on it. A fail-open verdict is re-checked after 60s; active/grace cache for 6h (`LICENSE_CACHE_TTL_MS` overrides the TTL).

### Tracker columns (operator sheet â€” one row per restaurant)
- [ ] page link | owner dashboard link | expiry date | payment status | owner phone | online-payments pending (Y/N)

## Plan / Quota (central license DB)

- One time: run `docs/central-license-plan-fields.sql` on the CENTRAL license Supabase project.
- Plan change (manual, owner-side): `UPDATE public.restaurants SET plan_id='growth', included_orders=1000, overage_rate=2.50, price_locked=false WHERE restaurant_id='<NEXT_PUBLIC_RESTO_ID>';` — visible on next dashboard load. Mid-month changes take effect immediately: usage is recomputed against the new `included_orders` each fetch, so credit accrual stops at swap time (credit-system.md Rule 5).
- NEVER add quota checks to order placement — overage is billing-only (see `credit-system.md`).
