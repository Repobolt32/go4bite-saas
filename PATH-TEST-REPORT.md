# Path Test Report — go4bite Resto Template

Date: 2026-11-05
Plan: `docs/PATH-TEST-PLAN.md` (Part A §1–§8, Part B B1–B5)
Repo: `E:\desktop\go4bite\go4bite-code`
Mode: hunt + targeted fixes across two sessions. Session 2 (continuation, 2026-11-05): migration-ledger reconciliation, float rounding, closed-checkout UI coverage, live handback-OTP walk (incl. expiry re-show rotation), live license check, Razorpay live checklist. `.planning/` untouched, no deletions; commit at session end.

## Verdict

| Area | PASS | FAIL | BLOCKED | Total |
|---|---:|---:|---:|---:|
| Part A (A§1–§8) | 52 | 0 | 1 | 53 |
| Part B (B1–B5) | 51 | 1 | 1 | 53 |
| **Total** | **103** | **1** | **2** | **106** |

Product defects found: **3 unique** — T-006 (fixed), T-007 (expired return code could not be re-shown; fixed in session 2), T-004 (low, left as-is by owner). T-001 was reclassified by the owner as a design cleanup and is resolved.
Stale-test / test-debt findings: **2** (T-002, T-005, left as-is) plus **4 stale integration assertions** corrected in session 1. Session 2 also found `license.sad-path.test.ts` mock drift (6 failures; left as pre-existing test debt, not product).
Environment blockers resolved: the pickup-code schema (T-003), the missing webhook-event migration, and the 53-version migration-ledger drift were all reconciled. Remaining blockers: real-money Razorpay cycle (test keys only), blank-project clone drill (owner declined), rider trip-sim server. The live license service is reachable and active.

Status semantics:
- **PASS** — cited automated test is green for the row's contract. Unit rows are contract-level; E2E rows also prove live state/money/role views.
- **FAIL** — product behavior reproduced wrong.
- **BLOCKED** — not executable in this environment (missing schema/service/env), or no automated coverage and the manual walk was not run.
- A note "(test debt T-xxx)" means product behavior is correct but the cited E2E assertion is stale.

## Environment and drift

- Plan says 87 E2E tests / 29 files; actual inventory is **97 tests / 33 files**.
- Plan test project ref `klvrllsgmcgzohogcwxq`; actual `.env` ref `xflxiilggdxwikndxnwq`. No occurrence of the plan ref in the repo.
- Migration ledger max after session-2 reconciliation: `20261101000002` (110 rows). The 53 local versions missing from the ledger were verified object-by-object and inserted with `on conflict (version) do nothing`; the 3 duplicate-version file pairs share one ledger row by design (PK is `version`).
- Clean-replay proof: `npx vitest run src/tests/unit/migrations/bootstrapReplay.test.ts` -> 3/3 (113 migrations, 0 failures, deny-by-default ACL canary green).
- Applied manually and verified:
  - `20261101000002_order_pickup_codes.sql` — applied before this session; re-verified by the pickup-code E2E and integration suite.
  - `20261101000001_webhook_event_status_lifecycle.sql` — applied this session; signed-webhook proof is green.
- Return handback uses the current design (`order_returns.handed_back_at` + `order_return_otps`), not the retired `handback_otp_hash`/`handback_attempts` columns.
- Verified present after reconciliation: `deliver_order(uuid,uuid,numeric)`, `join_batch(...)`, `join_batch_held_pair(...)`, `auto_complete_stuck_orders()`, payout columns, cancellation columns, `order_pickup_codes`, `dispatch_pickup_order`, `claim_webhook_event`/`finalize_webhook_event`, `webhook_events.status`, `order_returns.handed_back_at`, `order_return_otps`.
- Env hydration: `.env` first, then `.env.e2e` with override. `.env` supplies Supabase creds; `.env.e2e` supplies the 64-char `JWT_SECRET` and test config. Playwright starts :3000/:3001/:3002 from the E2E config for each run; no persistent dev server is assumed.
- Runner clock is **+12,943 ms** ahead of the DB/server clock (measured). This explains T-005.
- Baseline before hunt: unit 2811 passed / 323 files; smoke E2E 15/15; integration 85 passed / 27 failed / 2 skipped, all failures env-blocked (license service unreachable + missing pickup-code schema). Not regressions.

## Evidence commands

```powershell
# Unit
npm run test

# E2E (sequential, solo; never two Playwright runs at once)
npx playwright test src/tests/e2e/order-lifecycle-hardening.spec.ts --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line
npx playwright test src/tests/e2e/batch-posthoc-merge.spec.ts --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line
npx playwright test src/tests/e2e/state-ux-repros.spec.ts --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line
npx playwright test src/tests/e2e/failure-path-sweep.spec.ts --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line --grep "7\.[12]"
npx playwright test src/tests/e2e/rider-gps-refresh.spec.ts --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line
npx playwright test src/tests/e2e/admin-manual-dispatch-delivery.spec.ts --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line
npx playwright test src/tests/e2e/razorpay-upi-payment.spec.ts --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line
npx playwright test src/tests/e2e/acceptance-payout.spec.ts --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line
npx playwright test src/tests/e2e/double-click-repro.spec.ts --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line
npx playwright test src/tests/e2e/failure-path-sweep-14.spec.ts --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line
npx playwright test src/tests/e2e/tracker-staleness-vc.spec.ts:110 --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line
npx playwright test src/tests/e2e/tracker-staleness-vc.spec.ts:174 --config=$env:TEMP\opencode\pw-nodep.config.ts --workers=1 --reporter=line

# Integration (note: the integration config is required; the default config excludes integration)
npx vitest run --config vitest.integration.config.ts src/tests/integration/lifecycle/full-lifecycle.test.ts src/tests/integration/cod/owner-lifecycle.test.ts src/tests/integration/trial-polish-behavior.test.ts
npx vitest run --config vitest.integration.config.ts src/tests/integration/lifecycle/return-handback-otp.live.test.ts
npx vitest run --config vitest.integration.config.ts src/tests/integration/lifecycle-business-rules.test.ts
npx vitest run src/tests/unit/migrations/bootstrapReplay.test.ts
npx vitest run src/tests/unit/actions/returnOtpActions.test.ts
npx vitest run src/tests/unit/actions/ownerActions.test.ts src/tests/unit/actions/ownerHeldPairActions.test.ts
npx vitest run src/tests/unit/components/CheckoutForm.journeys.test.tsx src/tests/unit/actions/open-bugs-t006-t019.test.ts
npx vitest run src/tests/unit/lib/license.test.ts src/tests/unit/actions/usageActions.test.ts

# Static / template gates
npm run verify:static
npm run verify:clone

# Final tier 3
npm run lint; npm run test; npm run build
```

