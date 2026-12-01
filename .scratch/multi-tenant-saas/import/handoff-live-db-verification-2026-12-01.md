# Handoff — Live Supabase Rebuild, Integration & E2E Verification (2026-12-01)

> **Status:** Code fixes, schema rebuild (`128/128` migrations), and type regeneration are complete locally (`master` at `805f126`, `import/source-common-wave2` at `3043cbb`, nothing pushed). Remaining integration/E2E failures are **environmental** (`.env` `GOOGLE_MAPS_API_KEY` returns `403 PERMISSION_DENIED` / `ApiNotActivatedMapError`, `.env` has `NEXT_PUBLIC_ENABLE_COD=false`, and central license DB env vars `NEXT_PUBLIC_LICENSE_URL` / `CENTRAL_SUPABASE_SERVICE_ROLE_KEY` are unset) plus `admin-totp.spec.ts` solo verification after fixing its `NEXT_PUBLIC_RESTO_ID` lookup.

---

## 1. Git & Working-Tree State

- **`master`:** `805f126` (`docs: record source import through 85e9e30 and post-import status`)
- **`import/source-common-wave2`:** `3043cbb` (`chore(import): wave 2 follow-up fixes, type regen, and tenant guards`)
- **Merge commit:** `b5b7dce` (`^1 = b0fbd99`, `^2 = 85e9e30`), `refs/replace` empty, `source` remote (`E:\desktop\go4bite\go4bite-code`) retained.
- **Uncommitted changes from this session (ready to review & commit):**
  - `M src/types/database.types.ts` — synced via `npm run db:types -- --db-url ...` against `bgwzvaprkorvfzxdigpj` (`1233` lines; removed 5 `pgcrypto` functions that live in `extensions` schema on hosted Supabase).
  - `M src/tests/integration/cod/owner-lifecycle.test.ts` — added `unstable_cache: (fn: unknown) => fn` to `next/cache` mock.
  - `M src/tests/integration/lifecycle/full-lifecycle.test.ts` — added `unstable_cache: (fn: unknown) => fn` to `next/cache` mock.
  - `M src/tests/integration/lifecycle/return-handback-otp.live.test.ts` — added `unstable_cache: (fn: unknown) => fn` to `next/cache` mock.
  - `M src/tests/integration/payments/payment-settings-live.test.ts` — added `unstable_cache: (fn: unknown) => fn` to `next/cache` mock.
  - `M src/tests/integration/perf-query-clamping.test.ts` — adapted `loadHomeMenu()` → `loadHomeMenuForTenant(tenantId)`.
  - `M src/tests/integration/settings/auto-cancel-refund.live.test.ts` — adapted to provision temporary tenants + write `restaurant_settings_v2` (`auto_reject_minutes`, `cancellation_fee`) instead of singleton `restaurant_settings.id = 1`.
  - `M src/tests/e2e/admin-totp.spec.ts` — fixed `resolveTargetRestaurant()` to query `restaurants.restaurant_id` when `NEXT_PUBLIC_RESTO_ID` is not a UUID (`test-resto`), instead of `.eq('id', 'test-resto')`.
- **Other modified/untracked files present in working tree (do not commit blindly — inspect first):**
  - `M .github/workflows/ci.yml`, `M docs/TESTING.md`, `M package.json`, `M scripts/test-progress.mjs`, `M src/tests/unit/components/checkoutform-regression.test.ts`, `M vitest.config.ts`, `?? scripts/run-vitest.mjs`, `?? vitest.db.config.ts`
  - `?? AGENTS.md` (auto-generated in root by `next dev` during Playwright run)
  - Local scratch: `.scratch/multi-tenant-saas/bgwzvaprkorvfzxdigpj-pre-reset-schema.json`, `.scratch/multi-tenant-saas/import/*`, `.scratch/plans/`, `.claude/`

---

## 2. Supabase (`bgwzvaprkorvfzxdigpj`) State

- **Pre-reset reference snapshot saved:** `.scratch/multi-tenant-saas/bgwzvaprkorvfzxdigpj-pre-reset-schema.json` (38 functions, 148 constraints).
- **Schema reset & rebuilt (with user confirmation):**
  - Dropped & recreated `public` schema with Supabase ACLs (`postgres=UC`, `service_role=UC`, `anon=U`, `authenticated=U`).
  - **Fresh replay:** `128/128` migrations applied (`00000000000000_baseline.sql` .. `20261128000001_tenant_batch_and_item_guards.sql`) with `exit 0`.
  - **Incremental replay:** `node scripts/apply_migrations.mjs` executed cleanly (`exit 0`).
  - Reloaded PostgREST schema cache (`NOTIFY pgrst, 'reload schema'`).
