# GOAL — Multi-Tenant SaaS Conversion

**Current phase:** P3 (rider memberships, M5) implemented, tier-3 green and the
P3 VC table proven for every runnable suite (full integration run exits 0 with
112 passed / 0 failed / 37 explicitly skipped). P4 (accounts/auth) has not
started. The only open items are external and owned outside this repo:
live-license credentials, Google Routes billing for real checkout, and the
optional destructive DB reset decision. None blocks P2/P3 acceptance evidence.

**Source of truth:**

- Architecture spec: `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md`
- P1 execution plan + status: `docs/plans/2026-11-11-multi-tenant-saas-PLAN.md`
- P2 execution plan + status: `docs/plans/2026-11-22-multi-tenant-saas-P2-PLAN.md`
- P3 execution plan + status: `docs/plans/2026-11-23-multi-tenant-saas-P3-PLAN.md`
- POS plan (blocked until P1-P4): `docs/plans/2026-11-11-petpooja-pos-integration-PLAN.md`

**P1 evidence:** commits `5b58072..7f509df`; migrations `20261111000000`-`20261111000002`;
targeted P1 tests 122/122; `npm run verify:static` passes.

**P2 evidence (M4, order graph):** commits `b087a3f` (migration + converted code
+ gates), `5b2dd36` (tenant-aware tests, A-vs-B suites, runner split), and
`79b24b6` (create the missing `customers.restaurant_id` so a from-zero replay
passes).
Migration `20261122000000_order_graph_tenancy.sql` (`restaurant_id NOT NULL` on
11 order-graph tables, composite FKs, per-tenant `(restaurant_id, idempotency_key)`
and customer-phone uniques, tenant-keyed customer-upsert trigger,
`create_order_with_items(p_restaurant_id, p_order, p_items)`); order actions
(`orderActions`, `adminActions`, `trackActions`, `ratingActions`, `offerActions`,
`refundExecution`, `otpIssuer`) plus admin order pages routed through `tenantDb`;
P2 entries removed from the static-gate allowlist; migration added to the local
apply runner. A-vs-B (live DB): `tenancy/order-isolation` 11/11,
`tenancy/order-actions-isolation` 2/2, `tenancy/refund-isolation` 2/2
(REPORT §E2 rows #2, #3, #4, #6, #9, #11); `tenancy/` total 22/22 with the P1 suite.

**Tier-3 (2026-11-23):** `lint` 0 errors (9 pre-existing warnings), `typecheck`
exit 0, `verify:static` all gates PASS (R1/R2/R3/R9 + HUNT), `npm run build`
exit 0, unit **2818/2818 tests in 325/325 files** with
`LD_LIBRARY_PATH=/tmp/opencode/pg-libs` (symlinks to the bundled libpq 5.18 /
libicu60 / libssl1.1), including `bootstrapReplay`'s from-zero replay of every
migration. Without that env the only red is `bootstrapReplay` (environment, not
product).

**Integration (2026-11-23):** full `npx vitest run --config
vitest.integration.config.ts` exits 0 — **31/31 files, 97 passed / 0 failed /
37 skipped** (`/tmp/opencode/integration-after.json`). Before remediation:
18/31 files, 59 passed / 48 failed / 27 skipped. The 13 red files were
root-caused: 7 Google-Routes-dependent suites now stub `distanceActions` at the
module boundary (the route client keeps its own unit coverage); the live
`deliver_order` 3-arg repo migration and the repo batch-delay RPCs were applied
to the test DB; the anon catalog grants/public-read policies were reconciled to
repo canon (deny side kept); and 4 live-license suites are explicitly skipped
because their central project credentials are absent. Session 5 of the P2 plan
has the per-file table, evidence and owner actions.

**P2 acceptance:** VC-9 is **MET for every runnable integration file**. Accurate
line: **97 passed / 0 failed / 37 skipped**, not "134/134 green". The 37 skips
are 35 live-license tests (external credentials), 1 by-design RPC probe and 1
machine-gated Vertex test. External owner actions: (1) supply
`NEXT_PUBLIC_LICENSE_URL`, `NEXT_PUBLIC_LICENSE_ANON_KEY` and
`CENTRAL_SUPABASE_SERVICE_ROLE_KEY` to run the 35 license tests; (2) enable
Google Routes API + billing on the key's project — real checkout still fails
without it even though the integration suite no longer depends on it; (3) decide
whether to approve the destructive DB reset in REPORT §0.2 (the test DB was
reconciled non-destructively instead, and is not a from-zero replay). None of
these is P2 code work.

**P3 evidence (M5, rider memberships):** commits `9331ed1..ae6e7b5` (schema
`9331ed1`, types `e528ae2`, `tenantDb` registration `bb1d22a`, JWT claims
`4c0300a`, 11 feature commits, Task 13 gate hardening `01da8a9`, Task 14 unit
remediation `f56720a`, Task 15 isolation matrix `7235e30`, Task 16 integration
sweep `ae6e7b5`). Migrations `20261123000000_rider_membership.sql` (global
`riders` identity + `rider_memberships` with one-active-per-rider partial unique
and per-membership epoch, HMAC-only `rider_join_codes` with 10-minute TTL and one
live code per tenant, tenant-keyed `rider_settlements`, `rider_locations` tenant
column/index) and `20261123000001_rider_tenant_rpcs.sql` (tenant-aware
`deliver_order`, `record_rider_location`, `settle_rider_week` 9-arg, `join_batch`
15-arg, `join_batch_held_pair`, join-code redeem, disconnect, atomic epoch
bumps). The rider JWT now carries `sub/restaurant_id/tv/mtv`; deploy requires a
one-time rider re-login. Converted: `riderActions.server`, `riderManagementActions`,
`settlementActions`, `returnOtpActions`, `orderRoute`, `riderLocationWrite`,
`riderPush`, `pushSubscriptionActions`, the rider/order surfaces of
`ownerActions`, and the apex location route. P3 allowlist entries are gone and
the static gate's R3 is receiver-aware (alias/bound-property aware, alias-to-
`supabaseAdmin` refused).

