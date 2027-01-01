# ADR 0005: Ready-only automatic batching (saas)

## Status

Proposed — in force once a human approves and merges the PR carrying this
record.

- **Date:** 2027-01-01
- **Supersedes:** none
- **Adapted from:** upstream ADR 0005 (ready-only automatic batching), adapted to
  this multi-tenant codebase.
- **Related:** `src/lib/riderPayout.ts` (per-order frozen base/return/peak pay),
  `src/lib/automaticBatch.ts` (compatibility and offer pricing),
  `src/lib/secondOrderOffer.ts` (eligibility and offer comparison),
  `src/lib/batchingConfig.ts` (per-tenant batching switch), and
  `supabase/migrations/20270101000010_automatic_batch_acceptance.sql`,
  `20270101000200_batching_switch_settings.sql`,
  `20270101000201_batching_switch_acceptance.sql`,
  `20270101000202_batching_switch_cap.sql`.

## Context

In this codebase a rider could previously hold two orders only when the owner
manually combined them. The manual flow waited on a preparation heuristic,
could hold a ready order while waiting for a second order, added owner merge
and recommendation surfaces, verified and dispatched batches as a whole, and
could leave a survivor blocked after a sibling was cancelled.

The product needs a simple, safe way to give a rider two **ready** orders from
the same restaurant in one trip without delaying either customer. When
compatibility or timely delivery cannot be proved, normal single-order delivery
must continue untouched. Owner workflows must stay limited to accepting orders,
marking ready, and handing over each parcel independently.

Payout rules already in force in `src/lib/riderPayout.ts` remain unchanged: one
frozen trip payout per order, only the final stop earns return pay, and peak pay
stays frozen per order.

### Saas constraints

This repository serves multiple restaurants from one database, so every piece
of this feature is tenant-scoped:

- Tenant identity comes from the URL path / proxy header / rider membership,
  never from request body or query input.
- All tenant-table reads and writes go through `tenantDb(tenantId)`, and new or
  updated RPCs require and assert a restaurant id.
- Payout configuration is per tenant in `restaurant_settings_v2`, not a global
  `app_settings` row.
- Rider eligibility for this ticket uses the existing per-tenant pending-return
  gate. There is no global `riders.outstanding_penalty_debt` column in saas;
  the tenant-keyed `rider_debt_balances` / settlement ledger added by #210 is
  not yet wired into offer/accept eligibility here.
- Automatic batching has a per-tenant on/off switch stored on the tenant's
  `restaurant_settings_v2` row (implemented by #205, see the D3 amendment
  below). There is no global `app_settings` switch.

## Decision

### D1 — First-order acceptance is unchanged

A rider with no active order accepts a first order through the existing
single-order path, including while the order is still preparing. Automatic
batching neither delays nor blocks that path.

### D2 — Ready-only second-order offers

A second-order offer is generated only when the rider has exactly one active
order at the current tenant and that active order is ready, uncollected, not
pickup-started, and not already batched. A rider with zero active orders
receives normal first-order offers; a rider with two active orders, an
out-for-delivery order, or a preparing first order receives no second-order
offer.

The candidate must be ready and uncollected, unassigned, not Rapido-booked,
not pickup-started, and not suppressed for the rider's current trip. Both
orders must have matching non-null restaurant IDs. Active orders, candidates,
rejections, pickup codes, settings, and capacities are all scoped to the
rider's active membership tenant; another restaurant's orders never pair with
or count toward the cap. An automatic batch contains at most two orders.

Second-order offers are non-reserving. Ignoring an offer leaves the candidate
available to other eligible riders. Declining suppresses that candidate for the
rest of the rider's current active-order trip, using the existing
`rider_offer_rejections` persistence; no new tables are added. (Per-tenant
batching switch storage was later added by #205 on the existing
`restaurant_settings_v2` table; see the D3 amendment.)

### D3 — Route compatibility and fixed limits

Compatibility is evaluated on the server with fixed constants, not owner
settings or settings UI:

- maximum two orders per automatic batch;
- maximum five minutes of travel between the two customers;
- maximum five minutes of additional predicted delivery time per customer
  compared with that customer's solo prediction;
- two minutes of estimated customer handover at the first stop;
- five-minute deadline buffer;
- rider location is fresh only when its server-recorded update timestamp is at
  most 60 seconds old, judged against the database clock.

Both delivery sequences are evaluated. Predictions include rider-to-restaurant
travel in both the solo and batched estimates, so reaching the restaurant is
not counted as batch detour. Existing cached or estimated route conventions
are reused; no new tracking system or billable external routing call is added.