- **Seeded fixture data on `bgwzvaprkorvfzxdigpj`:**
  - `restaurants`: `test-resto` (`id = 2e826c43-76c1-4b6e-802f-cfaf0075b374`, `slug = 'test-resto'`, `status = 'active'`), `restaurant_settings_v2` row, `3` E2E categories, `6` E2E `menu_items`, `app_settings` (`id = '1'`) coordinates.

---

## 3. Exact Checks Observed

### A. Local Quality & Unit Gates (at `3043cbb`, before integration/E2E test-file edits)
- `npm run db:types`: **PASS (`exit 0`)** — replayed `128/128` migrations into embedded Postgres; also verified against `bgwzvaprkorvfzxdigpj`.
- `npm run typecheck`: **PASS (`exit 0`)** — `0` errors.
- `npm run lint`: **PASS (`exit 0`)** — `0` errors, `6` warnings.
- `npm run verify:static`: **PASS (`exit 0`)** — `13` static + `4` tenant-scoping gates.
- `npm run verify:scheduler`: **PASS (`exit 0`)** — `5` cron jobs.
- `npm run build`: **PASS (`exit 0`)** — Next `16.4.6` compiled in `5.8s`, TS in `40s`.
- `npm run verify:build-secrets`: **PASS (`exit 0`)**.
- `npx vitest run --maxWorkers=4`: **PASS (`exit 0`)** — `375/375` files, `3301/3301` tests.

### B. Integration Tests (`bgwzvaprkorvfzxdigpj`)
Command: `npx vitest run --config vitest.integration.config.ts --exclude "src/tests/integration/license/**"`
- **Result:** `26 passed | 8 failed | 1 skipped` (`35` files); `111 passed | 25 failed | 2 skipped` (`138` tests).
- **26 passing suites include:** `tenancy/menu-isolation.test.ts` (7/7), `auth/auth-hardening.test.ts` (7/7), `delivery/delivery-handover.test.ts` (5/5), `whatsapp/outbox.test.ts` (10/10), `payments/payment-settings-live.test.ts` (9/9), `pickup-otp/rider-entered-pickup.live.test.ts` (5/5), `settings/auto-cancel-refund.live.test.ts` (2/2), `settings/auto-reject-window.live.test.ts` (3/3), `webhook-ledger.test.ts` (3/3), `perf-query-clamping.test.ts` (3/3), `order-total-guard.test.ts` (2/2), `join_batch_rpc.test.ts` (6/6), `batch_held_pair_rpc.test.ts` (3/3), `settlement-atomic.test.ts` (1/1), `rls/anon.test.ts` (14/14), `rls/rpc-lockdown.test.ts` (7 passed, 1 skipped), `lifecycle/order-status-check.live.test.ts` (1/1), `lifecycle/rapido-cod-settlement.live.test.ts` (1/1), `tracking-pipeline-rpc.test.ts` (3/3), `delivery-proof-invariant.test.ts` (2/2), `bug064-dbclock.test.ts` (2/2), `join-offline-guard.test.ts` (1/1), `vc1-reader-atomic.test.ts` (1/1), `rider-entry-redirect.test.ts` (2/2), `settings/usage-billable.live.test.ts` (1/1), `lifecycle-business-rules.test.ts` (4/4).
- **8 failing suites (all hit `.env` config blockers, not schema errors):**
  1. `db_integration.test.ts` (2 failed)
  2. `billing_integration.test.ts` (1 failed)
  3. `trial-polish-behavior.test.ts` (2 failed, 3 passed)
  4. `cod/create-order.test.ts` (1 failed)
  5. `cod/offline-restaurant.test.ts` (2 failed; 1 passed when run with `NEXT_PUBLIC_ENABLE_COD=true`)
  6. `cod/owner-lifecycle.test.ts` (1 failed)
  7. `lifecycle/full-lifecycle.test.ts` (10 failed, 3 passed)
  8. `lifecycle/return-handback-otp.live.test.ts` (6 failed)
  - **Root causes verified directly:**
    - `.env` sets `NEXT_PUBLIC_ENABLE_COD=false` (causes `"Cash on delivery unavailable. Please choose another payment method."`).
    - `.env`'s `GOOGLE_MAPS_API_KEY` returns `HTTP 403 PERMISSION_DENIED` from `https://routes.googleapis.com/directions/v2:computeRoutes` (`Unable to calculate delivery route. Please try again.`).
