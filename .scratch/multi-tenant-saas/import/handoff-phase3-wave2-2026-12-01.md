# Handoff — Phase 3 Wave 2 Import & Verification Follow-Up (2026-12-01)

> **Status: INCOMPLETE / NOT READY TO PUSH OR SIGN OFF.**
> Exit criteria (`npm run typecheck` and `npm run build` exit `0`, integration/E2E VCs against a throwaway DB), `V2.5`, full post-fix Vitest run, working-tree commit of follow-up fixes, and human approval sign-offs remain open for the next session.

---

## 1. Git & Working-Tree State

- **Repo:** `E:\desktop\goodrest-claude`
- **Current branch:** `master` (`HEAD` = `b5b7dce338c0fba044659c462a70d8e91f5d41a6`)
- **`import/source-common-wave2`:** `b5b7dce338c0fba044659c462a70d8e91f5d41a6`
- **Merge parents of `b5b7dce`:**
  - Parent 1 (Wave 1 `master`): `b0fbd99e5a1875247e1e0ec63f637a1ffacc32d0`
  - Parent 2 (source A Wave 2 tip): `85e9e30eabfccc60a84fae65379c67b7622903ba`
- **Merge-base (`git merge-base b0fbd99 85e9e30`):** `1f8bf31bb9088b4933c8caa053b61b3e4747aa49`
- **`origin/master`:** `b0fbd99e5a1875247e1e0ec63f637a1ffacc32d0` (nothing pushed)
- **Staged in index (NOT yet committed — ready to commit after completing verification):**
  - `A  PATH-TEST-REPORT.md` (restored from `b0fbd99`)
  - `A  docs/HANDOFF-phase4-2026-10-27.md` (restored from `b0fbd99`)
  - `A  docs/TESTING.md` (restored from `b0fbd99`)
  - `A  docs/rider_earning.md` (restored from `b0fbd99`)
  - `A  docs/vulnerability-audit-plan.md` (restored from `b0fbd99`)
- **Modified / untracked code & migration files in working tree (NOT yet committed):**
  - `M  scripts/apply_migrations.mjs`
  - `M  src/app/actions/ownerActions.ts`
  - `M  src/tests/e2e/admin-totp.spec.ts`
  - `M  src/tests/integration/order-total-guard.test.ts`
  - `M  src/tests/unit/actions/ownerActions.test.ts`
  - `M  src/tests/unit/actions/ownerHeldPairActions.test.ts`
  - `M  src/tests/unit/migrations/bootstrapReplay.test.ts`
  - `?? supabase/migrations/20261128000001_tenant_batch_and_item_guards.sql`
- **Local scratch / tooling files (never commit to repo):**
  - `M  .scratch/multi-tenant-saas/import/README.md`, `phase-1-preflight.md`, `phase-2-wave1.md`, `phase-3-wave2.md`
  - `?? .claude/`, `.scratch/plans/`, `.scratch/multi-tenant-saas/import/handoff-*.md`
- **`git diff --diff-filter=D origin/master --name-only`:** empty (`0` deleted files).

---

## 2. Work Completed

### A. Wave 2 Merge & Adaptation (in commit `b5b7dce`)
- Merged `85e9e30` onto `import/source-common-wave2` (fast-forwarded to local `master`), ran `.github/import/scripts/apply-exclusions.sh` (kept `TENANT_CORE`, `exclusions.list`, and `.github/workflows/source-import.yml` identical to `origin/master`), restored `src/types/database.types.ts` and `src/tests/unit/lib/plans.test.ts`, and removed excluded/retired clone files.
- Adapted Wave 2 features to multi-tenant architecture:
  - **TOTP & auth throttling (`20261127000002_auth_hardening.sql`, `src/lib/authTenant.ts`, `src/lib/authThrottle.ts`, `src/lib/totpChallenge.ts`, `src/lib/totp.ts`, `src/app/actions/authActions.ts`, `src/app/actions/totpActions.ts`, `src/app/actions/riderActions.server.ts`):** rekeyed `owner_totp` and `owner_recovery_codes` to `restaurant_id`, bound `restaurantId` into TOTP challenges, and tenant-prefixed `auth_throttle` keys (`tenant:<uuid>:...`).
  - **Delivery handover (`20261127000001_delivery_handover_proof.sql`, `src/lib/deliveryCode.ts`, `src/lib/sealedSecret.ts`):** preserved `restaurant_id` in `create_order_with_items`.
  - **Tracking links (`src/lib/trackingToken.ts`, `src/app/actions/trackActions.ts`, `src/app/t/[token]/route.ts`):** request-host `https://<host>/<slug>/t/<token>` links with `restaurant_id` claim validation.
  - **WhatsApp outbox (`20261127000003_whatsapp_outbox.sql`, `src/lib/whatsappOutbox.ts`, `src/app/api/cron/whatsapp-outbox/route.ts`, `src/app/actions/orderActions.ts`):** added `whatsapp_outbox.restaurant_id` and `claim_whatsapp_outbox(..., p_restaurant_id)` filter.
  - **Webhook replay & auto-reject v2 (`src/lib/webhookReplay.ts`, `src/lib/webhookHandlers.ts`, `20261122000000_raise_auto_reject_default.sql`):** added tenant guards on webhook replay/handlers and per-tenant `restaurant_settings_v2` lookup (`GREATEST(10, COALESCE(..., 30))`).
  - **CI / scheduler / lockfile (`vercel.json`, `scripts/verify-scheduler.mjs`, `.github/workflows/ci.yml`, `security.yml`, `package.json`, `package-lock.json`, `scripts/check-static-gates.mjs`).**