Each customer's deadline derives from their original commitment: original prep
deadline plus original solo travel plus the five-minute buffer. When the prep
deadline is absent, the fallback is the accepted/created timestamp plus stored
ETA. Food-ready time is never the deadline source, and batching or readiness
reconfirmation never extends the commitment.

A sequence is compatible only when travel between customers is at most five
minutes, each customer's batched arrival is at most five minutes later than
their solo arrival, and both arrivals are on or before their deadlines. If the
rider location is missing or stale, tenant/order coordinates are unavailable,
the route or a deadline cannot be resolved, or neither sequence is compatible,
batching is skipped and both orders remain normal independent deliveries.

The best eligible sequence is chosen deterministically (minimizing added delay
and preserving deadline slack) and is used consistently for the offer, the
accepted stop order, pricing, and navigation.

#### D3 amendment (#205) — per-tenant batching switch

This amendment adapts the upstream ADR 0005 D3 switch exception to saas
multi-tenancy. Upstream stores a global batching switch on its singleton
settings table; saas instead stores one boolean per tenant on the existing
`restaurant_settings_v2` row as
`batching_enabled BOOLEAN NOT NULL DEFAULT true` (additive migration
`20270101000200_batching_switch_settings.sql`). No global `app_settings` row is
created. A missing settings row or null value defaults to enabled in both SQL
(`COALESCE(..., true)`) and application reads.

The owner controls the switch for their own tenant through the tenant-scoped
settings action (`updateBatchingEnabled`, boolean validated server-side and
written through `tenantDb(tenantId)`) and the existing delivery settings form.
The fresh switch value is read on every offer poll through
`src/lib/batchingConfig.ts` (no module cache). When the switch is off:

- no new second-order offers are generated (first-order dispatch is unchanged);
- second-order acceptance is refused with `batching_disabled` before any write
  in `accept_second_order_batch_v2`;
- the active-order cap is 1 instead of 2.

When the switch is on, the active-order cap is 2. Toggling the switch off never
cancels or separates existing batches; already-batched pairs continue to
completion. The acceptance RPC reads the switch inside its transaction under a
`FOR SHARE` lock on the tenant's `restaurant_settings_v2` row (handling a
missing row as enabled) so an owner toggle serializes with an in-flight
acceptance and cannot race it. `enforce_rider_active_cap()` preserves the
per-rider advisory lock and same-restaurant count, reads the same row under
`FOR SHARE` (missing row = enabled), applies limit 1 or 2, and runs only on
assignment transitions (`INSERT` with a non-null rider or `UPDATE` changing
`rider_id` to non-null), so status-only updates and grandfathered pairs are not
blocked by a later switch-off.

### D4 — Offer presentation and quoted payout

The second-order offer appears as an inline, non-blocking card alongside the
normal rider trip view; the first-order offer modal is unchanged. It shows the
combined trip payout and the additional earnings relative to the rider's
current assignment, with accept and decline actions, and does not play audio
or vibrate. Declining calls the existing rejection action for the candidate.

Pricing uses existing saas rules: stop 1 earns base pay plus its frozen peak
pay; stop 2 earns base pay plus return pay plus its frozen peak pay. The offer
carries the active order ID, candidate order ID, chosen stop order, quoted
payout, and a version of the pricing and route context. If pricing, route,
active assignment, or eligibility changes before acceptance, the stale offer is
rejected and refreshed; a different payout is never accepted silently.

### D5 — Atomic second-order acceptance

Second-order acceptance is a separate contract from solo acceptance and never
falls back to solo assignment when its context is stale. Before writing, it
recomputes compatibility and payout and compares them with the displayed offer.

The app action verifies the rider session and active membership, then calls
`tenantDb(tenantId).rpc('accept_second_order_batch_v2', ...)`, which requires
`p_restaurant_id` and injects it. The transaction locks the two order rows,
referenced batch rows, the rider row, and the tenant settings row (`FOR SHARE`,
also reading the per-tenant `batching_enabled` switch; missing row means
enabled), and takes the per-rider advisory lock shared with the active-order cap
trigger, then revalidates: the switch is still on (otherwise it returns
`batching_disabled` before any write), the rider still holds the active order,
the candidate is still ready, unassigned, uncollected, and not Rapido-booked,
restaurant IDs match and are non-null, no parcel has started pickup, capacity
per `(restaurant_id, rider_id)` is below two (one when the switch is off), rider
eligibility holds, the candidate is not suppressed for the trip, and the quoted
snapshot (route, deadlines, earnings, peak pay, rider location, and tenant
payout config) still matches.

