# Invisible-Path Audit + Tier-4 Run — Report (2026-10-09)

Audit brief: adapted from the go4bite threat-model prompt.
Method: direct verification with quoted code. Subagent parallelization was
attempted (4 tracks) but all timed out at 3600s — findings below were re-derived
firsthand; coverage is concentrated on money paths, auth, and the highest-yield
fingerprints rather than a full sweep of all 36 threat items.

---

## PART 1 — Tier-4 test run (partial)

Command chain: `npm run lint && npm run test && npm run build && npx playwright test`

| Stage | Result |
|---|---|
| `npm run lint` | ✅ passed (chain proceeded) |
| `npm run test` (unit) | ❌ **116 failed / 1724 passed / 13 skipped (1853)**, 28 failed files |
| `npm run build` | ⛔ never ran (`&&` chain stopped) |
| `npx playwright test` (62) | ⛔ never ran |

### Root cause of the 116 failures: unfinished migration move

`supabase/` was **deleted from the working tree** (86 uncommitted ` D` git
entries) and its contents now sit untracked in `tests/supabase/migrations/`
(81 SQL files, including `00000000000000_baseline.sql` — verified present at
the new location). But **~20 test files still hardcode the old path**:

```ts
// e.g. src/tests/unit/migrations/batchRpcGuards.test.ts:5
const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
// Error: ENOENT: no such file or directory, scandir 'E:\...\supabase\migrations'
```

Offenders (all in `src/tests/`): every file under `unit/migrations/` using
`MIGRATIONS_DIR`, plus `verification/bughunt-verification.test.ts:6`,
`unit/bugs-medium-verification.test.ts:16`, `unit/migrations/fkRestrictConsistency.test.ts:5`,
`paymentOfferUnique.test.ts:5`, `ordersRestaurantId.test.ts:7`.

This is not an invisible defect — it is a **half-committed refactor**: the move
is staged nowhere (new dir is untracked, old dir deleted but not committed).
Either restore `supabase/` or update every `MIGRATIONS_DIR` to
`join(process.cwd(), 'tests', 'supabase', 'migrations')` and commit the move.
AGENTS.md still documents `supabase/migrations/` as canonical.

### Non-migration failure (1)

- `src/tests/unit/lib/razorpay.test.ts` — "imports without env keys (VC-2)"
  **timed out at 5s** (`await import('@/lib/razorpay')`). Likely a flaky/slow
  dynamic import; unrelated to the migration move.

### Consequence

T-021 ("full suite never green in one run") cannot even be measured until the
migration path is unified. Build and the 62-test E2E suite were not reached.

---

## PART 2 — Audit findings

### [1]. Admin orders page ignores soft delete — deleted orders reappear on first paint
- **Damage:** PROMISE (+SILENCE)
- **Version:** V1
- **Severity:** medium
- **Confidence:** VERIFIED
- **Location:** `src/app/admin/orders/page.tsx:25-41` (both search and recent branches); contrast `src/app/actions/ownerActions.ts` `getOrdersForOwner` which does `.is('deleted_at', null)`. Same gap: `admin/cancelled-orders/page.tsx`, `admin/offers/page.tsx` (zero `deleted_at` references in all three pages).
- **Mechanism:**
  1. Owner hard-deletes an order (sets `deleted_at`) via an action.
  2. Admin refreshes `/admin/orders`.
  3. Server component fetch runs `supabaseAdmin.from('orders').select('*')...limit(50)` with **no `deleted_at` filter**.
  4. Deleted order renders in `initialOrders` on first paint.
  5. The 5s client poll (`getOrdersForOwner`, which filters) removes it — a visible flash of a deleted row containing customer name/phone/address until the first poll tick.
- **Why tests miss it:** unit tests cover `getOrdersForOwner` (filtered); no test renders the page component's fetch path.
- **Evidence:** page fetch (`orders/page.tsx:35-39`): `.select('*').order('created_at',...).limit(50)` — no `.is('deleted_at', null)`. Action (`ownerActions.ts`): `.select('*').is('deleted_at', null).order(...)`.
- **Blast radius:** every admin orders page load; any deleted order within the newest 50.
- **Fingerprint:** sibling divergence — the action got the guard, the page fetch (which runs first) didn't.

### [2]. Settlement silently pays ₹0 for orders with NULL rider_earning
- **Damage:** PROMISE (+MONEY downstream — underpaid rider)
- **Version:** V1
- **Severity:** medium
- **Confidence:** VERIFIED
- **Location:** `src/app/actions/settlementActions.ts:112` (`totalEarnings += order.rider_earning || 0;`)
- **Mechanism:**
  1. An order is delivered but its `rider_earning` is NULL (e.g. earning-calc step skipped, manual status change, data migration gap).
  2. Settlement loop coerces NULL → 0 via `|| 0`.
  3. `calculatedTotalAmount = totalEarnings + totalBonus` understates by that order's fee.
  4. Rider is settled and paid less; no error, no log, no reconciliation signal. The clamp destroys the evidence of the upstream bug.
