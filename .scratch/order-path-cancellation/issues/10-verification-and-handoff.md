# 10: Verification and handoff

**What to build:** The feature is demonstrated from a clean throwaway environment and every gate is green. The demo transcript and gate output are recorded. The scripted demo covers two tenants, tenant B's payment under B's keys, the release window and bell, stage 0 and stage 1 cancels, Reject, Unable-to-Fulfil, dashboard cancel, auto-cancel, COD, cross-tenant not-found, preview transparency, and per-tenant idempotency.

**Spec:** [../spec.md](../spec.md)

**Blocked by:** 01–09

**Status:** ready-for-agent

- [ ] Lint, typecheck, touched tests, the DB suite, build, static verification, and schema-type regeneration pass.
- [ ] The scripted demo is reproducible from a clean throwaway database.
- [ ] The demo covers the two-tenant isolation, tenant B's payment under B's keys, the 30-second release and five-minute bell, stage 0 and stage 1 cancels, Reject, Unable-to-Fulfil, dashboard cancel, auto-cancel, COD, cross-tenant not-found, preview transparency, and per-tenant idempotency.
- [ ] No money test is skipped.
- [ ] The demo transcript and gate output are recorded.
- [ ] Ticket 03's payment and webhook approval is recorded.
- [ ] Any decision change is reflected in the amended spec.