### B. Follow-Up Fixes Applied After Independent Verifier Audit (currently in working tree)
1. **V2.9 Cross-Tenant Batching Guard (`src/app/actions/ownerActions.ts` + `supabase/migrations/20261128000001_tenant_batch_and_item_guards.sql`):**
   - Added `restaurant_id` to `BatchOrderRow` and `BATCH_ORDER_COLS`.
   - Added `resolveOptionalBatchTenant()` (uses `requireTenant()`; fails closed on unknown/suspended tenant slug, allows `null` when no slug header is present).
   - Scoped `getBatchRecommendations()` and `getLostBatchAlerts()` DB queries with `.eq('restaurant_id', activeTenantId)` when tenant is resolved, and guarded pair loops against `(rowA.restaurant_id ?? null) !== (rowB.restaurant_id ?? null)`.
   - Guarded `combineAndDispatch()` and `combineHeldPair()` against mismatched order `restaurant_id` and active tenant mismatch.
   - Added `batches.restaurant_id` column + index + backfill and updated `join_batch` and `join_batch_held_pair` (preserving 14-arg signatures from `20260923000000_batch_delay_gate.sql`) to lock both orders and reject `v_restaurant_a IS DISTINCT FROM v_restaurant_b`, stamping `batches.restaurant_id = v_restaurant_a`.
   - Registered `20261128000001_tenant_batch_and_item_guards.sql` in `scripts/apply_migrations.mjs`.
   - Expanded unit tests (`src/tests/unit/actions/ownerActions.test.ts`, `src/tests/unit/actions/ownerHeldPairActions.test.ts`) and embedded-Postgres SQL tests (`src/tests/unit/migrations/bootstrapReplay.test.ts`).
2. **V3.10 `order_items` Post-Placement Mutation Guard (`supabase/migrations/20261128000001_tenant_batch_and_item_guards.sql`):**
   - Added `guard_order_items_immutable()` (`BEFORE UPDATE OR DELETE ON public.order_items`): blocks all `UPDATE`s and blocks direct `DELETE`s while parent `orders` row still exists, while still permitting `ON DELETE CASCADE` when the parent `orders` row is deleted. Verified in embedded Postgres (`bootstrapReplay.test.ts`).
3. **Broken E2E Spec Adapted (`src/tests/e2e/admin-totp.spec.ts`):**
   - Added `resolveTargetRestaurant()` (`NEXT_PUBLIC_RESTO_ID` / `NEXT_PUBLIC_RESTO_SLUG` / active tenant lookup), replaced `.eq('id', 1)` with `.eq('restaurant_id', tenant.id)`, replaced `.ilike('key', 'admin:%')` with `.ilike('key', '%admin:%')`, and used `/${tenant.slug}/admin/...` routes when slug is present. *(Not executed against a live DB yet.)*
4. **V2.13 Explicit `as any` Cleanup (`src/tests/integration/order-total-guard.test.ts`):**
   - Removed both `as any` casts (and `eslint-disable-next-line`) on `admin.rpc('create_order_with_items', ...)`.
5. **Deleted Docs Restored (`PATH-TEST-REPORT.md`, `docs/HANDOFF-phase4-2026-10-27.md`, `docs/TESTING.md`, `docs/rider_earning.md`, `docs/vulnerability-audit-plan.md`):**
   - Restored from `b0fbd99` and staged cleanly.

---

## 3. Exact Checks Observed After Final Edits