- **Why tests miss it:** fixtures always set `rider_earning`; the NULL case is never fed.
- **Evidence:** `totalEarnings += order.rider_earning || 0;` — a negative/absent value that should be impossible becomes a plausible number.
- **Blast radius:** any weekly settlement containing a NULL-earning order.
- **Fingerprint:** one of the 54 located silent clamps; this one sits on a money path (the others in `batch.ts` are display-only — see CLEAN list).

### [3]. Admin layout poll swallows two systemic failures and runs ungated in background tabs
- **Damage:** SILENCE (+SCALE, minor)
- **Version:** V2
- **Severity:** low-medium
- **Confidence:** VERIFIED
- **Location:** `src/app/admin/layout.tsx:175-195` (5s `setInterval`), empty catches at `:186` and `:194`; no `document.visibilityState`/`document.hidden` gate anywhere in the file.
- **Mechanism:**
  1. Poll fires every 5s: `getConfirmedOrders()` + `getTodayCancelledOrders()` + `getAutoCompletedOrders()` (3 queries/tick).
  2. If the latter two throw (DB outage, auth expiry), `catch {}` discards silently.
  3. Owner sees a dashboard where new confirmed orders still appear (first query has no empty catch — it checks `res.success`) but cancellations/auto-completions freeze with **zero signal** — the UI looks healthy while showing wrong state.
  4. Tab in background: all 3 queries keep firing (no visibility gate, unlike `OwnerDashboardClient.tsx:83` which has `document.hidden`).