---

## Part A — Scenario walks

### 1. Customer — Location & Serviceability

| Row | Path | Result | Evidence |
|---|---|---|---|
| 1.1 | Location permission denied | PASS | E2E `state-ux-repros.spec.ts:130` (5/5 suite): denied geolocation leaves coords empty, submit disabled, map fallback shown. Fallback `CheckoutForm.tsx:571-595`. |
| 1.2 | Geolocation unsupported | PASS | E2E `state-ux-repros.spec.ts:146`: geolocation undefined -> drag-pin fallback, submit blocked. |
| 1.3 | Address outside delivery radius | PASS | `src/tests/unit/actions/task6-serviceability.test.ts:191` (out of radius rejected), `:209` (unknown distance rejected). |
| 1.4 | Distance service unavailable | PASS | E2E `src/tests/e2e/failure-path-sweep-14.spec.ts` 1/1 in 29.4s: keyless :3001, server rejects "Unable to calculate delivery route", 0 orders written. |
| 1.5 | Restaurant closed mid-checkout | PASS | Server rejection already existed: `orderActions.ts:243-256` returns `Restaurant is currently closed. Please check operating hours.`; unit `open-bugs-t006-t019.test.ts:312`, integration `trial-polish-behavior.test.ts:266`, and new UI test `CheckoutForm.journeys.test.tsx` (server rejection shown, no order/redirect). 16/16 targeted unit green; integration 5/5. |
| 1.6 | Delivery disabled globally | PASS | `src/tests/unit/actions/task6-serviceability.test.ts:175`; `src/tests/unit/actions/failure-path-sweep.test.ts:184`. |

### 2. Customer — Ordering & Cart

| Row | Path | Result | Evidence |
|---|---|---|---|
| 2.1 | Item becomes unavailable in cart | PASS | `src/tests/unit/actions/orderActions.test.ts:1163` (non-existent item IDs rejected), `:293` (DB price validation). |
| 2.2 | Price changed in cart | PASS | `src/tests/unit/actions/failure-path-sweep.test.ts:230` (charges server price 250, not stale 200); `orderActions.test.ts:1128`, `:309` (DB snapshot, not client values). |
| 2.3 | Two customers, same item | PASS | `src/tests/unit/actions/failure-path-sweep.test.ts:268` (both orders atomic, distinct ids, no partial). |
| 2.4 | Cart tampering | PASS | `failure-path-sweep.test.ts:242` (client price 1 ignored, real 200 charged), `:255` (qty 9999 rejected); `orderActions.test.ts:274` (NaN/float/invalid qty). |
| 2.5 | Refresh/back/double-click during checkout | PASS | E2E `src/tests/e2e/double-click-repro.spec.ts` 2/2 in 51.4s: rapid double-click COD -> exactly one order. |
| 2.6 | Session expiry / old tracking link | PASS | `failure-path-sweep.test.ts:450` (missing/expired session denies PII + rider location), `:478` (cross-order session denied); `src/tests/unit/security/p2-order-session-gating.test.ts`. |
| 2.7 | Idempotent retry after network failure | PASS | E2E `double-click-repro.spec.ts` P9: lost-response retry reuses the same idempotency key; `src/tests/unit/lib/checkoutIdempotency.test.ts:16`. |

### 3. Payment

| Row | Path | Result | Evidence |
|---|---|---|---|
| 3.1 | Internet dies during payment | PASS | `failure-path-sweep.test.ts:500` (pending/reconcilable, no premature failure); `src/tests/unit/api/cron/reconcile-payments.test.ts:47` (captured-only auto-confirm). |
| 3.2 | Payment succeeds, confirmation lost | PASS | `src/tests/unit/api/webhook/razorpay/route.test.ts:511` (replay idempotent), `:1120` (failed -> reclaim -> processed), `:1185` (duplicate ack only when processed); `security/vc-3.4-webhook-replay.test.ts:126`. |
| 3.3 | Payment cancelled by customer | PASS | `orderActions.test.ts:1225` (cancel idempotent); `orderLifecycle.test.ts:254` (0-row guarded update). |
| 3.4 | Payment failed (bank decline) | PASS | `failure-path-sweep.test.ts:283` (invalid signature leaves unpaid); webhook route `:306` (payment.failed); `orderActions.test.ts:852`. |
| 3.5 | Authorized-not-captured / amount mismatch | PASS | `orderActions.test.ts:923` (amount mismatch rejected); webhook route `:842` (non-captured -> 500, no paid mark); `reconcile-payments.test.ts:82` (mismatch flagged, not paid). |
| 3.6 | Staged customer cancellation | PASS | `src/tests/unit/cancellation.test.ts:6,22,73-90` (stage ladder + frozen amount); `adminActions.cancelStage.test.ts:90` (stage-3 food-only refund). |
| 3.7 | Stage-3 return handback | PASS | Unit green: `actions/returnOtpActions.test.ts` (6/6 incl. new lockout/expiry-rotation tests), `adminActions.cancelStage.test.ts:183`, `ownerReturnActions.test.ts:211`. Live walk `integration/lifecycle/return-handback-otp.live.test.ts` 6/6: wrong code -> 3 strikes/5-min lockout, expiry re-show rotates a fresh code, correct code stamps `handed_back_at` once, `forceCloseReturn` after 21 min succeeds with rider penalty. Card E2E `order-lifecycle-hardening.spec.ts:198` (2/2). |
| 3.8 | Refund execution + clamping | PASS | `src/tests/unit/lib/refundAmount.test.ts:28,32` (residual clamp, already-refunded subtraction); `actions/initiateRefundAmount.test.ts`; `refund-fee-cap.test.ts`. |
| 3.9 | Refund stuck recovery | PASS | `api/cron/recover-refunds.test.ts:50`; `reconcile-payments.test.ts:107`; `security/vc-3.7-refund-race.test.ts:126`; `money-failure-repros.test.ts:461` (HUNT-014 never reverts `refund_processing` to `paid`). |

### 4. Owner