- **5 `license/` integration suites (`src/tests/integration/license/**`):** failed on initial full run because `NEXT_PUBLIC_LICENSE_URL` / `CENTRAL_SUPABASE_SERVICE_ROLE_KEY` are not configured in `.env`.

### C. Playwright E2E (`bgwzvaprkorvfzxdigpj`)
1. `npm run test:e2e:smoke`: **`8 passed, 6 failed, 1 did not run`**
   - Passed: `tests/cart-persistence.spec.ts` and `owner-rider-smoke.spec.ts`, plus `razorpay-csp` SDK-load & rider checks.
   - Failed: `checkout-blocked-order.spec.ts` (needs central license server on port `3002`), `cod-happy-path.spec.ts`, `cod-cancel-window.spec.ts`, `razorpay-csp.spec.ts` modal open (all failed because `.env`'s `GOOGLE_MAPS_API_KEY` returns `403 PERMISSION_DENIED` / `ApiNotActivatedMapError`).
2. `npx playwright test --no-deps --project=e2e-src src/tests/e2e/admin-totp.spec.ts src/tests/e2e/e2e-rider-money.spec.ts src/tests/e2e/e2e-security-anon.spec.ts`: **`8 passed, 1 failed`**
   - Passed: `e2e-rider-money.spec.ts` (**4/4**), `e2e-security-anon.spec.ts` (**4/4**).
   - Failed: `admin-totp.spec.ts` (`input[name="totp"]` missing at step 4) due to (a) `resolveTargetRestaurant()` querying `.eq('id', 'test-resto')` instead of `.eq('restaurant_id', 'test-resto')` (fixed in working tree) and (b) parallel collision with `e2e-security-anon.spec.ts` `C-SEC-05` tripping the shared `localhost` login rate limit. Solo re-run (`task-463`) was cancelled at user request before finishing.

---

## 4. Next Steps for Incoming Agent

1. **Fix `.env` test credentials before re-running failing tests:**
   - Enable Routes API & Maps JS API on `GOOGLE_MAPS_API_KEY` (or supply a valid test key in `.env`).
   - Set `NEXT_PUBLIC_ENABLE_COD=true` when running COD integration suites (`vitest.integration.config.ts`).
2. **Re-run blocked integration & E2E specs:**
   - Re-run the 8 Maps/COD integration suites with valid `GOOGLE_MAPS_API_KEY` + `NEXT_PUBLIC_ENABLE_COD=true`.
   - Run `npx playwright test --no-deps --project=e2e-src --workers=1 src/tests/e2e/admin-totp.spec.ts` (after clearing `auth_throttle`), plus `delivery-code.spec.ts` and `tracking-link.spec.ts`.
3. **Clean up working tree & commit:**
   - Remove auto-generated root `AGENTS.md` if unwanted (check `CLAUDE.md` vs `exclusions.list`).
   - Inspect unexpected modified files (`ci.yml`, `docs/TESTING.md`, `package.json`, `scripts/test-progress.mjs`, `vitest.config.ts`, `run-vitest.mjs`, `vitest.db.config.ts`, `checkoutform-regression.test.ts`), revert if unintended, and commit the verified test fixes + `database.types.ts`.
   - Re-run `npm run typecheck`, `npm run lint`, `npm run verify:static`, `npm run build` before final sign-off.
4. **Open decisions / approvals still pending human sign-off:**
   - V2.5 (`rider_settlements` `(rider_id, week_start)` vs P3/M5 scoping) and pre-existing unscoped owner queries (`getOrdersForOwner`, `getConfirmedOrders`, `getWeeklyRiderPayouts`).
   - Human approval sign-off for destructive `20261112000100_drop_awaiting_pickup_otp_status.sql` and the approval-gated auth/webhook/Razorpay files (`auth.ts`, `jwtSecrets.ts`, `authActions.ts`, `totpActions.ts`, `20261127000002_auth_hardening.sql`, `webhook/razorpay/route.ts`).