- **Why tests miss it:** no test simulates a failing action inside this interval.
- **Evidence:** `} catch {}` at lines 186 and 194; `setInterval(..., 5000)` at 175-195 with no visibility check.
- **Blast radius:** any prolonged owner dashboard session during a DB hiccup; backgrounded admin tabs burn query quota.
- **Fingerprint:** the fix pattern already exists in this repo (`OwnerDashboardClient.tsx:83`) — this twin never got it (threat #25).

### [4]. combineAndDispatch and combineHeldPair disagree on order-B status gate
- **Damage:** PROMISE
- **Version:** V2 (needs product confirmation to promote to V1)
- **Severity:** low-medium
- **Confidence:** VERIFIED divergence / SPECULATIVE-as-bug
- **Location:** `src/app/actions/ownerActions.ts:758-762` (`combineAndDispatch`: A=`preparing|ready`, **B=`ready` only**) vs `:1146-1150` (`combineHeldPair`: A and B both `preparing|ready`).
- **Mechanism:**
  1. `combineAndDispatch` dispatches a fresh order B to the rider → requires B ready. Semantically defensible.
  2. `combineHeldPair` "mirrors" it (its own doc comment) but allows a **preparing** order B to be merged into an active delivery.
  3. If a preparing order can be rider-held at all (its own guard asserts `rider_id` non-null), the two paths accept different world-states for the same SQL join (`join_batch` vs `join_batch_held_pair`). Any future guard added to one path must be manually mirrored to the other — the asymmetry is undocumented as intentional.
- **Why tests miss it:** each path has its own happy-path tests; no test asserts the two gates agree.
- **Evidence:** `'Order B must be ready'` (:762) vs `'Order B must be preparing or ready'` (:1150).
- **Blast radius:** owner combine flows; worst case a preparing order joins a trip that departs before its food exists.
- **Fingerprint:** textbook sibling divergence (threat #25/26). Confirm with owner which gate is canonical, then align.

### [5]. IST offset duplicated at 12 sites instead of using the existing helper
- **Damage:** PROMISE (latent)
- **Version:** V3
- **Severity:** low
- **Confidence:** VERIFIED
- **Location:** `src/lib/weekRange.ts:3` (the helper), re-implemented raw at `plans.ts:1`, `settlementActions.ts:124`, `reportActions.ts:33,85,94`, `ownerActions.ts:1651,1728`, `riderActions.server.ts:666,1054,1078,1090`.
- **Mechanism:** the pattern `new Date(t + 5.5*60*60*1000).toISOString().split('T')[0]` **is arithmetically correct** for IST calendar dates (verified against boundary instants: 18:29:59Z→same day, 18:30:00Z→next day). The defect is structural: 12 hand-rolled copies of a timezone rule with no single point of change. If the business ever moves tz or needs DST-safe logic, some copies get fixed and others don't — guaranteed eventual drift (threat #27's precursor).
- **Why tests miss it:** unit tests in `reportActions.test.ts` re-implement the same offset, so they agree with the bug they're checking.
- **Evidence:** 12 sites listed above; `Intl.DateTimeFormat` with `timeZone: 'Asia/Kolkata'` already exists in the same file (`weekRange.ts:19`) as the correct alternative.
- **Blast radius:** future — any tz rule change touches 12 files.
- **Fingerprint:** copy-paste (threat #26); `weekRange.ts` itself even has the right formatter, unused by the sibling actions.

### [V2/V3 backlog (compact)

| # | Title | Damage | Location | Mechanism |
|---|---|---|---|---|
| 3 | Admin poll: empty catches + no visibility gate | SILENCE/SCALE | admin/layout.tsx:186,194,175 | Silent state freeze; background 3 queries/5s |
| 4 | Combine paths disagree on B-status gate | PROMISE | ownerActions.ts:762 vs 1150 | Sibling divergence, undocumented |
| 5 | 12 raw IST offsets vs existing helper | PROMISE | (see list) | Latent drift, no single point of change |
| 6 | `estimateOwnerSaving` clamps negatives to ₹0 | PROMISE | batch.ts:123 | Hides rule-drift evidence (display-only per comment — low) |
| 7 | razorpay.test.ts VC-2 import timeout | SILENCE | unit/lib/razorpay.test.ts:37 | 5s timeout on dynamic import (flaky) |

---

## CLEAN — checked, no finding (state these explicitly)

1. **Razorpay webhook idempotency** (`api/webhook/razorpay/route.ts`): conditional updates with `.in("payment_status", [...])` + `count:'exact'` row-count verification + idempotent early-returns (`already marked paid — skipping`) + provider capture re-verification before marking paid (HUNT-012). Retried webhooks cannot double-mark. Clean on this pass.
2. **Cron authentication** — all three endpoints fail closed: `if (!expected) return false` when `CRON_SECRET` unset (`complete-stuck-orders/route.ts:7`, `reconcile-payments/route.ts:8-9`, `recover-refunds/route.ts:6`). Non-string comparison cannot pass (`null === undefined` is false). Clean.
3. **`getOrdersForOwner`**: `verifyAdminSession` + `deleted_at` filter + `.limit(50)` + sanitized search — the *action* is clean; only the page's first-paint fetch diverges (finding #1).
4. **Admin route guard** (`src/proxy.ts`): JWT verify with role claim check (not signature-only), production hard-refusal of E2E bypass, throws loud on missing `JWT_SECRET`. Defense holds.
5. **The ₹826/h archetype is FIXED in this repo**: `OwnerDashboardClient.tsx:83` gates on `document.hidden`, route fetches go through `fetchTripRouteCached`/`fetchLegRouteCached` (`tripRouteCache.ts`) with TTL. The recommendation loop (ownerActions.ts:620-690) is O(candidates×anchors) but every Google call is cache-keyed — cost bounded by unique pairs per TTL window, not per tick.
6. **Fire-and-forget `.then()` in `src/app/actions/*`**: 0 matches. Clean.
7. **Money clamps in pricing/batch math**: `batch.ts` clamps (`:62` hue clamp, `:86` prep-remaining, `:123` saving) are display/prep-remaining semantics with documented intent — not settlement paths. The settlement clamp (#2) is the only clamp on a disbursement.
8. **CheckoutForm route calls** (`:343,:437`): user-initiated drag events, go through rate-limited server action (`distanceActions.ts` per-IP + global caps), one call per drag — acceptable.
9. **Currency arithmetic**: no float `*`/`/` on rupee amounts found in `pricing.ts`/`batchPricing.ts`/settlement totals; webhook amount check uses `Math.round(total*100)` paise comparison. Clean on this pass.

---

## Single most dangerous V1

The migration-path break (#PART 1) outranks all audit findings as an *immediate* problem: it makes the entire 116-test migration-guard layer — the very layer that enforces RLS lockdowns, SECURITY DEFINER pins, batch RPC guards, and CHECK constraints on money columns — **blind**. Every `supabase/migrations` guard test fails with ENOENT, so a regression in any DB-level money/auth invariant would now pass CI unnoticed. Among the pure audit findings, #2 (settlement `|| 0`) is the most dangerous: it converts a data-integrity bug into an underpaid human with no signal — exactly the SILENCE→PROMISE compounding the brief warns about.

## Recommended next steps (not done — awaiting direction)

1. Resolve the migration move: update ~20 `MIGRATIONS_DIR` constants to `tests/supabase/migrations` (or restore `supabase/`) + commit; update AGENTS.md accordingly. Then re-run tier 4.
2. Add `.is('deleted_at', null)` to the three admin page fetches (finding #1).
3. Replace `rider_earning || 0` with explicit NULL detection that fails the settlement loudly (finding #2).
4. Add visibility gate + real error handling to admin layout poll (finding #3).
5. Product-confirm the canonical B-status gate, align the twin (finding #4).