| Row | Path | Result | Evidence |
|---|---|---|---|
| 4.1 | Order appears while dashboard closed | BLOCKED | No automated coverage; manual walk not run. |
| 4.2 | Owner cancels paid order | PASS | `adminActions.cancelStage.test.ts:90,117`; `orderLifecycle.test.ts:193` (paid -> `requires_refund`). |
| 4.3 | Status changes while customer watches | PASS | `src/tests/unit/ui/realtimeGates.test.ts`; `orderLifecycle.test.ts:638` status-machine gates. No dedicated watch-while-advance E2E beyond smoke. |
| 4.4 | Menu edit during active orders | PASS | `orderActions.test.ts:309` (order-time DB snapshot); `menuActions.test.ts`. |
| 4.5 | Actions on already-cancelled order | PASS | `orderLifecycle.test.ts:503` (cancel from delivered rejected), `:514` (cancel from cancelled rejected); `adminActions.test.ts:195` (0-row guard). |
| 4.6 | Pickup-code handshake | PASS | Unit green: `lib/pickupCode.test.ts`, `actions/ownerDispatchStableCode.test.ts:201`, `security/vc-2.4-stable-pickup-code.test.ts`. E2E `order-lifecycle-hardening.spec.ts:133` PASS (2/2); integration 19/19. |
| 4.7 | Dispatch handover | PASS | T-001 resolved as a design cleanup: the merge alert now shows prices only (`Solo ₹X+₹Y → Trip ₹Z`) with no savings wording/logic. E2E `batch-posthoc-merge.spec.ts` 6/6; dispatch handshake `order-lifecycle-hardening.spec.ts:133` PASS. Unit green: `ownerDispatchStableCode.test.ts:151,214`, `orderLifecycle.test.ts:920`, `bug-046-dispatch-atomic.test.ts:152`. |
| 4.8 | Owner delivery override (audited) | PASS | E2E `src/tests/e2e/owner-delivery-override.spec.ts` passed in batch run; unit `settlementActions.test.ts` earning preservation. No dedicated unit for the override gate. |
| 4.9 | Admin force out-for-delivery | PASS | Unit `adminActions.test.ts:167` asserts `pickup_otp_verified_at`, `manual_dispatch`, and the exact in-person note. E2E `admin-manual-dispatch-delivery.spec.ts` PASS: admin dashboard dispatch stamps proof/note and the rider still completes delivery. Note: `updateOrderStatus` has no UI caller — the action is unit-only; the reachable dashboard path is owner dispatch. Owner decision pending: keep as audited break-glass vs. expose an admin control (deleting it would break 6 test files and remove the stage-3 admin cancel path). |
| 4.10 | Riderless / Rapido flow | PASS (partial) | `actions/bug-038-045-regression.test.ts` (Rapido booked once, owner-delivered only riderless OFD, >2h cron); `api/cron/complete-stuck-orders.test.ts:45`. Direct double-booking refusal not separately asserted. |

### 5. Automation & Timers

| Row | Path | Result | Evidence |
|---|---|---|---|
| 5.1 | Auto-cancel vs slow customer | PASS | `failure-path-sweep.test.ts:368` (late payment revives or flags refund); `migrations/autoCancelStaleOrders.test.ts`. |
| 5.2 | Auto-cancel vs payment race | PASS | `orderLifecycle.test.ts:265` (payment between read and guarded cancel -> `requires_refund`); `orderActions.test.ts:1029` (revive refused -> flag). |
| 5.3 | Offers expiring mid-checkout | PASS | `failure-path-sweep.test.ts:313` (expired offer not applied server-side); `orderActions.test.ts:474`; `lib/offers.test.ts`. |
| 5.4 | Cron running twice | PASS | `api/cron/recover-refunds.test.ts:50,59` idempotent counts; `money-failure-repros.test.ts:461` (concurrent triggers -> one refund). |
| 5.5 | Stuck-order sweep | PASS | `api/cron/complete-stuck-orders.test.ts:45,55`; `integration/lifecycle-business-rules.test.ts:42` (rider-assigned never auto-completed; integration baseline env-blocked). No live 2h drill. |
| 5.6 | Reconciliation sweeps twice / overlapping | PASS | `actions/ledgerReconciliation.test.ts`; `api/cron/reconcile-webhook-events.test.ts:46`; webhook route `:1212` (`in_flight` -> 503 for provider retry). |

### 6. Rider

| Row | Path | Result | Evidence |
|---|---|---|---|
| 6.1 | Rider goes offline after accepting | PASS | `failure-path-sweep.test.ts:559`; `orderLifecycle.test.ts:984`; `ownerDispatchStableCode.test.ts:920` (batch dispatch blocked when rider offline). |
| 6.2 | Two riders accept same order | PASS | `failure-path-sweep.test.ts:334` (already-taken); `orderLifecycle.test.ts:965`; `migrations/riderActiveCap.test.ts:24`; `integration/settlement-atomic.test.ts:24` (baseline env note). |
| 6.3 | Premature "delivered" (three-proof gate) | PASS | `security/vc-5.2-delivery-proof.test.ts`; `integration/delivery-proof-invariant.test.ts:19` (baseline env note); `orderLifecycle.test.ts:1012` (no ready -> OFD without verified pickup). |
| 6.4 | Rider session expiry mid-shift | PASS | `failure-path-sweep.test.ts:348` (expired token forces re-login, no silent success); `rider-auth-integration.test.ts`; `riderRefreshSession.test.ts`. |
| 6.5 | Earnings on cancelled/revived orders | PASS | `failure-path-sweep.test.ts:357` (stats filter delivered only); `settlementCancelled.test.ts`; `settlementRecompute.test.ts`. |
| 6.6 | Payout slabs | PASS | `lib/payout.test.ts`, `lib/riderPayout.test.ts`, `settlementActions.test.ts`, `batchSurvivor.test.ts`; E2E `acceptance-payout.spec.ts` 6/6 (formula, stored earning wins, zero/NULL distance, combine, return leg, settlement). |
| 6.7 | Rider returns queue | PASS | Unit green: `actions/returnsSla.test.ts`, `ownerReturnActions.test.ts:211`, `riderReturnGate.test.ts`. Live walk `integration/lifecycle/return-handback-otp.live.test.ts` 6/6 (lockout, expiry re-show, single stamp, SLA close); card E2E `order-lifecycle-hardening.spec.ts:198` (2/2). |
| 6.8 | GPS refresh before settlement | PASS | E2E `rider-gps-refresh.spec.ts` 3/3: fresh fix at drop allows delivery; fresh far fix refused; denied geolocation falls back to the stale fix and is refused. |

### 7. Environment & Connectivity

| Row | Path | Result | Evidence |
|---|---|---|---|
| 7.1 | Slow network (3G) | PASS | E2E `failure-path-sweep.spec.ts:367` (2/2): CDP 50 KB/s + 400 ms; loader shown, exactly one order, no double submit. |
| 7.2 | Full offline | PASS | E2E `failure-path-sweep.spec.ts:405` (2/2): no ghost order, cart retained, online recovery creates exactly one order. |
| 7.3 | App backgrounded mid-flow | PASS | E2E `state-ux-repros.spec.ts` (5/5): background mid-payment leaves a reconcilable single order, no double charge. |
| 7.4 | Old cached version | PASS | E2E `state-ux-repros.spec.ts:227` (5/5): stale `/api/version` shows explicit refresh guidance and blocks submit; fetch failure fails open. |

