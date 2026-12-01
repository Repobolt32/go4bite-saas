# Handoff — Phase 2 Wave 1 Import (`import/source-common-wave1`) (2026-12-01)

Stopped mid-verification per user instruction (`stop, write handoff`). No commit was created.

## Workspace & Git State

- **Repo:** `E:\desktop\goodrest-claude`
- **Branch:** `import/source-common-wave1` (base `origin/master` = `9dfce9e`)
- **`MERGE_HEAD`:** `1f8bf31bb9088b4933c8caa053b61b3e4747aa49`
- **Unmerged paths:** none (`git diff --name-only --diff-filter=U` is empty)
- **Replace refs:** none (`git replace -l` is empty)
- **Unstaged docs/scratch NOT for the import commit:**
  - `.scratch/multi-tenant-saas/import/README.md`
  - `.scratch/multi-tenant-saas/import/phase-1-preflight.md`
  - `.scratch/multi-tenant-saas/import/phase-2-wave1.md`
  - `.scratch/multi-tenant-saas/import/phase-3-wave2.md`
  - `.scratch/multi-tenant-saas/import/handoff-ci-actions-2026-12-01.md`
  - `.scratch/multi-tenant-saas/import/handoff-phase1-local-2026-12-01.md`
  - `.scratch/multi-tenant-saas/import/handoff-phase2-wave1-2026-12-01.md` (this file)
  - `.scratch/plans/`, `.claude/`

## Completed in This Session

### 1. Excluded & Restored Files (Global Rules 2 & 3, Conflict Protocol)
- Removed remaining A-only/excluded files that were still staged:
  - `docs/CLONE-ONBOARDING.md`, `docs/central-license-view.sql`, `docs/clone-drill-checklist.md`, `docs/license-ops.md`, `docs/onboarding-intake.md`
  - `public/rider-logo-dark.png`, `public/rider-logo-white.png`, `public/rider-logo.png`
  - `supabase/migrations/20260918000001_license_table.sql`, `supabase/migrations/20260920000003_simplified_batch_rule.sql`, `supabase/migrations/20260920000004_rider_offer_rejections.sql`
  - `src/tests/unit/scripts/verify-clone-names.test.mjs`