| Check | Result | Notes |
|---|---|---|
| `npm run lint` | **PASS (`exit 0`)** | 0 errors, 6 warnings |
| `npm run verify:static` | **PASS (`exit 0`)** | 13 static + 4 tenant-scoping gates |
| `npm run verify:scheduler` | **PASS (`exit 0`)** | 5 cron jobs verified |
| `npx vitest run src/tests/unit/actions/ownerActions.test.ts src/tests/unit/actions/ownerHeldPairActions.test.ts` | **PASS (`exit 0`)** | 2/2 files, 170/170 tests |
| `npx vitest run src/tests/unit/migrations/bootstrapReplay.test.ts` | **PASS (`exit 0`)** | 1/1 file, 3/3 tests (embedded Postgres replay + live SQL checks for V2.9 & V3.10) |
| `npx vitest run src/tests/unit/migrations/runnerCoverage.test.ts` | **PASS (`exit 0`)** | 4/4 tests (run alongside earlier replay pass; `apply_migrations.mjs` unchanged since) |
| `npx vitest run --maxWorkers=4` | **NOT COMPLETED** | Cancelled mid-run at user request to stop for handoff — **must re-run cleanly next session** |
| `npm run typecheck` (`tsc --noEmit`) | **FAIL (`exit 2`)** | **152 TS errors** — all from un-regenerated `src/types/database.types.ts` |
| `npm run build` | **FAIL (`exit 1`)** | Compiled in `6.0s`, then `Failed to type check.` (152 errors) |
| `git diff origin/master -- src/` `as any` check | **PASS** | `0` new `as any` matches |
| `git diff --diff-filter=D origin/master --name-only` | **PASS** | `0` deleted files |
| `PHASE=wave2 bash .github/import/scripts/guard.sh` | **NOT RE-RUN** | Re-run after committing working-tree fixes |
| Live DB migrations / `test:integration` / Playwright E2E | **NOT RUN** | `.env` still points to live `bgwzvaprkorvfzxdigpj` |

---

## 4. Open Blockers & Remaining Tasks for Next Session

1. **Finish local verification & commit pending fixes (before touching DB):**
   - Run `npx vitest run --maxWorkers=4` to completion and verify 375/375 files pass.
   - Commit the staged doc restorations + working-tree fixes (`scripts/apply_migrations.mjs`, `supabase/migrations/20261128000001_tenant_batch_and_item_guards.sql`, `src/app/actions/ownerActions.ts`, `src/tests/**`) onto `import/source-common-wave2`, fast-forward `master` (never `git push` until everything is verified and approved), and re-run `PHASE=wave2 bash .github/import/scripts/guard.sh`.
   - Note: check `guard.sh` item asserting commit history / `MERGE_HEAD`; because `b5b7dce` is the merge commit from `85e9e30`, either keep follow-up fixes as a child commit (if `guard.sh` checks `git log --merges -n 1`) or verify `guard.sh` output cleanly.

2. **P1.6 Throwaway Supabase DB Setup & Exit Criteria (User action required):**
   - `.env` currently targets live project `bgwzvaprkorvfzxdigpj.supabase.co`, and the migration list includes destructive `20261112000100_drop_awaiting_pickup_otp_status.sql`.
   - Configure a throwaway Supabase project in `.env`, then run:
     ```powershell
     node scripts/apply_migrations.mjs
     npx supabase gen types typescript --project-id <throwaway-project-ref> > src/types/database.types.ts
     npm run typecheck
     npm run build
     npm run test:integration
     npx playwright test src/tests/e2e/admin-totp.spec.ts
     ```
   - Verify `npm run typecheck` and `npm run build` both exit `0` after `database.types.ts` regeneration, and record V2.4–V2.8, V2.10, and V3.2–V3.11 live results.

3. **V2.5 Architectural Decision (`rider_settlements`):**
   - `riders` currently has no `restaurant_id`, and `rider_settlements` / `settle_rider_week` are unique on `(rider_id, week_start)` (`settleRiderWeek.test.ts` asserts this). Decide whether to formally amend V2.5 (riders are single-tenant/shared) or add multi-tenant scoping to `riders` + `rider_settlements`.

4. **Owner Coordinates & Pre-Existing Unscoped Owner Queries (Scope Decision):**
   - `ownerActions.ts` batch recommendation/combine functions (`getBatchRecommendations`, `combineAndDispatch`, `getLostBatchAlerts`, `combineHeldPair`) enforce `restaurant_id` isolation in DB + TS, while still reading dispatch origin coordinates via `getRestoCoordinates()` (env vars) when calculating route estimates.
   - Pre-existing owner dashboard queries surfaced by verifier (`getOrdersForOwner`, `getConfirmedOrders`, `getWeeklyRiderPayouts`) still query `orders` / `rider_settlements` without `restaurant_id` (`verifyAdminSession` carries no tenant ID yet). Confirm whether these stay deferred to a later tenant phase or should be fixed now.

5. **Approval Gate Sign-Off (Owner Review):**
   - Explicitly review and sign off on:
     - `src/lib/auth.ts`
     - `src/lib/jwtSecrets.ts`
     - `src/app/actions/authActions.ts`
     - `src/app/actions/totpActions.ts`
     - `supabase/migrations/20261127000002_auth_hardening.sql`
     - `src/app/api/webhook/razorpay/route.ts`