On success the candidate is assigned, a tenant-keyed automatic batch is
created, both orders receive batch membership and the chosen stop order, and
both payouts are fixed into the existing saas payout columns
(`rider_base_pay`, `rider_return_pay`, `rider_peak_pay`, `rider_earning`).
Original customer ETA, duration, and timestamps are preserved per order; only
the final stop earns return pay; each order's frozen peak pay is preserved. On
failure both orders are untouched and the caller receives a stale, conflict, or
refusal result to trigger an offer refresh. Retries and races cannot create a
duplicate assignment, batch, or payout.

### D6 — Independent pickup and per-parcel owner dispatch (later tickets)

Each parcel is intended to be verified, collected, and dispatched on its own
pickup code and proof; collecting one parcel must not mark the sibling out for
delivery or dispatch it. This ticket only establishes the core offer,
acceptance, and per-parcel batch metadata model. Independent pickup/dispatch
and pickup-issue recovery are tracked in follow-up tickets and are not
implemented here.

### D7 — Pickup-issue recovery and trip separation (later tickets)

Pickup-issue reporting, trip separation, and readiness reconfirmation are
follow-up ticket scope. `orders.pickup_issue_at` is not present in this
codebase yet; the eligibility helper keeps the optional predicate undefined-safe
until that column lands, and the acceptance RPC omits the predicate.

### D8 — Payout preservation and solo restoration

Settlement remains frozen per order and summed; no running ledger is added.
Only the final stop in a surviving batch earns return pay, and peak pay stays
frozen per order. Restoration on separation/cancellation and any settlement
ledger work belongs to follow-up tickets; this ticket preserves existing
payout columns and existing order cancellation flows.

### D9 — Legacy batches and retirement

This ticket is additive only: manual owner batching RPCs and schemas remain
callable and untouched. There is no invalid-batch normalization or destructive
retirement here; those are follow-up tickets. Migrations for this ticket use
the allocated `20270101000000`–`20270101000099` prefix range (specifically
`20270101000010`), are restaurant-neutral, and must not drop or rename live
objects. The #205 switch and cap follow-up uses the allocated
`20270101000200`–`20270101000299` prefix range (additive column, acceptance
RPC replacement, and trigger function replacement only).

## Temporary saas deviations from upstream ADR 0005

- **Pending return instead of debt lock:** saas has no global
  `riders.outstanding_penalty_debt` column (tenant-keyed penalty debt lives in
  `rider_debt_balances` after #210, and debt eligibility is deferred to a
  follow-up). Offer/accept eligibility blocks a pending `order_returns` row at
  the active tenant instead, and the RPC returns `rider_ineligible` for that
  case.
- **Per-tenant settings:** compatibility constants are fixed in code, while
  pricing config is read from the tenant's `restaurant_settings_v2` row inside
  the acceptance transaction under `FOR SHARE`; a missing row uses the
  application defaults. There is no global `app_settings` payout config.
- **Batching switch (per-tenant adaptation):** upstream ADR 0005's switch
  exception (upstream amendment, PR #248 / commit `d35aa65`) is implemented by
  #205 for saas. Where upstream uses a global settings switch, saas stores
  `restaurant_settings_v2.batching_enabled` per tenant, defaults missing rows
  to enabled, refuses acceptance with `batching_disabled` before writes, and
  applies active-order cap 1 when off / 2 when on. Toggling off never cancels
  existing batches. See the D3 amendment.
- **Pickup-issue predicate omitted:** #203 adds `orders.pickup_issue_at`; #202
  omits the predicate while keeping the helper field optional.
- **No destructive retirement:** #206 handles expand/contract retirement later.

## Consequences

**Easier.** Riders get a timely second-order offer without owner intervention;
owners keep only accept, ready, and per-parcel handover; customers get more
predictable commitments because batching is skipped unless compatibility is
proved; payouts continue to use one shared pricing contract and tenant-scoped
settings.

**Accepted costs.** Compatibility evaluation runs on offer polling and again at
acceptance, and acceptance needs a dedicated transactional database contract
with explicit refusal reasons. Stale offers reject and refresh rather than
silently re-pricing. The legacy manual RPC surface temporarily coexists until
the follow-up contract retirement ticket lands.

**Implementation contract.** Keep fixed compatibility constants in one shared
server-side module; enforce structural invariants (readiness, restaurant match,
collection state, per-tenant capacity, assignment, pickup-started state) in the
database function; keep restaurant-specific values out of code and migrations;
preserve first-order and payout contracts; test compatibility, pricing, stale
offers, concurrency races, and tenant isolation.
