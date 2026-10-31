# Refund/Cancellation Bug Report — `feat/refund-payment-core-fixes`

**Worktree:** `.worktrees/refund-core-fixes` · **Date:** 2026-10-26
**Method:** Proof by execution — stateful fake DB + provider mocks (Vitest). Every claim below was reproduced by a passing test against current code, not by code inspection alone.
**Artifacts:**
- `src/tests/unit/actions/refund-issue-crosscheck.test.ts` — 5 tests (round 1)
- `src/tests/unit/actions/refund-issue-crosscheck2.test.ts` — 6 tests (round 2)

All 11 tests pass against current code = all 11 bugs are live. No source files were modified; only the two test files were added.

---

## Business rules (from `.planning/`, `docs/plans/2026-10-18-order-lifecycle-hardening-PLAN.md`, `batch_todo.md`)

| Rule | Source |
|------|--------|
| Stage 0: full refund · Stage 1: total − fee · Stage 2: food incl. GST, **delivery fee kept** · Stage 3: food excl. GST (base), **delivery fee + food GST kept** | `src/lib/cancellation.ts:43-65`, PLAN.md:34-41 |
| Rider always paid in full on late customer cancel; delivery fee never refunded after dispatch | PLAN.md:21 |
| `cancellation_refund_amount`: `null/undefined` → legacy full residual · `0` → explicit zero entitlement · positive → clamped to residual minus already-refunded | `src/lib/refundAmount.ts:20-51` |
| Atomic claim `requires_refund/paid → refund_processing` before any provider refund (exactly-once) | `src/lib/refundExecution.ts:110-122` |
| P4: never auto-refund delivered/non-cancelled · P5: partial refund must not escalate to full · P11: cancelled+paid never stranded | `batch_todo.md:64-84` |
| HUNT-014: provider unreachable is NOT proof of no-refund — never drop a possibly-existing refund | `ownerActions.ts:1362-1367` |
| Cron: `/api/cron/recover-refunds` every **10 min** (vercel.json); stale grace 30 min (`REQUIRES_REFUND_GRACE_MINUTES`) | `src/app/api/cron/recover-refunds/route.ts`, `ownerActions.ts:1264` |

---

## Bugs

### BUG-1 — `.is('rider_id', <uuid>)` breaks every stage-2/3 customer cancel (compile + runtime)
**Location:** `src/app/actions/orderActions.ts:1113`
**Bug:** `.is()` (PostgREST `is.` operator) only accepts `null`/`true`/`false`. Passing a string UUID:
- fails `npx tsc --noEmit`: `error TS2769: No overload matches this call` at 1113:23 (verified);
- at runtime, PostgREST rejects the filter (`PGRST100`), so **every rider-assigned customer cancel fails** with a DB error.

**Proof:** Round-2 NEW-D tests — PostgREST-faithful fake: stage-2 cancel (rider set) → `{success:false, PGRST100}`; control (rider null) → `{success:true}`.
**Fix sketch:** conditional chain — `.eq('rider_id', order.rider_id)` when set, `.is('rider_id', null)` when null.
**Severity:** Blocker (feature-breaking + build-breaking).

### BUG-2 (NEW-A) — Cron marks order `refunded` with ZERO money moved
**Location:** `src/app/actions/ownerActions.ts:1416-1417, 1468-1473`
**Bug:** `refundAmount`/`alreadyRefundedPaise` are hoisted with default `0`. If the first `razorpay.payments.fetch` inside `try` throws (network or the `Invalid captured amount` guard at 1428), `refund()` is never reached and the hoisted values stay 0. The catch's verify fetch then succeeds reporting `amount_refunded = 0` → `newlyRefunded = 0` → `0 >= refundAmount(0)` is **true** → order marked `refunded`. Money never returned; DB claims refunded. This is the inverse of HUNT-014: "provider state unknown" treated as "provider confirmed".
**Proof:** Round-2 NEW-A test — first fetch throws, verify succeeds with 0 refunded → update to `refunded` present, `refund()` never called, no rollback.
**Fix sketch:** require `refundAmount > 0` before the `>=` close-out; when `refundAmount === 0` because the first fetch failed, keep `refund_processing` for the next sweep.
**Severity:** Critical (silent money loss).

