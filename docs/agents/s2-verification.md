# S2 verification and handoff — 2026-12-12

Ticket: #56 (S2-12). Slice: rider dispatch and cancellation stages 2/3
(parent #44, local spec `.scratch/rider-dispatch/spec.md`).

The S2 slice is complete in code and in the static gate. The live two-tenant
suite is present and collects, but **the clean-database run and demo transcript
are still an operator step**: this environment has no throwaway Supabase
configured (CI uses `https://test.supabase.co` placeholders and the integration
job is gated by `INTEGRATION_ENABLED`). The exact commands are at the end.

## Gates run in this repository

| Gate | Command | Result |
|---|---|---|
| Unit + component suite | `npm run test` | **395 files / 3545 tests passed**, exit 0. |
| Typecheck | `npm run typecheck` | Clean (`tsc --noEmit`, exit 0) with the regenerated types. |
| Lint | `npm run lint` | 0 errors; 6 pre-existing warnings in untouched files. |
| Static + tenant gates | `npm run verify:static` | 13 static gates + 8 tenant gates, all PASS (includes the new R1/R2 parent-order scoping, `batches`/`delivery_assignments`, and R13). |
| Database suite | `npm run test:db` | **3 / 3 passed** — all 141 migrations replay from zero in embedded Postgres. |
| Generated types | `npm run db:types` | Replayed **141 / 141** migrations and rewrote `src/types/database.types.ts`; the regenerated file is committed in this PR. |
| Build | `npm run build` | Exit 0. |
| Touched live suite collection | `npm run test:integration -- src/tests/integration/tenancy` | 7 files / 47 tests collected; all skip because no database is configured (expected). |

## Static gate coverage (acceptance criterion 1)

`scripts/check-tenant-scoping.mjs` now covers the full S2 surface:

| Surface | Covered by |
|---|---|
| orders, order items, payments, returns, pickup codes, customers | `TENANT_TABLES` (`orders`, `order_items`, `payments`, `order_returns`, `order_pickup_codes`, `customers`) — restaurant_id predicate |
| rider membership, join codes | `rider_memberships`, `rider_join_codes` — restaurant_id predicate |
| settlements, locations, offer rejections | `rider_settlements`, `rider_locations`, `rider_offer_rejections` — restaurant_id predicate |
| batches | `batches` — restaurant_id predicate (added in S2-12) |
| delivery assignments | `delivery_assignments` — parent-order (`order_id`) predicate (added in S2-12) |
| return OTPs | `order_return_otps` — parent-order (`order_id`) predicate (added in S2-12) |

The new `R13` gate pins the tenant-aware rider RPC allow-list:
`create_rider_join_code`, `redeem_rider_join_code`,
`disconnect_rider_membership`, `record_pickup_code_failure`,
`verify_pickup_code`, `dispatch_pickup_order`, `verify_delivery_code`,
`deliver_order`, `record_rider_location`, `settle_rider_week` — each takes
`p_restaurant_id`, and each is in `TENANT_RPCS` in both
`scripts/check-tenant-scoping.mjs` and `src/lib/tenantDb.ts`. R13 derives that
set from the migration SQL, so adding a new tenant-aware rider RPC without
registering it fails the gate. `R3` now applies to the debt-allowlisted files
too: a tenant RPC call cannot hide behind a table-scoping exemption.

The two owner-combine RPCs (`join_batch`, `join_batch_held_pair`) keep their
existing signatures by design (no `p_restaurant_id`); the migration asserts the
same restaurant on both orders plus the rider's active membership inside the
transaction, and the callers assert the path tenant first.

## Two-tenant live suite (acceptance criterion 2)

Every live rider suite provisions **one rider and one active membership per
tenant** (the A-vs-B suite now seeds an active membership whenever the S2 tests
seed a rider):

| File | Rider/membership fixture | Proves |
|---|---|---|
| `tenancy/rider-membership.live.test.ts` | rider A joins A, rider B joins B in the test | join by code, refused at the other tenant, disconnect, rejoin; owner list is tenant-scoped |
| `tenancy/rider-offers-accept.live.test.ts` | 4 riders, active memberships in `beforeAll` | offers are tenant-scoped and PII-free, cross-tenant accept is "not found", solo accept, one winner in a race |
| `tenancy/tenant-delivery-pay-once.live.test.ts` | one rider + membership per tenant in `beforeEach` | delivery code/lockout, audited override, pay-once, batch stop order, cross-tenant refusal |
| `tenancy/rider-location-push.live.test.ts` | one rider + membership per tenant in `beforeAll` | location rows/stamps are tenant-scoped, push only to the order tenant, rejection rows carry the tenant |
| `tenancy/delivery-rate-isolation.live.test.ts` | two tenants, distinct rates (no rider needed) | the tenant's own `delivery_rate_per_km` prices its orders; A's write never moves B |
| `tenancy/a-vs-b-isolation.live.test.ts` (S2 sections) | S2-06/08/09 riders now carry active memberships in their tenant | stage-2/3 money, owner UTF at stage 2, settlement inclusion/penalties, and paint the cross-tenant money boundary |

The S2 definition of done maps to tests as follows:

| Definition-of-done item | Where it is proven |
|---|---|
| Rider joins A, is refused at B while active at A, disconnects, joins B | `rider-membership.live.test.ts › joins A, is refused at B, disconnects, and joins B; the owner lists only their tenant members` |
| A's rider sees only A offers and cannot accept/dispatch/deliver/settle B's order | `rider-offers-accept… › offers are membership-tenant scoped…`; `tenant-delivery-pay-once… › refuses a cross-tenant delivery…`; `pickup-otp/rider-entered-pickup.live.test.ts › refuses tenant A's rider dispatching tenant B's order`; `a-vs-b-isolation… › settles only the path tenant…` |
| Two riders racing for one order yield one winner | `rider-offers-accept… › two riders racing for one order produce exactly one winner and one "taken" refusal` |
| Pickup dispatch needs `ready` + code, with attempts and lockout; owner manual fallback is audited | `pickup-otp/rider-entered-pickup.live.test.ts` (correct/wrong/locked code, batch atomicity, idempotency, manual dispatch) |
| Delivery needs the delivery code or an audited override | `tenant-delivery-pay-once… › verifies the delivery code with tenant-scoped attempts and lockout`; `› records an audited owner override and refuses an override without an actor` |
| Delivery rate is tenant-scoped; customer fee equals the rider's stored earning | `delivery-rate-isolation.live.test.ts`; `tenant-delivery-pay-once… › credits the delivery fee exactly once and equals the order earning`; unit `src/tests/unit/lib/riderPayout.test.ts` |
| Pre-dispatch customer cancel pays the rider nothing | `a-vs-b-isolation… › stage 2: fee applies, delivery fee is refunded, rider unpaid, no return record` |
| Stage-3 cancel deducts and pays the delivery fee once, opens a return, refunds `paid − fee − delivery` with no GST subtraction | `a-vs-b-isolation… › stage 3: refund = paid - fee - delivery (no GST), held until the return resolves`; `› COD stage 3…`; unit `src/tests/unit/cancellation.test.ts › S2-06 stage-3 refund…` |
| Owner UTF after assignment refunds in full and pays the rider at the owner's expense | `a-vs-b-isolation… › A-vs-B: a cross-tenant id is not found; the owner UTFs A and the rider fee enters settlement` |
| Settlement pays delivered, stage-3, and owner-UTF stage-2 only; penalties deducted; never a return leg | `a-vs-b-isolation… › settles only the path tenant…`; `› settles a penalty-heavy week as a negative net`; unit `settlementActions.test.ts › pays stage-3 and owner-UTF stage-2 only, deducts penalties, never pays a return leg`; `settlement-atomic.test.ts` |
| Batch is delay-gated, per-stop paid, dissolved pre-dispatch only, and a no-op post-dispatch | `join_batch_rpc.test.ts` and `batch_held_pair_rpc.test.ts` (tenant/membership/delay/cap/concurrency); unit `batchDissolution.test.ts` (pre-dispatch restore, delivered/cancelled survivor); `tenant-delivery-pay-once… › enforces batch stop order and pays each stop its own delivery fee` |
| Returns auto-close at two hours without penalty; penalty needs evidence within seven days | `lifecycle/return-handback-otp.live.test.ts` (handback, lockout, expiry, 120-minute sweep, penalty window) |
| Location and push are membership-filtered; caches carry the tenant | `rider-location-push.live.test.ts` |

## Clean-DB demo (acceptance criterion 3) — MANUAL

A transcript cannot be produced in this environment: there is no throwaway
Supabase URL/key/DB URL, and the integration job is disabled in CI unless the
repository configures those secrets. The demo runner is guarded and refuses to
start without `--confirm-throwaway` (verified: exit 2 with the refusal text).
It also rejects the CI placeholder values and fails the run if any demo test
skips, so a transcript cannot pass on an unconfigured or half-migrated project.

On a **new throwaway project** with every migration applied:

```bash
# 1. Apply ALL migrations to the clean throwaway project (141 files).
#    Do NOT use scripts/apply_migrations.mjs: it is a partial historical list
#    of 103 files and fails on an empty database.
npx supabase link --project-ref <throwaway-project-ref>
npx supabase db push

# 2. Run the live two-tenant rider suite
npm run test:integration

# 3. Regenerate types from the clean database (must be a no-op)
npm run db:types

# 4. Record the scripted demo transcript
npm run demo:s2 -- --confirm-throwaway
# -> runs the tenancy suite plus pickup, return-handback, and both batch RPC
#    suites; writes .scratch/s2-demo-transcript.txt and fails on any skip
```

The app used for the manual walkthrough stays on `localhost`; only Supabase and
the pg connection point at the throwaway project. Never point these at a live
deployment.

## Generated database types (acceptance criterion 4)

`npm run db:types` replayed all 141 migrations into embedded Postgres and
regenerated `src/types/database.types.ts`. The committed regeneration picks up:

- the `rider_settlements.restaurant_id → restaurants` foreign-key relationship;
- `batches.solo_eta_snapshot` (the S2-10 column);
- the tenant-aware RPC overloads for `deliver_order`,
  `dispatch_pickup_order`, `record_pickup_code_failure`,
  `record_rider_location`, `settle_rider_week`, `verify_delivery_code`, and
  `verify_pickup_code`.

The generator also surfaces the pre-existing legacy RPC overloads (the old
signatures without `p_restaurant_id`). They remain because additive migrations
do not `DROP` functions; every runtime caller goes through the tenant-aware
signature (enforced by R3/R13), and the RPCs are service-role-only.

## Review plan (acceptance criterion 6)

Cluster reviews ran at the planned boundaries and landed with their PRs:

| Cluster | Tickets | Review evidence |
|---|---|---|
| A | T1–T2 (#45–#46) | PR #59 (delivery rate) |
| B | T3–T5 (#47–#49) | PR #64 body records the review follow-up (legacy-order limitation) |
| C | T6–T8 (#50–#52; high on T6) | PR #65 body records the review run and the two accepted findings |
| D | T9–T11 (#53–#55; high on T9) | PR #68 (settlement), PR #70 body records the high-effort review follow-ups |

The final full-slice `code-review high` runs on this PR (see the PR body for the
findings and fixes); no per-ticket review label was added.

## Skipped tests

- The live suites skip only when no database is configured (CI), never when a
  database is present but missing migrations — that fails loudly in `beforeAll`.
  On a clean throwaway database the whole suite must pass; a skip there is a
  failure of this verification, not a pass.
- No Playwright/E2E test was added or changed; the browser suite is out of
  scope for S2 per the spec.
