# SESSION CONTEXT — rider-payout-slabs (handoff, 2026-10-30)

Resume point for executing `docs/plans/2026-10-30-rider-payout-slabs-PLAN.md` on branch `feature/rider-payout-slabs`. Tasks 1–12 are COMMITTED (fcf1651, dd721e1, 3c03c45, ac8cf67, e4e99c3, 0682d6a, 1f4d625, 2d401a4, 4b4cad9, 38c3588, 4c8cf9f, e1fa7cf). Task 13 (final acceptance gate) is IN PROGRESS.

## What the plan does
Replaces `calculateRiderEarning` (delivery fee + ₹2/km dead miles + nightly bonus) with owner-editable slab payouts: ≤2 km ₹30, >2–3.5 km ₹40, >3.5 km `Math.ceil(perKmRate × km − 1e-9)`. Defaults 30/40/12 in `src/lib/riderPayout.ts` (`DEFAULT_RIDER_PAYOUT`, `validateRiderPayoutConfig` whole-rupees 1–1000 + cliff guard `perKmRate*3.5 >= upTo3_5Km`). Batch = sum of both stops. Customer `calculateDeliveryFee` untouched (only pricing.ts export left). DB: `app_settings` rider_pay_up_to_2_km / rider_pay_up_to_3_5_km / rider_pay_per_km (migration `20261030000000_rider_payout_slabs.sql`). Server config reader: `src/lib/riderPayoutConfig.ts` `getRiderPayoutConfig()`.

## Full per-task commit details
See the conversation summary from session of 2026-10-30 (b1) / git log. Key deviations already made (all noted in commits):
- Task 6: plan's batch "30" expectation corrected to 40 (mocked order is 2.5 km); 5.2 km accept = 63; replaced stale default-earning test with distance-recompute test → 60.
- Task 8: plan missed `batchHeldPair.test.ts`; ownerActions combine assertions updated (34 for 1.1 km? no → 30 for 1.5 km, 40 for 2.2 km, p_trip_dead_miles: 0); `priceTrip(distA, distB, config)` 3rd arg is now the payout CONFIG.
- Task 10: plan missed `OrderBroadcast.test.tsx` (fixed: ₹41 stored payout, no breakdown text).
- Task 12: plan missed `pushTriggers.test.ts` stale pricing mock → replaced with `vi.mock('@/lib/riderPayoutConfig', { getRiderPayoutConfig: async () => ({upTo2Km:30, upTo3_5Km:40, perKmRate:12}) })`. BonusProgress.tsx left in place (orphaned, harmless).

## Task 13 current state
- `npm run lint` ✓ (0 errors / 43 pre-existing warnings)
- `npm run verify:static` ✓ ("All static gates passed")
- `npm run test` RUN ONCE: 318 files / 2751 tests → **8 test files FAILED, 65 tests failed** (last full run before session break; a re-run was attempted but ABORTED by the user without output — must re-run).
- NOT yet done: fix the 8 failing files → `npm run build` → `npm run test:integration` → acceptance spec + evidence commit.

### Known failing tests (from truncated grep — verify full list on re-run)
- `src/components/rider/EarningsView.test.tsx` — 5 failures, all deleted-bonus UI assertions (today bonus in summary, breakdown in summary, expand/collapse accordion, "Nightly Bonus ... only when bonus>0"). Fix like `OrderBroadcast.test.tsx`: remove bonus assertions, asserts adjusted to new props (EarningsView props no longer include todayBonus/DeliveryFees/PickupPay).
- `src/components/rider/WeeklyChart.test.tsx` — 1 failure: bonus in tooltip (deleted in Task 10).
- `src/tests/unit/adminActions.cancelStage.test.ts` — ≥1: "issues a handback OTP when stage-3 creates a return record".
- `src/tests/unit/actions/adminActions.test.ts` — ≥4: batch survivor solo earning restore, updatePaymentStatus ×3 (incl. "reject refunded->paid"), "should fail when a concurrent update changed the payment status (0-row guarded update)".

### Root-cause hypotheses to verify before editing
1. EarningsView/WeeklyChart: plan Task 10 missed these two test files — they assert the deleted bonus/breakdown UI. Edit tests to match new UI (no skipping; smallest change).
2. adminActions tests: `adminActions.ts` cleanupBatchSurvivors now awaits `getRiderPayoutConfig()` (→ `supabaseAdmin.from('app_settings')…maybeSingle()`) BEFORE its survivor select. Tests that queue `.mockReturnValueOnce` chains on the from-mock will have the new app_settings read consume the first queue entry → mock-queue shift. Likely fix: add the same `vi.mock('@/lib/riderPayoutConfig', …)` block used in riderActions/settlementActions/ownerActions/ownerHeldPairActions/batchSurvivor tests (mock resolves defaults 30/40/12 so no app_settings call happens). Check exact assertions first — some may also assert old earning values (e.g. survivor restore 60 vs old formula value) and stage-3 cancel/return OTP values.
3. updatePaymentStatus failures may be pure mock-queue shift (same file), or real assertion drift — read the test + action before changing.

### Remaining Task 13 steps (in order)
1. `npx vitest run <each failing file>` while fixing; then full `npm run test` → 0 failures.
2. `npm run build` → exit 0.
3. Load test DB env then `npm run test:integration` → exit 0:
   `$env:SUPABASE_DB_URL=(((Get-Content .env | Where-Object {$_ -like 'SUPABASE_DB_URL=*'}) -split '=',2)[1].Trim())` (NOT in process env; IS in `.env` line 11 — disposable test Supabase).
4. Write acceptance spec `src/tests/e2e/acceptance-payout.spec.ts` — full script text is in the PLAN (m0003, lines ~2102–2348): imports `mintAdminToken`/`mintRiderToken` from `./authTokens`, `setCustomerSession` from `./e2eSession`, pg `Client` (reads SUPABASE_DB_URL from env — missing env = test FAILS, never skip), `probe()` helper with `::int` / `::text` casts, `insertRider` ACC_PAYOUT_* riders, `wipeFixtures` deletes batches/orders/settlements/riders + resets `total_settled`. Tests: A1|A9 formula sweep + pricing test; A2|A3 settings flow (constraint + admin save); A4 accept=42; A10|A6 deliver edge cases + rider dashboard ₹138; A6|A8|A5 admin combine / payouts panel / settle `6|238|0|238` / reports; A7 stage-3 cancel 48. Acceptance script seeds+wipes its own `ACC_PAYOUT_*` fixtures, resets rider payout config to 30/40/12, rider flow saves 31/42/13 via the UI/action path.
5. Run: `npx playwright test src/tests/e2e/acceptance-payout.spec.ts` (Playwright webServer starts localhost:3000). EVERY test must PASS and print `AC-Ax PASS` for A1…A11. NEVER mark skip/passed on travesty; missing SUPABASE_DB_URL = FAIL.
6. Evidence: `npx playwright test src/tests/e2e/acceptance-payout.spec.ts 2>&1 | Tee-Object docs/plans/2026-10-30-rider-payout-EVIDENCE.md`; commit spec + evidence together.
7. Final: `git status` clean (do NOT commit the unrelated dirty `AGENTS.md` — nextjs agent-files block rewrite).

## Rules that still apply
- Verification tiers per AGENTS.md; no test skips; no fake "fixed" claims; smallest correct change; no new deps; `.planning/` read-only; no destructive migration edits; Server Actions return `{success, data?, error?}`.
- Fact discipline: verify claims with tool output before stating them.
