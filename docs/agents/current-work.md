# Current work — updated 2026-12-11

Read this before exploring or continuing implementation. It is the cached answer to
"where are we?", so a fresh session does not need to re-derive it from `git log`,
`gh issue list`, and the spec. Update it at the end of each batch.

## Now

- **Integration target:** `master`, via PR + required checks (`Lint, unit tests, build`, `secret-scan`).
- **Branch:** `feat/s1-08-auto-cancel` (off `master` at `ecf9ab00`) — #9 (S1-08 auto-cancel) code
  complete, gates green, PR being opened and squash-merged.
- **Next step:** merge #9, then branch off updated `master` for #10 (S1-09 A-vs-B isolation suite).

## Landed on master

| Ticket | PR | Squash commit |
|---|---|---|
| #3 S1-02 tenant-scoped checkout | #29 | `21b8494f` |
| #6 S1-05 cancellation policy | #33 | `23856ed5` |
| #4 S1-03 per-tenant payment capture | #34 | `53fa3ed2` |
| #5 S1-04 owner bell (accept window + reject) | #35 | `2ac15ea9` |
| #7 S1-06 post-accept exits / Unable-to-Fulfil | #36 | `f2ef21d4` |
| #8 S1-07 cancellation money | #37 | `ecf9ab00` |
| #9 S1-08 auto-cancel (bell anchor) | this PR | — |

## Ticket frontier

- **Open issues:** #10–#11 (`ready-for-agent`).
- **Unblocked:** #10 (S1-09 A-vs-B isolation suite) — its blockers #2–#8 are landed, #9 lands here.
- **Blocked:** #11→#2–#10.
- **S2–S6:** no tickets exist. S2 spec only: `.scratch/rider-dispatch/spec.md`. S3–S6 are scope bullets in the slice docs.

## Decisions / notes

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
  Owner reject refunds `total_amount - refunded_amount` so a prior partial refund is not re-paid.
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