**P3 A-vs-B (live DB):** `tenancy/rider-isolation.test.ts` **15/15** covering
VC-1..VC-9: second active membership rejected `23505`; join-code valid/wrong-
tenant/expired/consumed/revoked/active-elsewhere paths with byte-identical
code/membership rows on refusal; single live code per tenant; disconnect →
login → re-redeem reactivates the same membership id with a bumped epoch; cross-
tenant accept/start/arrived/pickup/deliver/hand-back refusals with B's order
deep-equal and A's own accept succeeding after; offers tenant-only; location
stamping and B refusal `42501`; A+B `join_batch` refused with no batch row and
A+A success with `batches.restaurant_id`; independent A/B settlements (40 vs
60) plus non-member refusal; mid-delivery disconnect `P0001` with membership
still active, post-delivery success and old JWT failing `verifyRiderToken`; live
push selection (A-order → A1 only, B-order → B1 only, disconnected A2 excluded);
identity-only token rejected by `acceptOrder`.

**Tier-3 (2026-11-28, P3):** `lint` 0 errors (9 pre-existing warnings),
`typecheck` exit 0, `verify:static` all gates PASS (R1/R2/R3/R9 + HUNT),
`npm run build` exit 0, unit **2874/2874 tests in 326/326 files** with
`LD_LIBRARY_PATH=/tmp/opencode/pg-libs`, including the from-zero migration
replay. Task 15's negative injection remains reproducible (gate fails on an
injected unscoped rider access, reverted).

**Integration (2026-11-28, P3):** full `npx vitest run --config
vitest.integration.config.ts` exits 0 — **26/26 runnable files (32 total, 6
env-gated), 112 passed / 0 failed / 37 skipped**, including the new 15-case
rider matrix. Task 16's baseline was 5 failed files / 8 failed tests, all P3
fixture drift (memberships for direct-RPC riders, `restaurantId` on mocked rider
sessions, real-arity args for anon denial probes); no production bug and no
assertion loosened. The 37 skips are unchanged: 35 live-license tests, 1
by-design RPC probe, 1 machine-gated Vertex test.

**P3 acceptance:** the VC table is proven for every runnable suite. Accurate
line: **112 passed / 0 failed / 37 skipped**, not "all green". External owner
actions are the P2 list above (license env, Google Routes billing, optional
destructive reset). Known limitation: rider pages remain at apex `/rider/*`
until P6, so join-code redemption works only on the tenant path
(`/<slug>/rider/*`) where the proxy stamps the tenant header; the apex rider
surface has no tenant header by design, and no new route was added.

**Historical:** the previous template-fixes and order-quota goals are preserved
in git history. Do not use them as the current objective.
