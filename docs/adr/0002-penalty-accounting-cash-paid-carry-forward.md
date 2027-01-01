# ADR 0002: Penalty accounting — cash-paid settlements with carried debt

## Status

Proposed — imported from upstream go4bite ADR 0002 and adapted for the
tenant-scoped saas model. In force once a human approves and merges the PR
carrying this record (ticket #210).

- **Date:** 2027-01-01 (upstream decision date 2026-12-06)
- **Supersedes:** "negative week totals are allowed" for stored settlements
  (saas previously stored signed net totals; see D6).
- **Related:** #210 (penalty carry-forward and tenant debt balance),
  #211 (immutable rider earnings ledger and settlement Phase 1),
  #212 (debt surfaces), #213 (owner debt-adjustment ledger).

## Context

**Settlement math can go negative.** A settlement credits delivered earnings
and cancelled-after-pickup legs, then subtracts penalties recorded on
`order_returns`. When a penalty exceeds the week's earnings the result is a
negative number — for example ₹216 earned against a ₹410 food-return penalty
gives a net of −₹194.

**The schema forbids negative money.** The money columns on
`rider_settlements` (`total_earnings`, `total_bonus`, `total_amount`) and
`riders.total_settled` are non-negative. A negative net cannot be stored as
the amount paid, and the rider's cumulative settled total must not be pushed
below zero.

**Penalties had no exactly-once record.** Penalties are stored as
`order_returns.penalty_amount > 0`, but prior saas settlement selected return
rows whose `confirmed_at` fell inside the requested week. Nothing on the row
recorded that a settlement already counted the penalty, so a week-scoped read
could not guarantee a penalty was deducted exactly once across re-settles. A
penalty confirmed in a week with no earnings was invisible to every later
settlement window.

**Penalty-only weeks were blocked.** `hasSettlementActivity` ignored penalties
unless they rode on a paid return leg, so a week whose only event was a
penalty looked like "no payable activity" and could not be settled at all.

**Tenant divergence: debt is per restaurant.** Upstream go4bite stores one
global debt figure on `riders.outstanding_penalty_debt`. Saas riders can work
at multiple restaurants in one database. A global rider column would let a
debt from restaurant A suppress cash pay at restaurant B, and would blur
tenant money. Saas therefore uses a tenant-keyed authoritative balance,
`rider_debt_balances`, keyed `(restaurant_id, rider_id)` (see below).

## Decision

Option A, six sub-decisions. D1–D4 define the money model; D5 rejects the
alternative; D6 records the supersession. Saas tenant adaptations are listed
under "Saas divergence" below.

### D1 — Penalties are never written as negative money

A penalty is always a positive magnitude on the return that incurred it.
Neither a settlement nor a rider's cumulative totals ever stores a negative
amount, and no money column's `>= 0` CHECK is relaxed.

### D2 — Settlement amount is the cash actually paid: `max(0, net)`

For one settlement let `E` be the gross earnings credited (delivered orders
and cancelled-after-pickup legs; return legs pay zero in saas), `P` the sum of
every unapplied penalty being applied, and `D` the outstanding debt carried
into the settlement. Then:

```
gross = E - P
net   = gross - D
cash paid            = max(0, net)
outstanding debt out = max(0, D - gross)
```

In short: settlement amount = cash actually paid = `max(0, net)`.

`rider_settlements.total_amount` stores cash paid — the money actually handed
to the rider — never the signed net. The rider is never paid a negative
amount, and the owner never collects cash from the rider at settlement.

### D3 — Unabsorbed penalty becomes positive outstanding debt carried forward

When `gross` is negative, the week's earnings could not absorb all applied
penalties; the shortfall is added to the rider's positive outstanding penalty
debt. That debt is carried forward and absorbed by later earnings before any
cash is paid (the `D` term in D2). Debt is never represented as a negative
balance and never reduces a stored amount below zero.

### D4 — Each penalty is applied at most once via an explicit marker

An `order_returns` penalty is counted in a settlement at most once. Applying
it writes an explicit applied-penalty marker on the row, recording when and
which settlement applied it; a marked penalty is never counted again. Every
unapplied penalty is eligible for the next settlement regardless of the week
it was confirmed — the confirmation window is not the application boundary.
Re-settling a week applies only penalties that no earlier settlement marked.

### D5 — Rejected alternative: per-rider running ledger

The alternative considered was a per-rider running ledger: a separate
append-only table of debits and credits whose sum is the rider's balance.
Rejected because:

- It creates a second money authority beside `rider_settlements`; every audit
  and payout screen would have to reconcile two sources that can drift.
- The settlement RPC is already the atomic place where money changes hands.
  A ledger adds a second write path and a new partial-write failure mode for
  every settlement.
- Penalties already live on `order_returns`; replaying them into a ledger
  duplicates evidence without adding any.
- A stored ledger balance invites negative balances and the same
  "does the rider owe us?" ambiguity this decision removes. An explicit
  applied marker plus a single non-negative debt figure is simpler to keep
  correct and to explain to a rider.

This does not forbid an immutable earnings ledger (#211) or an audited
owner-adjustment ledger (#213); those layers must treat the single debt
balance established here as their authority rather than creating a competing
balance.

### D6 — Stored settlement totals are cash paid, never negative

Stored settlement amounts are cash paid and are never negative; an unabsorbed
penalty is positive outstanding debt instead. Do not implement negative stored
week totals. Pre-existing legacy rows containing negative totals remain
readable and are not rewritten; new writes and updates enforce non-negative
settlement money via NOT VALID check constraints (existing rows are not
validated and stay readable).

## Saas divergence from upstream ADR 0002

1. **Tenant-keyed debt table instead of `riders.outstanding_penalty_debt`.**
   `public.rider_debt_balances` is keyed by
   `(restaurant_id, rider_id)` with primary key `(restaurant_id, rider_id)`.
   Columns: `restaurant_id UUID NOT NULL`, `rider_id UUID NOT NULL`,
   `outstanding_penalty_debt NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK
   (outstanding_penalty_debt >= 0)`, `created_at`, `updated_at`. A missing
   row means zero debt. The table is tenant-scoped, RLS-enabled (service role
   only), and is accessed through `tenantDb(tenantId)` or tenant-parameterized
   RPCs; it is listed in `TENANT_TABLES` in both `src/lib/tenantDb.ts` and
   `scripts/check-tenant-scoping.mjs`. Saas deliberately does **not** add
   `riders.outstanding_penalty_debt`. The same rider can independently owe at
   restaurant A and have zero debt at restaurant B.
2. **RPC remains `public.settle_rider_week` (12-arg tenant overload).** Rather
   than introducing upstream's `settle_rider_week_with_penalties`, migration
   `supabase/migrations/20270101000700_penalty_carry_forward.sql` replaces the
   existing tenant-aware 12-argument `public.settle_rider_week` so the current
   weekly-overwrite path uses carry-forward semantics until #211's ledger
   replaces it. `p_total_earnings` is **gross** earnings (delivered plus
   cancelled-leg earnings). `p_total_amount` is retained for signature
   compatibility and ignored; the RPC computes cash paid itself from gross,
   applied penalties and debt. Delivered base/return/peak snapshot arguments
   continue to be stored on `rider_settlements`.
3. **Applied marker columns.** `order_returns.penalty_applied_at TIMESTAMPTZ`
   and `order_returns.penalty_applied_settlement_id UUID` (polymorphic — no FK;
   #210 stores `rider_settlements.id`, #211 may store the ledger request id).
   A partial index covers unapplied penalties by
   `(restaurant_id, rider_id) WHERE penalty_amount > 0 AND
   penalty_applied_at IS NULL AND penalty_applied_settlement_id IS NULL`.
   Owner penalty write paths reset both marker columns to null when a new
   penalty is recorded.
4. **All penalty reads and updates are tenant-filtered.** The RPC locks per
   `(restaurant_id, rider_id)` with a transaction advisory lock, locks the
   seeded debt balance row, the prior settlement row and all unapplied penalty
   rows for that tenant+rider, and marks only rows for that tenant+rider.
   `riders.total_settled` remains the intentional cross-tenant aggregate of
   cash paid and is updated by the same atomic RPC delta.
5. **Zero return-leg pay policy.** Saas never pays a return leg
   (`order_returns.return_leg_earning` defaults to 0), so `E` excludes return
   legs. `p_delivered_return_pay` / `delivered_return_pay` here is the saas
   order-level component snapshot, not an `order_returns` return-leg payout.
6. **Legacy settlement snapshots stay readable.** Migration
   `20261227000002` breakdown snapshot columns remain untouched;
   `rider_settlements.delivered_base_pay`, `delivered_return_pay`,
   `delivered_peak_pay` are preserved. No destructive migration or row rewrite
   is performed.

## Consequences

**Positive.** Settlement, admin and rider screens can all speak one model:
cash paid (never negative) plus outstanding debt (never negative). The `>= 0`
constraints stay in force, so a bug that would pay a negative amount fails
loudly in the database. Each penalty is auditable exactly once from its return
row, and debt cannot leak between tenants.

**Accepted costs.** Debt can outlive the week that created it and is only
recovered from future earnings; this record does not define a cash-collection
or write-off path. A penalty-only week is settled as ₹0 cash plus debt, so the
settlement row alone no longer tells the whole story — the debt figure must be
shown beside it (#212). Legacy negative rows remain readable for history, so
downstream readers must not assume every historical row already follows D2.

**Implementation contract for #210.** Add the applied-penalty marker to
`order_returns`, create tenant-keyed `rider_debt_balances`, and update the
12-arg `settle_rider_week` RPC to apply all unapplied tenant penalties (not
only those confirmed inside the requested week), floor cash paid at
`max(0, net)`, carry shortfalls into `rider_debt_balances`, and reduce debt
from later earnings. `hasSettlementActivity` returns true for penalty-only
weeks when unapplied penalties exist. Integration tests against embedded
Postgres must prove: a low/no-earnings penalized week settles, cash paid is
floored at 0, debt equals the shortfall, the next settlement absorbs the debt,
no penalty is double-counted, re-settles converge, concurrent settles are
race-safe, same rider at two restaurants has independent balances, and all new
money values stay `>= 0`.

**Implementation contract for #211 and later.** #211's immutable ledger and
#212/#213 debt surfaces must key on per-tenant debt (`rider_debt_balances`,
future `rider_debt_movements` keyed by tenant+rider) and must never use a
global `riders` debt column. Any departure from this record is a new decision:
amend via a superseding ADR, not in an implementation PR.