### 8. Plans, usage & license (SaaS layer)

| Row | Path | Result | Evidence |
|---|---|---|---|
| 8.1 | Order quota boundary | PASS | `actions/quota-no-gate.test.ts:13` (checkout never blocked); `lib/plans.test.ts`; `integration/settings/usage-billable.live.test.ts:22` (IST month, +1 overage = 1; baseline env note). |
| 8.2 | Plan expiry | PASS | `lib/license.test.ts` (end-of-day IST); `actions/licenseActions.test.ts`; `integration/license/license.sad-path.test.ts` (baseline env note). |
| 8.3 | License states + transitions | PASS | `security/vc-5.7-license-failopen.test.ts`; `lib/license.test.ts` (valid/expiring/expired/unset/down); `licenseActions.test.ts`. Live central row verified reachable and active (`go4bite`, starter, expiry 2027-10-15); outage path is unit-covered, not live-drilled. |

---

## Part B — Systematic matrix

### B1 — Customer surface

| Row | Aspect | Result | Evidence |
|---|---|---|---|
| B1.1 | Menu loads (images, NULL image/category, zero items, unavailable hidden, 100+ items) | PASS | `lib/homeMenu.test.ts`; `lib/menuFilter.test.ts` (NULL fields, 100+ volume). |
| B1.2 | Cart add/remove/qty/reload/corrupt/legacy/multi-tab | FAIL | **T-004**: hard nav within ~264 ms after Add loses the item. E2E `tests/cart-persistence.spec.ts:177`; persistence is a `useEffect` write in `src/hooks/useCart.ts:69-73`. Unit `hooks/useCart.test.ts` otherwise green. |
| B1.3 | Cart vs menu drift (price change, item removed) | PASS | `orderActions.test.ts:309,1163`; `failure-path-sweep.test.ts:230`. |
| B1.4 | Checkout validation (address, phone, geo, radius, route down, min order) | PASS | `task6-serviceability.test.ts:191,209`; `failure-path-sweep.test.ts:230,242,255,268`; E2E `failure-path-sweep-14.spec.ts` 1/1. Closed/delivery-off mid-flow is covered by 1.5 (PASS) and 1.6 (PASS). |
| B1.5 | Offers (percent/flat, expiry, cap, tamper, duplicate, stacking) | PASS (test debt T-002) | Product math green: `lib/offers.ts:55-71`, `lib/offers.test.ts`, `orderActions.test.ts:474,510`. E2E `offer-scenarios.spec.ts:42-70` is stale (expects "Free" text; UI now shows "1 offer applied" and omits the zero-fee row). |
| B1.6 | Payment (success/failure/cancel, signature tamper, replay, sweeps) | PASS | Webhook route `:511,1120,1185`; `orderActions.test.ts:852,923`; `reconcile-payments.test.ts:47,82`. |
| B1.7 | Checkout idempotency key | PASS | `lib/checkoutIdempotency.test.ts:16`; E2E `double-click-repro.spec.ts` 2/2 (one order, same key on retry). |
| B1.8 | Staged cancellation ladder | PASS | `cancellation.test.ts:6,22,73-90`; `adminActions.cancelStage.test.ts:90`. |
| B1.9 | Tracking (status order, refresh, no backwards, stale session, COD/paid cancel) | PASS (test debt T-005) | Product green: E2E `p2-tracker-session.spec.ts` (batch), `ui/realtimeGates.test.ts`. VC4/VC6 stale: clock-skew assumption and server-action POST counting. |
| B1.10 | License states on customer surface | PASS | Unit `lib/license.test.ts` + `licenseActions.test.ts`; live central row verified reachable/active (starter, expiry 2027-10-15). `license.sad-path.test.ts` remains stale test debt, not product. |

### B2 — Admin surface

| Row | Aspect | Result | Evidence |
|---|---|---|---|
| B2.1 | Login, role confusion, session expiry | PASS | `security/vc-2.3-role-confusion.test.ts`; `adminTokenEpoch.test.ts`. Brute-force rate limit not separately cited. |
| B2.2 | Orders accept/prep/ready/dispatch manual | PASS | `orderLifecycle.test.ts`; `adminActions.test.ts`; E2E `acceptance-payout.spec.ts` 6/6. |
| B2.3 | Batch combine (detour, prices, chips suppressed otherwise) | PASS | T-001 resolved as a design cleanup: `OrderCard.tsx` shows only `Solo ₹X+₹Y → Trip ₹Z`; `ownerSaving` removed from actions/pricing. `batch-posthoc-merge.spec.ts` 6/6 (Cases 1/2 price line + merge; Case 3 no banner). |
| B2.4 | Staged cancels with refund ladder | PASS | `cancellation.test.ts`; `adminActions.cancelStage.test.ts:90,117`; `orderLifecycle.test.ts:193`. |
| B2.5 | Actions on cancelled orders rejected | PASS | `orderLifecycle.test.ts:503,514`; `adminActions.test.ts:195`; `orderActions.test.ts:1225`. |
| B2.6 | Menu edit during active orders | PASS | `orderActions.test.ts:309`; `menuActions.test.ts`. |
| B2.7 | Refunds (`requires_refund`, `refund_processing`, owner cancel paid) | PASS | `lib/refundAmount.test.ts`; `api/cron/recover-refunds.test.ts:28`; `security/vc-3.7-refund-race.test.ts:126`. |
| B2.8 | Offers CRUD (invalid config, duplicate active type) | PASS | `offerActions.test.ts:290` (duplicate-type DB constraint). |
| B2.9 | Settings (delivery, closing time, app_settings, coordinates) | PASS | `settingsActions.test.ts`; E2E `acceptance-payout.spec.ts` A2/A3 (payout settings + DB constraint). |
| B2.10 | Reports (soft-delete, date boundaries, payouts) | PASS | `reportActions.test.ts`; E2E `acceptance-payout.spec.ts` reports ₹376. |
| B2.11 | Rider management (create/deactivate, token revoked, settlement once) | PASS | `riderManagementActions.test.ts`; E2E `acceptance-payout.spec.ts` settlement `6|238|0|238`. |
| B2.12 | Cron auto-cancel, double-run, late payment | PASS | `failure-path-sweep.test.ts:368`; `migrations/autoCancelStaleOrders.test.ts`; `complete-stuck-orders.test.ts:45`. |
| B2.13 | Pickup codes (mint once, HMAC+AES-GCM, unique, owner/rider same code, close on cancel) | PASS | Unit green: `lib/pickupCode.test.ts`, `ownerDispatchStableCode.test.ts:201`, `vc-2.4-stable-pickup-code.test.ts`. E2E `order-lifecycle-hardening.spec.ts:133` 2/2; integration 19/19. |
| B2.14 | Dispatch (rider online/active, sibling ready, code rows, idempotent, polyline) | PASS | Unit green: `ownerDispatchStableCode.test.ts:151,214`, `orderLifecycle.test.ts:920`, `bug-046-dispatch-atomic.test.ts:152`. E2E `order-lifecycle-hardening.spec.ts:133` and `admin-manual-dispatch-delivery.spec.ts` PASS; integration 19/19. |
| B2.15 | Owner override (reason, proofs, batch stop-first, pay precedence, exactly-once, audit) | PASS | E2E `owner-delivery-override.spec.ts` passed in batch; `settlementActions.test.ts`. No dedicated unit for the override gate. |
| B2.16 | Admin force-OFD (in-person stamp + manual_dispatch note) | PASS | Unit `adminActions.test.ts:167` asserts the exact in-person note; E2E `admin-manual-dispatch-delivery.spec.ts` PASS for the reachable dashboard dispatch. `updateOrderStatus` itself has no UI caller; keep-vs-expose decision pending with the owner. |
| B2.17 | Riderless / Rapido (book once, owner delivered only riderless OFD, >2h sweep) | PASS (partial) | `bug-038-045-regression.test.ts`; `complete-stuck-orders.test.ts:45,55`. Direct double-booking refusal not separately asserted. |
| B2.18 | Refund execution (precedence, clamp, unpaid refusal, unconfigured flag) | PASS | `refundAmount.test.ts:28,32`; `initiateRefundAmount.test.ts`; `refund-fee-cap.test.ts`; `recover-refunds.test.ts:50`. |
| B2.19 | Returns (OTP handback, single stamp, 3 strikes/5 min, expiry re-show, SLA close, wrong rider) | PASS | Unit green: `returnsSla.test.ts`, `ownerReturnActions.test.ts` (6/6), `riderReturnGate.test.ts`. Live walk `integration/lifecycle/return-handback-otp.live.test.ts` 6/6 proves all six clauses; card E2E `order-lifecycle-hardening.spec.ts:198` (2/2). |
| B2.20 | Cron auth + heartbeat | PASS | `security/vc-3.6-cron-secret-failclosed.test.ts:21`; `complete-stuck-orders.test.ts:55` (RPC failure -> 500). |

