# GOAL — Multi-Tenant SaaS Conversion

**Current phase:** P1 foundation complete. Next is P2 (order graph tenancy, M4),
then P3 (rider memberships, M5), P4 (accounts/auth, M6-M7), P4.5 (Petpooja POS,
M12), P5 (lockdown, M8-M9), and P6 (finish).

**Source of truth:**

- Architecture spec: `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md`
- P1 execution plan + status: `docs/plans/2026-11-11-multi-tenant-saas-PLAN.md`
- POS plan (blocked until P1-P4): `docs/plans/2026-11-11-petpooja-pos-integration-PLAN.md`

**P1 evidence:** commits `5b58072..7f509df`; migrations `20261111000000`-`20261111000002`;
targeted P1 tests 122/122; `npm run verify:static` passes.

**Historical:** the previous template-fixes and order-quota goals are preserved
in git history. Do not use them as the current objective.