### BUG-3 (NEW-B) — Partial refund marked fully refunded; remainder lost
**Location:** `src/app/actions/ownerActions.ts:1338-1344`
**Bug:** First sweep (`refund_processing` recovery) marks `refunded` on `payment.amount_refunded > 0` alone — no comparison against the stored entitlement, and `cancellation_refund_amount` is not even selected (line 1283). A 4000-of-24000 paise refund is closed as fully refunded; the remaining 20000 paise is never retried. Violates P5.
**Proof:** Round-2 NEW-B test — partial provider state → `refunded` written, no top-up `refund()`.
**Fix sketch:** select `cancellation_refund_amount`; mark `refunded` only when `amount_refunded >= entitlement` (or full residual for legacy rows); otherwise keep `refund_processing` — the next sweep tops up via `resolveRefundAmountPaise` subtraction.
**Severity:** Critical (money loss), pre-existing but on the touched flow.

### BUG-4 — Zero-refund paid order stuck in `requires_refund`
**Location:** `src/app/actions/orderActions.ts:1100-1102` vs `1205`
**Bug:** `payment_status: 'requires_refund'` is set in the primary payload whenever `payment_status === 'paid'`, regardless of amount. The immediate-refund gate at 1205 requires `refundAmount > 0`, so with a ₹0 entitlement (e.g. discount covers all food at stage 2; delivery fee non-refundable) the order sits in `requires_refund` until the cron resolves it. Impact: wrong owner-dashboard state for 30-40 min (cron computes 0 → marks refunded); not money loss.
**Proof:** Round-1 Issue 3 test — stage-2 paid order with discount ≥ subtotal → payload has `requires_refund`, `executeRefund` never called.
**Fix sketch:** set `requires_refund` only when `refundAmount > 0`.
**Severity:** Medium (status correctness / support noise).

### BUG-5 — Two DB updates for pending-captured payments; flip failure strands the money
**Location:** `src/app/actions/orderActions.ts:1104` (primary) vs `1183-1196` (flip); `refundExecution.ts:43-45`
**Bug:** Primary update leaves `pending`; a second guarded update flips pending→requires_refund. (a) Extra round-trip. (b) If the flip write fails, `moneyCaptured` is computed from the stale in-memory snapshot (1204: `pending && razorpay_payment_id`), `executeRefund` is called, re-fetches the row — still `pending` — and returns "No payment to refund". DB stays `pending` + captured payment id: **no sweep watches `pending`**, so the money is stranded until a webhook/verify lands, while the customer is told "refund flagged for retry" though nothing was flagged. Violates P11.
**Proof:** Round-1 Issue 4 test (two updates observed) + Round-2 NEW-C test (flip errors → DB stays `pending`, warning claims retry queued).
**Fix sketch:** fold the flip into the primary `updatePayload` (single atomic write, condition known from the SELECT: non-COD + pending + payment id); make `moneyCaptured` depend on the DB-confirmed post-update state; if the flag truly can't land, return a warning that says the money is unflagged (honest copy).
**Severity:** High (stranded captured money).

### BUG-6 — Return-leg failure warning overwritten
**Location:** `src/app/actions/orderActions.ts:1175-1177` (set) vs `1210-1212, 1218-1220` (overwrite)
**Bug:** A stage-3 cancel with both a failed `order_returns` insert AND a thrown/failed immediate refund overwrites `refundWarning` with the refund-retry message — the "rider return leg missing" notice never reaches the customer or support.
**Proof:** Round-1 Issue 5 test — final `warning` contains refund text only; return-leg text absent.
**Fix sketch:** accumulate warnings (array → join) instead of assignment.
**Severity:** Medium (operational blindness for manual pickup coordination).

### BUG-7 — Refund warning lost on page refresh
**Location:** `src/components/OrderTracker.tsx:136` (useState only), rendered at 369-377; track page (`src/app/track/order/[id]/page.tsx:192-213`) never passes payment state; `getOrderTrackingData` DOES fetch `payment_status` (`trackActions.ts:251`).
**Bug:** `cancelWarning` lives only in React state set from the `onCancel` response. On reload it is `null` — a customer whose refund was queued for retry sees nothing.
**Proof:** Round-1 Issue 6 test (component/page source assertions) + prop trace.
**Fix sketch:** derive the amber notice from server state on mount/poll: `order.payment_status === 'requires_refund' || 'refund_processing'` → pass `payment_status` as a prop and render a persistent notice.
**Severity:** Medium (UX/trust).

### BUG-8 (NEW-E) — UI free-window countdown hardcoded, drifts from server env
**Location:** `src/components/OrderTracker.tsx:153` (`30000` hardcoded) vs `src/lib/cancellation.ts:4` (`envInt('CANCEL_FREE_WINDOW_SECONDS', 30)`)
**Bug:** With `CANCEL_FREE_WINDOW_SECONDS=60`, at t=45s the server computes stage 0 (full refund, source of truth) while the UI countdown formula yields 0 → UI shows the late-cancel "refund may be partial" copy, contradicting the server.
**Proof:** Round-2 NEW-E test — env=60: `resolveCancelStage` → stage 0 at 45s; UI formula → 0; source contains hardcoded 30000.
**Fix sketch:** server passes the free-window seconds (prop from serverNow/env-derived constant) instead of hardcoding.
**Severity:** Low (config drift, misleading copy).

