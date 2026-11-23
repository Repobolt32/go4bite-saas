# GOAL — Multi-Tenant SaaS Conversion

**Current phase:** P2 (order-graph tenancy, M4) implemented, tier-3 green and
**VC-9 met for every runnable integration suite** (full run exits 0 with
97 passed / 0 failed / 37 explicitly skipped). P3 (rider memberships, M5) has
not started. The only open items are external and owned outside this repo:
live-license credentials, Google Routes billing for real checkout, and the
optional destructive DB reset decision. None blocks P2 acceptance evidence.

**Source of truth:**

- Architecture spec: `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md`
- P1 execution plan + status: `docs/plans/2026-11-11-multi-tenant-saas-PLAN.md`
- P2 execution plan + status: `docs/plans/2026-11-22-multi-tenant-saas-P2-PLAN.md`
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

**Historical:** the previous template-fixes and order-quota goals are preserved
in git history. Do not use them as the current objective.
