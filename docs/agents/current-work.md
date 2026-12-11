# Current work — updated 2026-12-11

Read this before exploring or continuing implementation. It is the cached answer to
"where are we?", so a fresh session does not need to re-derive it from `git log`,
`gh issue list`, and the spec. Update it at the end of each batch.

## Now

- **Integration target:** `master`, via PR + required checks (`Lint, unit tests, build`, `secret-scan`).
- **Branch:** `master` at `75d9cc4e` (PR #43, the post-S1 `/code-review` money fixes) — clean.
  All gates green locally and in CI. The live A-vs-B suite and demo still need a clean throwaway
  Supabase (the configured project is behind the S1 migrations), documented in
  `docs/agents/s1-verification.md`.
- **Next step:** close #11 once a clean-DB `npm run demo:s1 -- --confirm-throwaway` transcript
  exists; #41 and #42 are the remaining review debt.

## Landed on master

| Ticket | PR | Squash commit |
|---|---|---|
| #3 S1-02 tenant-scoped checkout | #29 | `21b8494f` |
| #6 S1-05 cancellation policy | #33 | `23856ed5` |
| #4 S1-03 per-tenant payment capture | #34 | `53fa3ed2` |
| #5 S1-04 owner bell (accept window + reject) | #35 | `2ac15ea9` |
| #7 S1-06 post-accept exits / Unable-to-Fulfil | #36 | `f2ef21d4` |
| #8 S1-07 cancellation money | #37 | `ecf9ab00` |
| #9 S1-08 auto-cancel (bell anchor) | #38 | `9a511e8a` |
| #10 S1-09 A-vs-B isolation + money matrix | #39 | `f9003b01` |
| #11 S1-10 verification/handoff | #40 | `2b2026aa` |

## Ticket frontier

- **Open issues:** #11 (S1-10) closes once the clean-DB demo transcript exists; #41 (duplicate-refund
  risk in recovery) and #42 (global `restaurant_settings` singleton) filed from the S1 review.
- **Next slice:** S2 (`rider-dispatch`) — no tickets exist yet. S1 clean-DB demo is the one
  operational step left (see `docs/agents/s1-verification.md`).
- **S2–S6:** no tickets exist. S2 spec only: `.scratch/rider-dispatch/spec.md`. S3–S6 are scope bullets in the slice docs.

## Decisions / notes

- **S1 review fixes (2026-12-11, `fix/s1-review-money`):** (1) owner Reject / Unable-to-Fulfil pass the
  lifetime `total_amount` and let `executeRefund` subtract the provider residual once — the old
  residual pass double-subtracted (`cancellation_refund_amount` stores the entitlement); (2)
  `updateRefundStatus` never force-writes `refunded` after `initiateRefund` while the provider receipt
  is still pending — it re-reads and reports `pending`; (3) `auto_reject_expired_orders()` preserves
  `requires_refund` / `refund_processing` / `refunded` instead of resetting them to `failed`; (4)
  dashboard `preparing` stamps `accepted_at` when the owner bell did not; (5) `initiateRefund` scopes
  `executeRefund` to the request-path tenant (invalid slug fails closed, apex keeps the bridge); (6)
  the recovery sweep no longer pre-checks the deployment-wide Razorpay env config — each order resolves
  its own tenant client.
- **S1-09 isolation suite (2026-12-11):** `src/tests/integration/tenancy/a-vs-b-isolation.live.test.ts`
  provisions both tenants and drives `createOrder`, `getCancelPreview`, `getOrderById`,
  `getOrdersForOwner`, owner Reject/Unable-to-Fulfil, admin cancel, `cancelOrder`, `initiateRefund`,
  `recoverStuckRefunds`, the Razorpay webhook route, and `auto_reject_expired_orders()` with both
  tenants' data present. Razorpay is a per-tenant deterministic fake that records which tenant
  executed each refund; webhook signing uses each tenant's own secret. The static gate now covers
  `orders`, `order_items`, `payments`, `order_returns`, `order_pickup_codes`, `customers`, and the
  `create_order_with_items` RPC; `pickupCode.ts` is the only new allowlisted debt (writes carry
  `restaurant_id`; close is by order id). `admin/cancelled-orders` now filters by the request tenant.
- **S1-08 auto-cancel anchor (2026-12-11):** `auto_reject_expired_orders()` now cancels unaccepted
  `confirmed` orders at `COALESCE(paid_at, created_at) + 30 s + 5 min` and skips any row with
  `accepted_at` set. The window is fixed; `auto_reject_minutes` is no longer read at runtime (column
  and default stay for a future setting), and the owner UI/action for it are removed. Abandoned
  unpaid online `created` orders clean up at a fixed five minutes. The late-capture revive path is
  unchanged — the `paid_at` trigger restamps the release anchor when a revived order becomes paid.
- **S1-07 cancellation money (2026-12-11):** the gateway fee is absorbed by the merchant and is
  never netted from a customer refund — `resolveStageRefundAmountPaise` and the provider-fee lookup
  are deleted; every refund path (`executeRefund`, both `runRefundRecovery` paths, the webhook handler)
  uses the stored amount clamped to the captured residual. Cancel stage is derived from
  `accepted_at` (not a time window): `out_for_delivery` → 3, rider → 2, accepted → 1, else 0.
  Owner reject/UTF store the lifetime `total_amount` as the entitlement; `executeRefund` subtracts
  any provider-registered partial once (see the S1 review note below).
- **S1-06 exit map (2026-12-11):** `cancelled` is removed from `VALID_ORDER_TRANSITIONS` for
  `preparing`, `ready`, and `out_for_delivery`. Post-accept owner exit is only the audited
  `ownerUnableToFulfil(orderId, reason)` (preparing/ready, no rider, full refund, `utf_at`/`utf_by`/
  `utf_reason`, confirm-twice UI). Dashboard/admin cancel survives only for `created`/`confirmed`
  (before Accept). The stage-3 return code stays dormant; the old unit tests that drove it through
  the generic cancel now assert the refusal instead.
- **S1-04 session-tenant boundary (2026-12-11):** the admin session is global —
  `signAdminSession()` carries only `{ role, token_version }`, no `restaurant_id` — so S1 asserts
  **path tenant vs order tenant** at the action boundary (`.eq('restaurant_id', tenantId)`; cross-tenant
  reads as not found). The session-level claim (`restaurant_id` in the owner JWT + `assertTenantMatchesSession`)
  is deferred to the later accounts/auth slice. Repository owner chose "proceed with path+order" over
  editing the approval-gated auth modules in S1.
- `.scratch/multi-tenant-saas/issues/` is a stale local mirror; GitHub Issues is the tracker.
- Spec / phase plan: `.scratch/multi-tenant-saas/spec.md` (§9 build order, P1–P6); S1 work spec:
  `.scratch/order-path-cancellation/spec.md`.

## Checks

- During work: touched test files only.
- End of batch / before "done": full gate — `npm run lint`, `npm run typecheck`, `npm run test -- <touched files>`, `npm run verify:static` for tenant code, `npm run build` if runtime behavior changed.
- CI on push is automatic; it costs no tokens.