### BUG-9 (correction of the other agent's Issue 2) — cron rollback when verify also fails
**Location:** `src/app/actions/ownerActions.ts:1487-1499`
**Claim was:** "double refund risk". **Correction (verified):** a double PAYMENT refund is actually prevented — every retry re-fetches the payment and `resolveRefundAmountPaise` subtracts fresh `amount_refunded`, so the cron can never over-refund. The real defects here are: (a) code/comment contradiction — the comment says "keep refund_processing until next sweep" while the code rolls back to `requires_refund`; (b) an unnecessary retry-loop; (c) the genuinely dangerous false-positive path is BUG-2 above.
**Proof:** Round-1 Issue 2 test — when both `refund()` and verify fetch throw, status rolls back to `requires_refund` (rollback is outside the verify try/catch, comment mismatch).
**Fix sketch:** keep `refund_processing` when the verify fetch itself failed; roll back only when verify SUCCEEDS and confirms nothing moved.
**Severity:** Low-Medium (loop churn, comment/code drift).

### Test-coverage gaps in `src/tests/unit/lib/refundAmount.test.ts` (hardening backlog, not bugs)
Missing edge tests: `storedRefundRupees = NaN` · `paymentAmountPaise = 0 / negative / Infinity` · `alreadyRefundedPaise` non-finite · over-refund data (`alreadyRefunded > payment.amount`) · stored `0` with prior partial refund · paise-rounding boundary (`stored 0.01`).

---

## Recommended fix order (next session, TDD)

1. **BUG-1** — conditional `.eq/.is` (one-liner; unblocks the runtime path; `tsc` goes green).
2. **BUG-2** — `refundAmount > 0` guard in cron close-out (stops silent money loss).
3. **BUG-3** — entitlement-aware close-out in first sweep (select + compare).
4. **BUG-4 + BUG-5 + BUG-6** — one coherent `cancelOrder` patch: single atomic `requires_refund` decision in the primary payload, DB-confirmed `moneyCaptured`, honest warnings, accumulated warning array.
5. **BUG-7 + BUG-8** — UI: `payment_status`-derived persistent notice + env-driven free window.

**TDD protocol per bug:** the matching proof test is red-by-design — first update its assertion to the FIXED contract (red), implement the fix (green), then Tier 1 (`npm run lint` + targeted `npx vitest run`), Tier 2 (`npm run build`) after the cancelOrder patch, Tier 3 before commit. Constraint reminders: no restaurant-specific values; keep `restaurant_id`/multi-tenant doors; `src/lib/razorpay.ts` and auth code require explicit approval and are NOT touched by any of these fixes.

**Regression gates:** after all fixes, re-run both crosscheck files (inverted to fixed-contract assertions) + full unit suite.

---

## POST-FIX DISCOVERY (2026-10-26, real test-mode gateway)

### BUG-10 — gross refund 400s were merchant balance insufficiency (NOT a fee cap)
**Location:** src/lib/refundExecution.ts (catch path) + ownerActions stale-sweep catch.
**What actually happened:** payment pay_TsVjbRSPZt743x (order d3bd8862, 63500p) rejected the
gross refund with 400 BAD_REQUEST_ERROR while the Razorpay test-mode merchant balance was low.
Earlier hypothesis of a "fee/tax refundable cap" was WRONG: once the balance recovered, the
full remaining 1726p refund succeeded (rfnd_TsYWbaqPO2fuFY) — the provider accepts refunds of
the full captured gross; fees are not deducted from refunds.
**Fix shipped:** no cap, no close-with-shortfall. `providerMaxRefundablePaise` and the
shortfall-close logic were REMOVED. A failed gross refund stays `requires_refund` and retries
on the next sweep; the only top-up is the provider's gross residual when an external partial
refund landed meanwhile (amount_refunded diff). The order closes `refunded` only when the
provider has actually paid the full entitlement.
**Proof:** src/tests/unit/actions/refund-fee-cap.test.ts (CASE A/B for executeRefund and the
cron sweep: no double refund, no shortfall close, full gross retried).
**Severity:** resolved — refunds are self-healing; the earlier "never closes" state only
existed while the merchant balance was exhausted.