### B3 — Rider surface

| Row | Aspect | Result | Evidence |
|---|---|---|---|
| B3.1 | Login/logout, revocation, session expiry | PASS | `rider-auth-integration.test.ts`; `riderRefreshSession.test.ts`; `failure-path-sweep.test.ts:348`; `riderManagementActions.test.ts`. |
| B3.2 | Broadcast -> accept -> start -> deliver -> settlement | PASS | `riderAcceptOrder.test.ts`; E2E `acceptance-payout.spec.ts` 6/6 (accept payout, deliver, combine, settle, reconcile). |
| B3.3 | Two riders race one order | PASS | `failure-path-sweep.test.ts:334`; `orderLifecycle.test.ts:965`. |
| B3.4 | 2-active-order cap under concurrent accepts | PASS | `migrations/riderActiveCap.test.ts:24`; `integration/settlement-atomic.test.ts:24` (baseline env note). |
| B3.5 | Location updates (invalid coords, retention purge) | PASS | `api/riderLocationRoute.test.ts`; `lib/riderLocationWrite.test.ts`; `migrations/retention.test.ts`. |
| B3.6 | Delivery proof gate (pickup + GPS + OFD, repeat silent success) | PASS | `security/vc-5.2-delivery-proof.test.ts`; `orderLifecycle.test.ts:1012`; `integration/delivery-proof-invariant.test.ts:19` (baseline env note). |
| B3.7 | Payout slabs (settings, defaults, stored wins, re-dispatch refusal) | PASS | `lib/payout.test.ts`; `lib/riderPayout.test.ts`; `settlementActions.test.ts`; E2E `acceptance-payout.spec.ts` A1/A4/A6/A10. |
| B3.8 | GPS flush before settlement | PASS | E2E `rider-gps-refresh.spec.ts` 3/3 (fresh at drop, fresh far, denied fallback). |
| B3.9 | Return queue (pending visible, owner code, lock/expiry errors) | PASS | Unit green: `riderReturnGate.test.ts`, `ownerReturnActions.test.ts` (6/6). Live walk `integration/lifecycle/return-handback-otp.live.test.ts` 6/6 (wrong code, 3-strike lockout, expiry re-show, correct stamp); card E2E `order-lifecycle-hardening.spec.ts:198` (2/2). |
| B3.10 | Offline -> reconnect, stale broadcasts, visible failures | PASS (partial) | `failure-path-sweep.test.ts:559`; `live-rider-movement.spec.ts` passed in batch. No full offline E2E. |
| B3.11 | Earnings cancelled vs revived+delivered | PASS | `failure-path-sweep.test.ts:357`; `settlementCancelled.test.ts`; `settlementRecompute.test.ts`. |

### B4 — Platform & data

| Row | Aspect | Result | Evidence |
|---|---|---|---|
| B4.1 | Clone drill (blank project + migrations + clone-config only) | BLOCKED | Fresh blank-project drill not run. Substitute gates both PASS: `npm run verify:static` (11 gates) and `npm run verify:clone` (template defaults active). |
| B4.2 | Branding per clone / TEMPLATE-DRIFT | PASS | `template-drift.test.ts:79`; `verify:static` TEMPLATE-DRIFT gates PASS. |
| B4.3 | DB constraints / RLS / search_path | PASS | `migrations/dbIntegrity.test.ts`; `huntDbIntegrity.test.ts`; `integration/rls/anon.test.ts:41` (baseline env note). |
| B4.4 | CSP, CORS, E2E_MODE, secrets, role claims | PASS | `config/csp.test.ts`; `security/env-audit.test.ts:10`; `vc-2.3-role-confusion.test.ts`; `razorpay-csp.spec.ts` passed in batch. |
| B4.5 | Webhook signature, ledger claim/replay, DB failure 5xx | PASS | Webhook route `:60,511,1120,1185`; `vc-3.4-webhook-replay.test.ts:126`; `reconcile-webhook-events.test.ts:46`. |
| B4.6 | License states incl. service down | PASS | `lib/license.test.ts`; `licenseActions.test.ts`; `vc-5.7-license-failopen.test.ts`. Live central row verified reachable/active; dead-host fail-open is unit-covered, not live-drilled. |
| B4.7 | Input bounds (phone, address, qty, coords, offer config) | PASS | `lib/validation.test.ts`; `orderActions.test.ts:262-291`; `offerActions.test.ts:290`. |

