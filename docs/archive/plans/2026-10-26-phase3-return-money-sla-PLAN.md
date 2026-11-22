# Phase 3 — Return Money Rules, Evidence, SLA Implementation Plan (R-4, R-5, R-6, R-8)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal-session kickoff** — paste into `goal_set` when running this plan as a goal:

- **objective:** Execute `docs/plans/2026-10-26-phase3-return-money-sla-PLAN.md` task-by-task in order — penalty/evidence schema, penalized confirm + evidence-gated force-close, settlement deductions, suspension, returns SLA cron (R-4..R-6, R-8).
- **successCriteria:** Every row of "Goal-Session Verification Map" (bottom of this file) passes — ownerReturnActions/settlement/returnsSla suites green, keep-the-food exploit claws back (negative ledger delta), clean returns still pay, SLA cron 401 without secret / 200 `{ok:true}` with — with all task checkboxes ticked and the phase commit landed.
- **constraints:** localhost + throwaway Supabase + Razorpay test keys only; never stage `.env`/`.claude`; no `git add -A`; outbound trip leg ALWAYS pays; penalty ≤ `cancellation_refund_amount`, modeled as `penalty_amount > 0` (no new status value); negative week totals allowed via ledger delta; migrations restaurant-neutral; on any red gate, stop and report (goal_block).

**Goal:** A rider can no longer profit from keeping the food: the return leg pays only on a clean `returned`, penalties deduct from the payout and persist in the settlement, force-close requires a reason + evidence, and a stale return self-resolves via cron with rider suspension after N bad returns.

**Architecture:** One additive migration (penalty/evidence columns on `order_returns`, penalty counter on `riders`). Resolution actions gain penalty/evidence semantics. `computeSettlementEarnings` changes shape: return legs pay only when `status='returned'`, penalties subtract (negative week totals allowed — the ledger already converges via delta). A new cron route calls the existing (currently orphaned) `force_close_stale_returns` RPC and writes a heartbeat.

**Tech Stack:**
- Supabase migrations + RPC `settle_rider_week` (migration `20260919000009`) — https://supabase.com/docs/guides/database/postgres/row-level-security
- Vercel Cron (pattern: `vercel.json` → `src/app/api/cron/recover-refunds/route.ts` with `CRON_SECRET`)
- Razorpay refund docs (unchanged from Phase 1) — https://github.com/razorpay/razorpay-node/blob/master/documents/refund.md