- Restored B (`origin/master`) versions (staged + worktree):
  - `supabase/migrations/20260920000000_simplified_batch_rule.sql`
  - `supabase/migrations/20260920000001_rider_offer_rejections.sql`
  - `src/tests/unit/migrations/simplifiedBatchRule.test.ts`
  - `src/tests/unit/migrations/riderOfferRejections.test.ts`
  - `src/app/admin/login/page.tsx`, `src/app/admin/plan/page.tsx`, `src/tests/unit/app/adminLoginPage.test.tsx` (dropped A's leaked `renewalPriceINR`/`upiId`/`platformWhatsApp` license hunks that caused initial `typecheck` errors)
  - `src/types/database.types.ts` (restored to `origin/master` per Conflict protocol; local DB step regenerates it later)
- Verified `git diff --name-status origin/master` over all patterns in `.github/import/exclusions.list` is empty, and tenant-core files have zero diff vs `origin/master`.

### 2. Migration Renumbering & `restaurant_settings_v2` Adaptation
- Renumbered via `git mv`:
  - `20261026200000_return_penalty_evidence.sql` → `supabase/migrations/20261111000003_return_penalty_evidence.sql`
  - `20261101000002_order_pickup_codes.sql` → `supabase/migrations/20261111000004_order_pickup_codes.sql`
  - `20261106000000_rider_entered_pickup_otp.sql` → `supabase/migrations/20261111000005_rider_entered_pickup_otp.sql`
  - `20261111000000_restaurant_settings_cancellation_fee.sql` → `supabase/migrations/20261111000006_restaurant_settings_cancellation_fee.sql`
- Adapted `supabase/migrations/20261111000006_restaurant_settings_cancellation_fee.sql` to alter `public.restaurant_settings_v2` (adding `cancellation_fee NUMERIC DEFAULT 0` and idempotent `cancellation_fee_non_negative` check constraint).
- Adapted `supabase/migrations/20261111000100_auto_cancel_refund_amount.sql` (`auto_reject_expired_orders()`) to read `auto_reject_minutes` (default `5`) and `cancellation_fee` (default `0`) per-order from `public.restaurant_settings_v2` keyed by `o.restaurant_id` instead of `restaurant_settings WHERE id = 1`.
- Updated `scripts/apply_migrations.mjs`:
  - Uses B's `20260918000000_license_table.sql`, `20260920000000_simplified_batch_rule.sql`, `20260920000001_rider_offer_rejections.sql`
  - Places `20261101000001_webhook_event_status_lifecycle.sql` after `20261031000001` and before `20261111000000_tenant_registry.sql`
  - Places `20261111000003`–`...000006` after `20261111000002_catalog_tenancy.sql` and before `20261111000100`
  - Removed A's hardcoded `app_settings` coordinates block; verified all listed migration paths exist on disk.

### 3. Tenant Scoping of Cancellation Fee & Order Settings
- `src/lib/orderSettings.ts`: `loadCancellationFee(restaurantId)` now requires `restaurantId`, returns `CANCELLATION_FEE` (`0`) immediately if missing/blank, and reads `restaurant_settings_v2` filtered by `.eq('restaurant_id', restaurantId)`.
- Updated all three callers to pass the order's `restaurant_id`:
  - `src/app/actions/adminActions.ts` (`updateOrderStatus`)
  - `src/app/actions/orderActions.ts` (`cancelOrder`)
  - `src/app/actions/trackActions.ts` (`buildCancelPreview`)
- `src/app/actions/ownerActions.ts`:
  - Added `resolveAdminTenant()` using `requireTenant()` / `TenantResolutionError`.
  - `getRestaurantSettings()` resolves `requireTenant()`, queries `restaurant_settings` (`id = 1`) and `tenantDb(tenant.id).select('restaurant_settings_v2', 'auto_reject_minutes, cancellation_fee, min_order_amount').maybeSingle()`, and overlays the v2 trio onto the response.
  - `updateAutoRejectMinutes`, `updateCancellationFee`, and `updateMinOrderAmount` (via `updateNumericRestaurantSetting`) resolve `requireTenant()` and upsert into `restaurant_settings_v2` via `tenantDb(tenant.id)`.

### 4. Scheduler, Unit Tests, & Lockfile
- `scripts/verify-scheduler.mjs`: added `/api/cron/returns-sla` to checked crons and pointed the `cron_heartbeats` doc check from retired `docs/archive/DEPLOY-CHECKLIST.md` to `docs/DEPLOYMENT.md`.
- `src/tests/unit/actions/ownerReturnActions.test.ts`: removed explicit `as any` on `supabaseAdmin` mock (V2.13).
- Updated unit tests for `restaurant_settings_v2` / `requireTenant()` / `tenantDb`:
  - `src/tests/unit/lib/orderSettings.test.ts`
  - `src/tests/unit/actions/trackActions.cancelPreview.test.ts`
  - `src/tests/unit/actions/refund-issue-crosscheck.test.ts`
  - `src/tests/unit/actions/adminActions.test.ts`
  - `src/tests/unit/actions/ownerActions.test.ts`
  - `src/tests/unit/hunt022-023.test.ts`
  - `src/tests/unit/actions/batchSurvivor.test.ts`
  - `src/tests/unit/actions/money-failure-repros.test.ts`
- Unit test `.env` isolation fixes (local `.env` had `NEXT_PUBLIC_ENABLE_COD=false`, `CAPACITOR_SERVER_URL=http://localhost:3000`, `NEXT_PUBLIC_ALLOWED_ORIGINS` containing `localhost`, causing 11 unit test files to fail):
  - `vitest.config.ts` + `src/tests/envBootstrap.ts`: added `VITEST_SKIP_DOTENV: '1'` for unit runs only (`vitest.integration.config.ts` still loads `.env`).
  - `src/tests/unit/config/perfConfig.test.ts`: set `process.env.CAPACITOR_SERVER_URL = 'https://example.com/rider'` via `vi.hoisted` before `capacitor.config.ts` runs `import 'dotenv/config'`.
- Regenerated `package-lock.json` via `npm install --package-lock-only` and synced `node_modules` via `npm install --no-audit --no-fund` (`npm ci` previously hit a transient `ECONNRESET`).

## Gate Results Observed Before Stop

- `npm run verify:static`: **PASS** (12 static + 4 tenant-scoping gates) — ran after all `src/lib` & `src/app` edits (before the later `perfConfig.test.ts` / `vitest.config.ts` / `envBootstrap.ts` / `batchSurvivor.test.ts` / `money-failure-repros.test.ts` edits; re-run before commit).
- `npm run verify:scheduler`: **PASS** (all 4 crons verified).
- `npm run lint`: **PASS** (0 errors, 8 warnings) — re-run after final test edits.
- `npm run typecheck`: **EXITED 1** — observed 94 lines of errors, **all** on un-regenerated Wave 1 schema types in `database.types.ts` (`order_pickup_codes`, `dispatch_pickup_order`, `verify_pickup_code`, `record_pickup_code_failure`, `order_returns.penalty_amount`, `riders.penalty_count`, `force_close_stale_returns`, `webhook_events`, `finalize_webhook_event`). Note: `src/app/actions/ownerActions.ts(322,39)` had `Parameter 'r' implicitly has an 'any' type` because `dispatch_pickup_order` is absent from `database.types.ts` (`data` inferred as `boolean`). Re-verify after final edits.
- Re-run of the 13 previously-failing unit test files (`task-315`): **12 passed (176/177)**; the single failure (`perfConfig.test.ts`) was then fixed and passed (`6/6`).
- Full `npm run test` and final `npm run lint` + `verify:static` + `verify:scheduler` were **cancelled mid-run** when stopping (`task-332`, `task-333`).

## Approval Gates & Important Notes for Next Session

1. **Approval-gated files already modified in staged `1f8bf31` merge (NOT edited in this session):**
   - `src/app/api/webhook/razorpay/route.ts` (refactored in `1f8bf31` commit `e98a4fc` to call `claimWebhookEvent`/`finalizeWebhookEvent`/`processRazorpayEvent` alongside `webhookHandlers.ts` and `route.test.ts`)
   - `src/lib/jwtSecrets.ts` (updated in `1f8bf31` commit `850e2c4` to add `assertJwtSecretStrength` alongside `auth-env.test.ts`)
   - Confirm whether these stay in the Wave 1 merge commit (listed for human approval prior to merging to `master`) or need a different disposition.
2. **Other approval-gated items staged for human approval before merge to `master`:**
   - `supabase/migrations/20261112000100_drop_awaiting_pickup_otp_status.sql` (destructive status drop)
   - Deletions: `src/components/owner/PickupOtpPanel.tsx`, `src/tests/unit/components/PickupOtpPanel.test.tsx`, `src/tests/unit/actions/pickupOtpActions.test.ts`, `src/tests/unit/actions/pickupOtpFlip.test.ts`, `src/tests/unit/security/vc-2.4-pickup-otp-hardening.test.ts`
3. **Note on `vitest.config.ts` / `envBootstrap.ts` / `perfConfig.test.ts` edits:**
   - Review whether to keep the `VITEST_SKIP_DOTENV` and `perfConfig.test.ts` `.env`-isolation fixes in the Wave 1 commit (needed when running `npm test` in a workspace containing a local `.env` with `NEXT_PUBLIC_ENABLE_COD=false` / `CAPACITOR_SERVER_URL=http://localhost:3000`).

## Remaining Steps to Finish Wave 1

1. Run full gates:
   - `npm run lint`
   - `npm run verify:static`
   - `npm run verify:scheduler`
   - `npm run test` (expect 345/345 files green)
   - `npm run typecheck` and `npm run build` (verify any failures are solely missing Wave 1 `database.types.ts` schema types per the type-failure policy)
   - Check `git diff origin/master -- src/` for any unintended `any` (V2.13) and check `.github/import/exclusions.list` + tenant-core diff vs `origin/master` (V2.2/V2.3).
2. Stage all Wave 1 changes (`git add` — do **not** stage `.scratch/multi-tenant-saas/import/*.md`, `.scratch/plans/`, or `.claude/`).
3. Commit locally on `import/source-common-wave1` as `chore(import): wave 1 — <summary>` (preserving `MERGE_HEAD=1f8bf31`, no push, no merge to `master`, no squash), listing all approval-gated items in the commit body.