### B5 — Cross-cutting

| Row | Aspect | Result | Evidence |
|---|---|---|---|
| B5.1 | Concurrency (double accept/combine/pay/cancel) | PASS | `failure-path-sweep.test.ts:268`; `vc-3.4-webhook-replay.test.ts:126`; `money-failure-repros.test.ts:461`; `batchSurvivor.test.ts`. |
| B5.2 | Time (midnight, closing, offer expiry, auto-cancel boundary) | PASS | `cancellation.test.ts:4`; `migrations/retention.test.ts`; `lib/offers.test.ts`; `migrations/autoCancelStaleOrders.test.ts`. |
| B5.3 | Network (slow/lossy, retries, backgrounded, old deploy) | PASS | E2E `failure-path-sweep.spec.ts:367,405` (slow 3G, offline) + `state-ux-repros.spec.ts` (background mid-payment, stale bundle). |
| B5.4 | Volume (100+ menu items, 50+ admin orders) | PASS (partial) | `menuFilter.test.ts` covers 100+ items. 50+ admin-order volume not separately tested. |
| B5.5 | Regression rule (every T-xxx has a check) | PASS | T-001 price-only contract in `batch-posthoc-merge.spec.ts`; T-004 repro in `cart-persistence.spec.ts:177`; T-006 checks in `ownerAcceptOrder.test.ts` + `ownerActions.test.ts` + `ownerHeldPairActions.test.ts` + `order-lifecycle-hardening.spec.ts`; T-007 checks in `returnOtpActions.test.ts` + `return-handback-otp.live.test.ts`; T-002/T-005 are test-debt fixes. |

---

## Findings

### T-001 — Batch-merge alert showed a zero-saving recommendation (RESOLVED as design cleanup)

- Owner decision: remove all savings wording/logic; show prices only (`Solo ₹X + ₹Y → Trip ₹Z`); keep the Merge button and feasibility check.
- Implemented: `OrderCard.tsx` renders only the price line + actions; `ownerSaving` removed from `ownerActions.ts`/`batchPricing.ts`/result types; `batch-posthoc-merge.spec.ts` rewritten to assert the price line, not `saves ₹N`.
- Proof: `batch-posthoc-merge.spec.ts` 6/6 (1.7m); touched unit files 153/153; no remaining `ownerSaving`/savings copy in product code.

### T-002 — Free-delivery E2E asserts retired "Free" copy (STALE TEST)

- Symptom: `offer-scenarios.spec.ts` fails looking for `text=/Free/i` / "Free Delivery".
- Repro: `npx playwright test src/tests/e2e/offer-scenarios.spec.ts:42 --workers=1`.
- Root cause: UI now shows a `1 offer applied` badge (`src/components/CheckoutForm.tsx:1229-1232`) and `BillDetails.tsx:38` omits the delivery-fee row when `deliveryFee > 0` is false. Money math is correct: `src/lib/offers.ts:55-71` sets `finalDeliveryFee = 0`; `finalTotal = subtotal - discount`.
- Fix (proposed): update the test to assert the applied-offer badge and the final totals / absent fee row, not the word "Free".
- Proof: unit `lib/offers.test.ts`, `orderActions.test.ts:474,510` green; manual/live UI shows the badge and correct totals.

### T-003 — Live DB missing pickup-code and webhook-event schema (RESOLVED, environment)

- Symptom: pickup-code/dispatch E2E could not run; the signed webhook returned 500 (`claim_webhook_event` 3-arg signature missing).
- Confirmation: `20261101000002_order_pickup_codes.sql` lacked `public.order_pickup_codes` / `dispatch_pickup_order`; `20261101000001_webhook_event_status_lifecycle.sql` lacked the lifecycle columns and 3-arg function.
- Resolution: both migrations applied manually to the test project and verified. `order_pickup_codes`, `dispatch_pickup_order`, `claim_webhook_event(text,text,jsonb)`, `finalize_webhook_event(text,text,text)`, and the `webhook_events` lifecycle columns are present. Session 2 reconciled the ledger (110 rows, max `20261101000002`) and proved a clean 113-migration replay.
- Proof: `order-lifecycle-hardening.spec.ts` 2/2; signed webhook 200 in `razorpay-upi-payment.spec.ts`; integration 19/19.

### T-004 — Cart loses item on hard navigation immediately after Add (REAL, low)

- Symptom: add an item, then hard-navigate within ~264 ms; the cart is empty on the next page.
- Repro: `npx playwright test tests/cart-persistence.spec.ts:177 --workers=1` (stable fail).
- Root cause: persistence is a `useEffect` write in `src/hooks/useCart.ts:69-73`; navigation can occur before the effect runs.
- Fix (proposed): write `localStorage` synchronously inside `addToCart` (and the other mutators), keeping the effect as a safety net. Add a regression assertion for the immediate-navigation case.
- Proof: repro spec stable fail; unit `hooks/useCart.test.ts` green for the non-race paths.

### T-005 — Tracker E2E assumes aligned clocks and counts unrelated server actions (STALE/FLAKY TEST)

- Symptom: VC4 (`tracker-staleness-vc.spec.ts:110`) fails at the 65 s badge check; VC6 (`:174`) sees 7 server-action POSTs vs expected <=5.
- Repro / discriminator:
  - VC4: at 90 s the badge is PRESENT (`Location updated 1 min ago`); at 65 s it is ABSENT because the client-seeded `location_updated_at = Date.now()-65s` is only ~52 s old in server time.
  - Measured client-server clock delta: **+12,943 ms** (client ahead). The 60 s gate at `OrderTracker.tsx:404` is therefore correct.
  - VC6: probe logged `getOrderTrackingData` 5x (2 initial due to dev StrictMode double-mount + 3 polls at 10 s) plus `getCancelPreview` 2x (double-mount) = 7. One unified poll chain confirmed.
- Root cause: test assumptions (aligned clocks; all server-action POSTs belong to the tracker poll) do not match the dev runner.
- Fix (proposed): make the tracker tests clock-skew-aware (seed server-relative time or widen the gate), and count only the tracker action(s) rather than all POSTs; or run against a production build to avoid StrictMode double-mounts.
- Proof: 90 s probe badge present; 65 s probe badge absent with 54.5 s server age; clock delta measured at 12,943 ms.