**Decisions (defaults, reversible):**
- D3-1: **No new status value.** Penalty is modeled as `penalty_amount > 0` on a `returned` row ("Confirm with penalty") or a `force_closed` row. The `status` CHECK constraint is untouched (no destructive migration).
- D3-2: **Penalty default = `orders.cancellation_refund_amount`** (at stage 3 that IS the food base incl. retained-GST correction — the customer's refund). Owner may edit it down, never up beyond that cap. Return-leg earning is always forfeited on a penalized or force-closed return.
- D3-3: **Negative week totals are allowed** (carry-forward): `settle_rider_week` upserts totals and applies `total_settled` delta; a negative delta legitimately follows a penalty. The plan adds a guard so a negative delta cannot make cumulative `total_settled` negative-only theater — the RPC already reads/adjusts by delta.
- D3-4: **Suspension:** `riders.penalty_count` increments on every penalized or force-closed return. At `RETURN_PENALTY_SUSPEND_THRESHOLD` (env, default 3) the rider's `is_active` flips to false (login-blocking, the existing suspension lever) — re-enable is a manual owner action.
- D3-5: **R-6 SLA:** cron force-closes pending returns older than `RETURN_FORCE_CLOSE_MINUTES` with `confirmed_by='system_force_close'` (leg forfeited per D3-2 economics). The route also stamps `order_returns.notes` with a system reason so force-closes are distinguishable from rider-hostile ones. Alerting = the owner dashboard's existing 15s pending-returns poll + the cron heartbeat.
- D3-6: The outbound trip's `rider_earning` **keeps paying** regardless of return outcome (R-8: the rider did ride); only the return leg + penalties are state-dependent.

**Pre-requisite:** Phase 2 merged (handback stamp + owner UI exist).

---

### Task 1: Migration — penalty/evidence columns + rider counter

**Files:**
- Create: `supabase/migrations/20261026200000_return_penalty_evidence.sql`

- [ ] **Step 1: Write the migration**

```sql
-- R-4/R-5/R-8: penalized handbacks, force-close evidence, rider penalty counter.
-- Restaurant-neutral. Additive only; the status CHECK constraint is unchanged.

ALTER TABLE public.order_returns
  ADD COLUMN IF NOT EXISTS penalty_amount   NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS penalty_reason   TEXT,
  ADD COLUMN IF NOT EXISTS force_close_reason TEXT,
  ADD COLUMN IF NOT EXISTS evidence_url     TEXT;

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS penalty_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_order_returns_rider_penalty
  ON public.order_returns(rider_id)
  WHERE penalty_amount > 0 OR status = 'force_closed';
```

- [ ] **Step 2:** Regenerate DB types; verify `order_returns` Update/Row gain the new columns and `riders` gains `penalty_count`.

### Task 2: Resolution actions with penalty + evidence (TDD)

**Files:**
- Modify: `src/app/actions/ownerActions.ts` (`confirmFoodReturn` 1869-1895, `forceCloseReturn` 1901-1933)
- Test: `src/tests/unit/actions/ownerReturnActions.test.ts` (new)

- [ ] **Step 1: Write the failing tests**

```ts
// ownerReturnActions.test.ts — covers:
// 1. confirmFoodReturn(orderId, {}) → status returned, no penalty, leg intact.
// 2. confirmFoodReturn(orderId, { withPenalty: true, penaltyReason: 'x' }) without
//    penaltyReason → error 'Penalty reason is required'.
// 3. confirmFoodReturn with penalty + order.cancellation_refund_amount = 590,
//    return_leg_earning = 53 → row gets penalty_amount 590, penalty_reason,
//    confirmed_by 'owner'; riders.penalty_count incremented to 1.
// 4. penaltyAmount above the order's cancellation_refund_amount → clamped to it.
// 5. forceCloseReturn before 20 min → error (existing behavior preserved).
// 6. forceCloseReturn after 20 min without reason → error 'Reason is required'.
// 7. forceCloseReturn after 20 min with reason + evidenceUrl → force_closed,
//    force_close_reason + evidence_url stored, penalty_count incremented,
//    penalty_amount 0 (leg forfeited by status rule alone).
// 7b. forceCloseReturn with deductFoodCost: true → penalty_amount equals the
//     order's cancellation_refund_amount; settlement deducts it on top.
// 8. Suspension: 3rd penalty (rider penalty_count starts at 2) → riders.is_active=false.
// 9. Idempotency: resolving an already-resolved return returns success:true unchanged.
```

Stub `order_returns` (select single → pending row), `orders` (select → `cancellation_refund_amount`), `riders` (update). Assert exact update payloads.

- [ ] **Step 2: Run** → FAIL.

- [ ] **Step 3: Implement**

```ts
export async function confirmFoodReturn(
  orderId: string,
  opts: { withPenalty?: boolean; penaltyReason?: string; penaltyAmount?: number } = {}
) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  const withPenalty = opts.withPenalty === true;
  const reason = opts.penaltyReason?.trim() ?? '';
  if (withPenalty && reason.length < 3) {
    return { success: false, error: 'Penalty reason is required' };
  }

  try {
    const { data: ret, error } = await supabaseAdmin
      .from('order_returns')
      .select('id, status, return_leg_earning, rider_id')
      .eq('order_id', orderId)
      .single();
    if (error || !ret) return { success: false, error: 'No return found for this order' };
    if (ret.status !== 'pending') return { success: true };

    const nowIso = new Date().toISOString();
    const patch: Record<string, unknown> = {
      status: 'returned',
      confirmed_by: 'owner',
      confirmed_at: nowIso,
    };

    if (withPenalty) {
      const { data: order } = await supabaseAdmin
        .from('orders')
        .select('cancellation_refund_amount')
        .eq('id', orderId)
        .single();
      const cap = Number(order?.cancellation_refund_amount ?? 0);
      const requested = Number(opts.penaltyAmount ?? cap);
      const penalty = Math.max(0, Math.min(Number.isFinite(requested) ? requested : cap, cap));
      patch.penalty_amount = penalty;
      patch.penalty_reason = reason;
      await supabaseAdmin
        .from('riders')
        .update({ penalty_count: (await getRiderPenaltyCount(ret.rider_id)) + 1 })
        .eq('id', ret.rider_id);
      await enforcePenaltySuspension(ret.rider_id);
    }

    const { error: updateError } = await supabaseAdmin
      .from('order_returns')
      .update(patch)
      .eq('order_id', orderId)
      .eq('status', 'pending');
    if (updateError) return { success: false, error: updateError.message };

    revalidatePath('/admin/orders');
    return { success: true };
  } catch (err) {
    logger.error('[confirmFoodReturn] failed:', err);
    return { success: false, error: 'Failed to confirm food return' };
  }
}
```

`forceCloseReturn` becomes:

```ts
export async function forceCloseReturn(
  orderId: string,
  opts: { reason?: string; evidenceUrl?: string; deductFoodCost?: boolean } = {}
) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  const reason = opts.reason?.trim() ?? '';
  if (reason.length < 3) return { success: false, error: 'Reason is required to force-close' };

  try {
    const { data: ret, error } = await supabaseAdmin
      .from('order_returns')
      .select('id, status, created_at, return_leg_earning, rider_id')
      .eq('order_id', orderId)
      .single();
    if (error || !ret) return { success: false, error: 'No return found for this order' };
    if (ret.status !== 'pending') return { success: true };

    const ageMin = (Date.now() - new Date(ret.created_at).getTime()) / 60_000;
    if (!Number.isFinite(ageMin) || ageMin < RETURN_FORCE_CLOSE_MINUTES) {
      return { success: false, error: `You can force-close after ${RETURN_FORCE_CLOSE_MINUTES} minutes` };
    }

    // Economics: the return leg is forfeited by the settlement status rule
    // (only 'returned' rows pay the leg) — no deduction needed for that.
    // Optionally ALSO deduct the food cost (what the customer got refunded)
    // from the rider's payout — this is the strong penalty for keeping food.
    let penalty = 0;
    if (opts.deductFoodCost === true) {
      const { data: order } = await supabaseAdmin
        .from('orders')
        .select('cancellation_refund_amount')
        .eq('id', orderId)
        .single();
      penalty = Math.max(0, Number(order?.cancellation_refund_amount ?? 0));
    }

    const nowIso = new Date().toISOString();
    const { error: updateError } = await supabaseAdmin
      .from('order_returns')
      .update({
        status: 'force_closed',
        confirmed_by: 'owner_force',
        confirmed_at: nowIso,
        force_closed_at: nowIso,
        force_close_reason: reason,
        evidence_url: opts.evidenceUrl?.trim() || null,
        penalty_amount: penalty,
        penalty_reason: penalty > 0 ? `Force-closed without handback: ${reason}` : null,
      })
      .eq('order_id', orderId)
      .eq('status', 'pending');
    if (updateError) return { success: false, error: updateError.message };

    await supabaseAdmin
      .from('riders')
      .update({ penalty_count: (await getRiderPenaltyCount(ret.rider_id)) + 1 })
      .eq('id', ret.rider_id);
    await enforcePenaltySuspension(ret.rider_id);

    revalidatePath('/admin/orders');
    return { success: true };
  } catch (err) {
    logger.error('[forceCloseReturn] failed:', err);
    return { success: false, error: 'Failed to force-close return' };
  }
}
```

Helpers (same file, below the actions; add `import { envInt } from '@/lib/envNumber';` at the top — `RETURN_FORCE_CLOSE_MINUTES` is already imported there):

```ts
const RETURN_PENALTY_SUSPEND_THRESHOLD = envInt('RETURN_PENALTY_SUSPEND_THRESHOLD', 3);

async function getRiderPenaltyCount(riderId: string): Promise<number> {
  const { data } = await supabaseAdmin
    .from('riders')
    .select('penalty_count')
    .eq('id', riderId)
    .single();
  return Number(data?.penalty_count ?? 0);
}

async function enforcePenaltySuspension(riderId: string): Promise<void> {
  const count = await getRiderPenaltyCount(riderId);
  if (count >= RETURN_PENALTY_SUSPEND_THRESHOLD) {
    const { error } = await supabaseAdmin
      .from('riders')
      .update({ is_active: false, is_online: false })
      .eq('id', riderId);
    if (error) logger.error('[returnPenalty] suspension update failed:', error);
    else logger.warn(`[returnPenalty] rider ${riderId} suspended after ${count} penalized returns`);
  }
}
```

- [ ] **Step 4: Run** → PASS.

### Task 3: Owner UI — penalty vs normal confirm + evidence (R-4/R-5)

**Files:**
- Modify: `src/components/owner/ReturnControl.tsx`
- Test: `src/tests/unit/components/owner/ReturnControl.test.tsx`

- [ ] **Step 1: Rewrite ReturnControl**

Props: `orderId`, `canForceClose`, `returnLegEarning?: number`, `maxPenalty?: number`, `handedBackAt?: string | null`, `onDone`. Layout:
- Two primary buttons: **Confirm returned** and **Confirm with penalty**.
- Choosing penalty reveals a required reason textarea + an amount input (prefilled with `maxPenalty`, capped, labeled "Deducted from rider payout (max ₹X)").
- Force close (when `canForceClose`) reveals a required reason textarea + optional evidence URL input + a checkbox **"Also deduct food cost (₹X) from payout"** (`deductFoodCost`).
- Disabled force-close button carries a title "Available after RETURN_FORCE_CLOSE_MINUTES" (server still enforces).

```tsx
  const confirmNormal = () => run((id) => confirmFoodReturn(id, {}));
  const confirmPenalty = () =>
    run((id) => confirmFoodReturn(id, {
      withPenalty: true,
      penaltyReason: penaltyReason,
      penaltyAmount: penaltyAmount,
    }));
  const forceClose = () =>
    run((id) => forceCloseReturn(id, {
      reason: fcReason,
      evidenceUrl: evidenceUrl,
      deductFoodCost: deductFoodCost,
    }));
```

- [ ] **Step 2: Tests** — penalty without reason shows the error; penalty clamps the amount; force-close sends reason + evidence. Run → PASS.

### Task 4: Settlement money rules (R-8, TDD)

**Files:**
- Modify: `src/app/actions/settlementActions.ts:55-70,148-168`
- Test: `src/tests/unit/settlementCancelled.test.ts` (extend), `src/tests/unit/actions/settlementActions.test.ts` (add `order_returns` mock)

- [ ] **Step 1: Extend the failing tests**

```ts
// settlementCancelled.test.ts additions:
// A. returns with status 'returned' pay their leg (existing behavior).
// B. returns with status 'force_closed' pay NOTHING.
// C. penalty_amount on a returned row is subtracted.
// D. penalty_amount on a force_closed row is subtracted.
// E. outbound cancelledAfterPickup rider_earning STILL pays in all cases (D3-6).
// F. total may go NEGATIVE when penalty exceeds the week's earnings.
```

New signature (pure, exported — update all callers):

```ts
export interface SettlementReturnRow {
  status?: string | null;
  return_leg_earning?: number | null;
  penalty_amount?: number | null;
}

export async function computeSettlementEarnings(
  delivered: Array<{ rider_earning?: number | null; distance_km?: number | null }>,
  cancelledAfterPickup: Array<{ rider_earning?: number | null }> = [],
  returns: SettlementReturnRow[] = [],
): Promise<number> {
  let total = 0;
  for (const o of delivered) {
    total += o.rider_earning ?? (o.distance_km != null ? calculateRiderEarning(o.distance_km) : 0);
  }
  for (const o of cancelledAfterPickup) total += Number(o.rider_earning ?? 0);
  for (const r of returns) {
    if (r.status === 'returned') total += Number(r.return_leg_earning ?? 0);
    total -= Number(r.penalty_amount ?? 0);
  }
  return total;
}
```

- [ ] **Step 2: Update the query in `executeSettlement` (lines 159-165)**

```ts
  const { data: returnRows } = await supabaseAdmin
    .from('order_returns')
    .select('id, status, return_leg_earning, penalty_amount')
    .eq('rider_id', riderId)
    .in('status', ['returned', 'force_closed'])
    .gte('confirmed_at', weekStartIso)
    .lte('confirmed_at', weekEndIso);
```

(`computeSettlementEarnings` now ignores the leg for `force_closed`; penalties subtract in both states. No RPC change — `settle_rider_week` receives the final numbers and its delta math already handles negatives.)

- [ ] **Step 3: Run the settlement tests** → PASS (add the missing `order_returns` mock table to `settlementActions.test.ts` setup).

### Task 5: SLA cron (R-6)

**Files:**
- Create: `src/app/api/cron/returns-sla/route.ts`
- Modify: `vercel.json`
- Test: `src/tests/unit/actions/returnsSla.test.ts`

- [ ] **Step 1: Route** (mirror `recover-refunds/route.ts` exactly — CRON_SECRET bearer check, heartbeat write, error handling):

```ts
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = request.headers.get('authorization');
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const { data: closed, error } = await supabaseAdmin.rpc('force_close_stale_returns', {
      p_timeout_minutes: Number(process.env.RETURN_FORCE_CLOSE_MINUTES ?? 20),
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, closed: Number(closed ?? 0) });
  } catch (err) {
    return NextResponse.json({ error: 'Returns SLA sweep failed' }, { status: 500 });
  }
}
```

- [ ] **Step 2: `vercel.json`** — add to `crons`: `{ "path": "/api/cron/returns-sla", "schedule": "*/10 * * * *" }`.

- [ ] **Step 3: Test** — unauthorized (401 without secret), authorized (rpc called with the env-derived timeout), rpc error → 500. Run → PASS.

### Task 6: Verification

- [ ] `npm run lint` → 0 errors.
- [ ] `npx vitest run src/tests/unit/actions/ownerReturnActions.test.ts src/tests/unit/components/owner/ReturnControl.test.tsx src/tests/unit/settlementCancelled.test.ts src/tests/unit/actions/settlementActions.test.ts src/tests/unit/actions/returnsSla.test.ts` → PASS.
- [ ] `npm run build` → success.
- [ ] Commit: `feat(returns): penalty economics, force-close evidence, SLA cron, suspension (R-4..R-6, R-8)`.

---

## Behavioral Verification Criteria (VCs)

- **VC-P3-1 — The exploit is dead (reproduce todo R-4 exactly).**
  Stage-3 cancel a rider's order. Owner clicks **Confirm with penalty** (reason required): DB shows `penalty_amount = ₹590` (= stage-3 refund), `return_leg_earning = ₹53` intact in the row but **not paid** in settlement. Run `settleWeeklyPayout` for that rider/week: total = outbound trip earning − 590 (no +53). The rider who keeps the food **loses** money. Ledger `riders.total_settled` moves by the negative delta.
- **VC-P3-2 — Force-close pays no return leg and demands evidence.**
  Try Force close with an empty reason → UI + server reject. With a reason + evidence URL, after the 20-min gate: `force_closed`, `force_close_reason` stored, `penalty_amount = 0`. Settlement for that week: outbound trip leg paid, return leg ₹0 (forfeited by the status rule). Tick "Also deduct food cost": `penalty_amount = ₹590` and the week total goes negative (carry-forward) — the keep-the-food-and-get-paid trip is fully clawed back.
- **VC-P3-3 — Suspension fires.**
  Seed `riders.penalty_count = RETURN_PENALTY_SUSPEND_THRESHOLD - 1`, resolve one more penalized/force-closed return → `riders.is_active = false`; rider login now fails. Owner can manually re-enable (existing rider edit path).
- **VC-P3-4 — Stale returns self-resolve (R-6).**
  Create a pending return, backdate `created_at` 25 min, invoke `GET /api/cron/returns-sla` with the CRON_SECRET bearer → JSON `{ ok: true, closed: 1 }`; row is `force_closed`, `confirmed_by='system_force_close'`, notes/`force_close_reason` set. Rider's offers repopulate on the next poll. Without the secret → 401.
- **VC-P3-5 — Clean returns still pay.**
  Full happy path: cancel → handback OTP → owner Confirm returned (no penalty) → settlement pays outbound leg + return leg; `penalty_amount` stays 0. This guards against over-correcting.
- **VC-P3-6 — No silent under/overpay.**
  Delivered order with null `rider_earning` and no distance still refuses settlement (existing guard); penalty subtraction cannot turn a positive leg into a paid one; totals round through `round2`/paise-safe paths.

## Goal-Session Verification Map

Each row becomes one `goal_complete.checks` entry (command + exit code) or `criteria` entry (evidence paste). A goal is complete only when every row passes.

| VC | Check command | Pass condition | Evidence to paste |
|---|---|---|---|
| VC-P3-1 | `npx vitest run src/tests/unit/actions/ownerReturnActions.test.ts src/tests/unit/actions/settlementActions.test.ts src/tests/unit/settlementCancelled.test.ts` | exit 0 — penalty row written; return leg NOT paid when penalty present; ledger delta negative | vitest summaries; optionally the manual `settleWeeklyPayout` run's `rider_settlements` row JSON |
| VC-P3-2 | `npx vitest run src/tests/unit/actions/ownerReturnActions.test.ts src/tests/unit/components/owner/ReturnControl.test.tsx` | exit 0 — empty force-close reason rejected server-side; UI requires reason; `penalty_amount = 0` plain force-close, `= refund` with deductFoodCost | vitest summaries |
| VC-P3-3 | `npx vitest run src/tests/unit/actions/ownerReturnActions.test.ts` (suspension case: `penalty_count = threshold-1` → resolve → `is_active=false`) | exit 0 | vitest summary |
| VC-P3-4 | `npx vitest run src/tests/unit/actions/returnsSla.test.ts`; then live: `curl -s -o - -w "\n%{http_code}" http://localhost:3000/api/cron/returns-sla` (no secret) → `401`; same with `-H "Authorization: Bearer $CRON_SECRET"` → `200` + `{"ok":true,"closed":1}`; SQL row paste | row `force_closed`, `confirmed_by='system_force_close'` | test summary + both curl outputs + row JSON |
| VC-P3-5 | `npx vitest run src/tests/unit/settlementCancelled.test.ts src/tests/unit/actions/settlementActions.test.ts` | exit 0 — clean return pays outbound leg + return leg, `penalty_amount=0` | vitest summaries |
| VC-P3-6 | `npx vitest run src/tests/unit/actions/settlementActions.test.ts src/tests/unit/lib/refundAmount.test.ts` | exit 0 — null-earning refusal intact; paise-safe paths | vitest summaries |
| (all) | `npm run lint` + `npm run build` | exit 0 | tails |
