# 09: A-vs-B isolation and money regression suite

**What to build:** An automated suite proves that tenant A and tenant B cannot see or spend each other's order money, and that every cancellation actor gets the correct refund. It runs with both tenants' data present. The suite drives the real server actions, the webhook route, and the auto-cancel SQL function; Razorpay is a deterministic fake.

**Spec:** [../spec.md](../spec.md)

**Blocked by:** 01–08

**Status:** ready-for-agent

- [ ] The A-vs-B suite passes with tenant B's data present, not an empty database.
- [ ] Integration tests run against a throwaway Supabase, drive the real server actions and webhook route, and mock sessions and request headers per tenant.
- [ ] Isolation covers checkout/order creation, cancel preview, tracking, owner list, owner transitions, refund execution, refund recovery, and payment and webhook verification.
- [ ] The money matrix covers stage 0, stage 1, reject, Unable-to-Fulfil, dashboard/admin cancel, auto-cancel, and COD.
- [ ] Preview equals the applied refund in every case, with no gateway deduction.
- [ ] The same idempotency key at A and B creates independent orders.
- [ ] The auto-cancel SQL function is exercised in a transaction with backdated orders and rolled back after asserting.
- [ ] The cancellation fee and stage table has pure unit coverage for fee type, clamps, stage 0, and actor attribution.
- [ ] The static gate includes the S1 order surfaces and the tenant-aware order RPC; remaining order-surface debt is allowlisted by phase.
- [ ] A regression test blocks reintroduction of a post-Accept raw cancel.
- [ ] No test uses a live deployment, and no Playwright/E2E work is added in this feature.
