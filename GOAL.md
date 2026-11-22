# GOAL — Multi-Tenant SaaS Conversion

**Current phase:** P2 (order-graph tenancy, M4) implemented. Next is P3 (rider
memberships, M5), then P4 (accounts/auth, M6-M7), P4.5 (Petpooja POS, M12),
P5 (lockdown, M8-M9), and P6 (finish).

**Source of truth:**

- Architecture spec: `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md`
- P1 execution plan + status: `docs/plans/2026-11-11-multi-tenant-saas-PLAN.md`
- P2 execution plan + status: `docs/plans/2026-11-22-multi-tenant-saas-P2-PLAN.md`
- POS plan (blocked until P1-P4): `docs/plans/2026-11-11-petpooja-pos-integration-PLAN.md`

**P1 evidence:** commits `5b58072..7f509df`; migrations `20261111000000`-`20261111000002`;
targeted P1 tests 122/122; `npm run verify:static` passes.

**P2 evidence (M4, order graph):** commits `b087a3f` (migration + converted code
+ gates) and `5b2dd36` (tenant-aware tests, A-vs-B suites, runner split).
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

**Tier-3 (2026-11-22):** `lint` 0 errors (9 pre-existing warnings), `typecheck`
exit 0, `verify:static` all gates PASS (R1/R2/R3/R9 + HUNT), `npm run build`
exit 0, full `npx vitest run --maxWorkers=2` = **2817/2818 tests passed** in
324/325 files. The single red is the known environment defect
`migrations/bootstrapReplay.test.ts` (embedded-postgres cannot load
`libpq.so.5` / `libicuuc.so.60` on this box) — not a product failure.
Integration sweep classified: zero P2-caused failures; remaining reds are Google
Routes `403 Permission denied on the service` (verified by direct API call),
`deliver_order` 3-arg vs live 4-arg (P3 membership drift), and anon REST grants
absent at the DB (rls/anon + rls/rpc-lockdown).

**Historical:** the previous template-fixes and order-quota goals are preserved
in git history. Do not use them as the current objective.