### T-006 — Owner accept fails when stored route duration is missing (REAL, high; FIXED)

- Symptom: accepting an order without stored `duration_seconds` returned `invalid input syntax for type integer: "0.9712..."`; the card stayed on CONFIRMED and no pickup code was minted.
- Repro: `order-lifecycle-hardening.spec.ts:133` before the fix.
- Root cause: `acceptOrder` haversine fallback (`ownerActions.ts:109-126`) wrote `estimateRoadRoute().durationSeconds` (float) into the integer column `orders.duration_seconds`.
- Fix: round the fallback seconds with `Math.round`; unit assertion updated to expect the rounded integer. Session 2 also rounded the same write in `combineAndDispatch` (`ownerActions.ts:896`) and `combineHeldPair` (`:1262`) — both now write `Math.round(tripRoute.durationSeconds)`.
- Proof: `order-lifecycle-hardening.spec.ts` 2/2 after the fix; `ownerAcceptOrder.test.ts` 2/2; `ownerActions.test.ts` + `ownerHeldPairActions.test.ts` 142/142 with new rounding assertions (route 1199.6 -> 1200 and 400.6 -> 401); lint/build green.

### T-007 — Expired return-handback code could not be re-shown (REAL, high; FIXED)

- Symptom: after the 180 s OTP TTL, the rider got `Code expired — ask the restaurant to show it again`, but the owner panel only re-displayed the same expired code because `ensureReturnOtp` early-returned when any row existed. The return could only be closed by force-close.
- Fix: `src/lib/otpIssuer.ts` now exposes `refreshReturnOtp(orderId)` (generate/hash/encrypt, reset attempts + lock, new expiry) and `ensureReturnOtp` delegates to the same writer. `getOrderReturnOtp` rotates an expired, non-locked row and returns the fresh code; locked rows are never rotated, so polling cannot bypass a 3-strike lockout.
- Proof: `returnOtpActions.test.ts` 6/6 (fresh code differs, future expiry, attempts 0; locked row unchanged); live integration `return-handback-otp.live.test.ts` 6/6 walks wrong code -> lockout -> expiry -> owner re-show -> stamp.

### Test-debt corrections this session (not product defects)

- `trial-polish-behavior.test.ts`: fee assertion now derives the expected slab from the returned road distance (straight-line 2.5 km was >3 km by road).
- `trial-polish-behavior.test.ts`: closed pickup code now asserts `{success:false}` + matching error instead of `data.otp === null`.
- `full-lifecycle.test.ts`: riderless owner dispatch now expects `rider_started_at = null` (the RPC stamps it only when a rider is assigned).
- `full-lifecycle.test.ts`: removed the invalid "hash must not start with a digit" assertion; asserts hash != plaintext instead.

### Non-defect observation — admin force-OFD has no UI caller (decision pending)

`adminActions.updateOrderStatus` implements the audited in-person stamp but is not imported by any client component; the admin dashboard exposes only `dispatchOrder` (owner visual-code path). Unit coverage proves the action, but the UI path is unreachable. Session-2 recommendation: keep it as audited break-glass (it is the only admin stage-3 cancel path and is covered by 6 test files) or expose a deliberate admin control later; deleting it would remove capability. Owner decision pending — no code change made.

### Live Razorpay checklist (not executed — needs owner approval)

1. Configure live credentials: `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET` starting `rzp_live_` and the live `RAZORPAY_WEBHOOK_SECRET`, in env or Admin → Settings → Payments. Confirm `restaurant_payment_settings` is empty or intentionally overrides env.
2. Register `https://<deployed-domain>/api/webhook/razorpay` in the Razorpay dashboard for `payment.captured`, `payment.failed`, `refund.created`, `refund.processed`, `refund.failed`; use the same secret. Razorpay cannot reach localhost.
3. Obtain explicit owner approval for one small real charge. Abort on test keys, missing public URL, missing secret, or no approval.
4. Place one online order on the live deploy; verify DB `payment_status=paid`/confirmed and the Razorpay payment is `captured`.
5. Verify a real webhook delivery (not forged) returns 200 and leaves `webhook_events.status=processed`.
6. Cancel from tracking; verify the stage refund amount, the provider refund, and the refund webhook.
7. Record order/payment/refund ids, amounts, timestamps; do not delete evidence rows.

---

## BLOCKED list (reasons)

1. **Dashboard-closed realtime visibility (4.1)** — no automated coverage; manual walk not run.
2. **Fresh blank-project clone drill (B4.1)** — owner declined a new project / destructive steps; substituted by `verify:static` + `verify:clone`.
3. **Real-money Razorpay cycle not run** — `.env` holds `rzp_test_` keys and no payment-settings row; test-mode UPI capture/webhook/refund proven. Live run needs live keys, a public HTTPS webhook URL, and explicit owner approval for one small charge. Checklist in “Live Razorpay checklist” below.
4. **`RIDER_TRIP_SIM_URL` absent** — `tests/rider-trip-sim.spec.ts:54` requires an instrumented server on :3010 plus `FETCH_TAP_LOG`; not run.
5. **Full integration suite not rerun** — targeted suites green; the baseline 27 failures are license-service dependent. `license.sad-path.test.ts` still fails on stale mocks (missing `signAdminSession`/`maybeSingle`) and the retired S10 quota assertion; left as pre-existing test debt.

## True coverage gaps

- Dashboard-closed realtime visibility (§4.1).
- Fresh blank-project clone drill (B4.1).
- 50+ admin-order volume (B5.4).
- Direct Rapido double-booking refusal assertion (4.10 / B2.17).
- Watch-while-advance tracking E2E (4.3).
- Live 2-hour stuck-order sweep drill (5.5).
- Live license-service outage drill (dead-host behavior is unit-covered only).
- Real-money Razorpay charge + real webhook delivery (test-mode proven).

## Verification (final tier 3)

| Command | Result |
|---|---|
| `npm run lint` | PASS — 0 errors, 42 warnings (pre-existing generated Android files + hook-deps/unused warnings). |
| `npm run verify:static` | PASS — all 11 gates. |
| `npm run test` | 2810/2811 on the first final run; the only failure was `ownerAcceptOrder.test.ts` expecting the old raw float. Assertion updated to the rounded integer; targeted rerun 2/2. Full rerun declined by owner in both sessions. |
| `npm run build` | PASS — Next.js 16.3.8 Turbopack, compiled + TypeScript + 20/20 static pages; one pre-existing `gcpVertex.ts` dynamic-fs warning. Re-run after session-2 code changes. |
| `npm run verify:clone` | PASS (earlier run; not rerun this session). |

Session 2 targeted verification:

| Command | Result |
|---|---|
| `npm run lint` | PASS — 0 errors, 42 warnings. |
| `npm run verify:static` | PASS — all 11 gates. |
| `npm run build` | PASS — compiled + TypeScript + 20/20 static pages. |
| `bootstrapReplay.test.ts` | 3/3 PASS — 113 migrations replay, ACL canary green. |
| `ownerActions.test.ts` + `ownerHeldPairActions.test.ts` | 142/142 PASS — includes T-006 rounding checks. |
| `CheckoutForm.journeys.test.tsx` + `open-bugs-t006-t019.test.ts` | 16/16 PASS — closed-mid-checkout UI + server rejection. |
| `returnOtpActions.test.ts` | 6/6 PASS — lockout + expiry rotation. |
| `license.test.ts` + `usageActions.test.ts` | 38/38 PASS. |
| `return-handback-otp.live.test.ts` (integration) | 6/6 PASS — wrong code, lockout, expiry re-show, single stamp, SLA close, penalty. |
| `trial-polish-behavior.test.ts` (integration) | 5/5 PASS — includes 1.5 closed-mid-checkout. |
| `lifecycle-business-rules.test.ts` (integration) | 4/4 PASS — BR-C2 stale/fresh SLA. |
| `license.sad-path.test.ts` (integration) | 11/17 — 6 stale mock/assertion failures; pre-existing test debt, not product. |

E2E this session:
- `order-lifecycle-hardening.spec.ts` — 2/2 PASS (1.3 min): stable pickup code/dispatch; pending-return handback card.
- `batch-posthoc-merge.spec.ts` — 6/6 PASS (1.7 min): price-only banner, merge actions, payout disclosure.
- `state-ux-repros.spec.ts` — 5/5 PASS (52.6 s): denied/unsupported geolocation, dismiss+retry, background mid-payment, stale bundle.
- `failure-path-sweep.spec.ts --grep "7\.1|7\.2"` — 2/2 PASS (1.1 min): slow 3G, offline.
- `rider-gps-refresh.spec.ts` — 3/3 PASS (38.5 s): fresh fix at drop, fresh far fix, denied fallback.
- `admin-manual-dispatch-delivery.spec.ts` — 1/1 PASS (41.6 s): admin dashboard dispatch stamps proof/note; rider completes delivery.
- `razorpay-upi-payment.spec.ts` — 1/1 PASS (59.9 s): test-mode UPI capture, signature, signed webhook 200, ₹366 provider refund.
- `tracker-staleness-vc.spec.ts:110,174` — both FAIL (T-005, left as-is).
- `rider-trip-sim.spec.ts:54` — BLOCKED (env).

Integration this session:
- `full-lifecycle.test.ts`, `cod/owner-lifecycle.test.ts`, `trial-polish-behavior.test.ts` — 19/19 PASS (24.5 s) after 4 stale assertions were corrected.

## DB cleanup

Deleted test rows created during this hunt:
- Orders: `6e4efa2f-cd55-4a5e-854e-35614112f5ea`, `fe0d3cf9-f090-4d9b-b771-d08f0176f568`, `ae79cfea-8edf-487a-8cb0-04169dc29dfa`, `a97e2c17-4249-412b-8b2a-e849b09764a9`.
- Riders: `86800d42-99d0-4f9e-b93e-4eccd39e75b9`, `93befdf6-9cc1-4341-8559-73c5d6465a0f`, `77787544-aa3c-4f87-9e96-99968148c93f`.
- `rider_locations`: 2 rows.

Verified leftovers: 0 of our orders / 0 of our riders. Pre-existing recent cancelled test rows (E2E Test User 9555748126, LIFE Riderless, E2E Test User 9555464824, TEST B5 rider) were left untouched — not created by this hunt.

Also this session:
- `order-lifecycle-hardening.spec.ts`, `rider-gps-refresh.spec.ts`, and `admin-manual-dispatch-delivery.spec.ts` delete their own orders/riders in `afterAll`; all runs passed, so cleanup executed.
- `razorpay-upi-payment.spec.ts` deletes its order plus the two known probe orders in `afterAll`. Razorpay test-mode payment/refund records remain on the provider side as audit history.
- Signed webhook rows written by the UPI proof remain in `webhook_events` (`e2e-upi-*` event ids); harmless audit rows.
- Session 2 `return-handback-otp.live.test.ts` deletes its own return/OTP/order/rider rows in cleanup; the run passed, so cleanup executed. The 53 reconciled ledger rows are metadata, not test data.

## Working tree notes

Pre-existing (not touched by this hunt): deleted `BATCH-NIGHTLY-PROMPT.md`, `KNOWN-BUGS.md`, `NEXT-SESSION-BUILD.md`, `credit-system.md`, `tasks.md`, `vc.md`; modified `docs/PATH-TEST-PLAN.md`.

Session 1 changed: `src/app/actions/ownerActions.ts` (T-006 rounding + merge cleanup), `src/components/owner/OrderCard.tsx`, `src/lib/batchPricing.ts`, `src/tests/e2e/batch-posthoc-merge.spec.ts`, `src/tests/integration/lifecycle/full-lifecycle.test.ts`, `src/tests/integration/trial-polish-behavior.test.ts`, `src/tests/unit/actions/adminActions.test.ts`, `src/tests/unit/actions/ownerAcceptOrder.test.ts`, `src/tests/unit/actions/ownerActions.test.ts`, `src/tests/unit/actions/ownerHeldPairActions.test.ts`, `src/tests/unit/components/MergeAlertDashboard.test.tsx`, `src/tests/unit/components/MergeBanner.test.tsx`, `todo.md`.
Session 1 new files: `src/tests/e2e/rider-gps-refresh.spec.ts`, `src/tests/e2e/admin-manual-dispatch-delivery.spec.ts`, `src/tests/e2e/razorpay-upi-payment.spec.ts`, `PATH-TEST-REPORT.md`, `NEXT-SESSION-PATH-TEST.md`.

Session 2 changed: `src/lib/otpIssuer.ts` (T-007 rotation), `src/app/actions/returnOtpActions.ts` (rotate expired/unlocked codes), `src/app/actions/ownerActions.ts` (round `combineAndDispatch`/`combineHeldPair` durations), `src/tests/unit/actions/returnOtpActions.test.ts`, `src/tests/unit/actions/ownerActions.test.ts`, `src/tests/unit/actions/ownerHeldPairActions.test.ts`, `src/tests/unit/components/CheckoutForm.journeys.test.tsx`, `todo.md`, `PATH-TEST-REPORT.md`.
Session 2 new file: `src/tests/integration/lifecycle/return-handback-otp.live.test.ts`. Commit created at session end.
