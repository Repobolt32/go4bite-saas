# Current work — updated 2026-12-11

Read this before exploring or continuing implementation. It is the cached answer to
"where are we?", so a fresh session does not need to re-derive it from `git log`,
`gh issue list`, and the spec. Update it at the end of each batch.

## Now

- **Integration target:** `master`, via PR + required checks (`Lint, unit tests, build`, `secret-scan`).
- **Branch:** `master` at `fecbdc67` (S2-01 through S2-06, the #41/#42 fixes, and the
  agent-pipeline commits) — clean except untracked local notes. All gates green locally and in
  CI. The live A-vs-B suite and demo still need a clean throwaway Supabase (the configured
  project is behind the S1 migrations), documented in `docs/agents/s1-verification.md`.
- **Next step:** #45–#50, #41, and #42 are merged and closed. **#51** is next; then #52–#56 as
  their dependencies clear.
- **Agent pipeline:** `.github/workflows/claude-agent.yml` implements `ready-for-agent` tickets
  (or trusted `@claude` follow-ups) in CI at 400 turns / 120 min, `--effort xhigh`, with no
  token or dollar budget. It only fires from `master`; the guard skips parent/spec issues and
  tickets with open native blockers. After CI is green it reviews at the risk-gated boundaries,
  squash-merges its own PR, and re-fires the next frontier ticket's label so the chain continues
  without a human. `allowed_bots: "claude"` is required: the handoff label is applied by the
  Claude App bot, which the action rejects by default. A run longer than 60 minutes outlives the
  App installation token; its later `git push` falls back to `GITHUB_TOKEN` and GitHub parks the
  PR's runs as `action_required`. `.github/workflows/approve-agent-runs.yml` auto-approves only
  same-repo runs whose head commit is authored by `claude[bot]` (plus a 5-minute sweep). It needs
  the Claude GitHub App plus the existing `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` secrets; the
  gateway header is hardcoded. Live on `master`; connectivity verified 2026-12-11 via issue #57
  on both the comment and `ready-for-agent` label paths.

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
| #45 S2-01 rider membership/join codes | #58 | `d9180bb3` |
| #46 S2-02 tenant delivery rate | #59 | `e21c6e97` |
| #47 S2-03 tenant-scoped offers and solo accept | #60 | `dcc0af76` |
| #41 refund recovery double-refund | #61 | `61d19766` |
| #42 operating hours/prep time tenant scoping | #62 | `36a3a499` |
| #48 S2-04 tenant-aware pickup code and dispatch | #63 | `72d71b6f` |
| #49 S2-05 tenant-aware delivery and pay-once | #64 | `8395b126` |
| #50 S2-06 stage-2/3 cancellation money and returns | #65 | `fecbdc67` |

## Ticket frontier

- **Open issues:** #44 (the S2 parent spec) and #51–#56 (the remaining S2 tickets). #45–#50,
  #41, and #42 are merged and closed.
- **Next slice:** S2 (`rider-dispatch`). Spec: #44 (`.scratch/rider-dispatch/spec.md` is the local
  copy). S1 clean-DB demo remains an operational step (see `docs/agents/s1-verification.md`).
- **S3–S6:** no tickets exist; scope bullets are in the slice docs.

### S2 tickets (#45–#56)

| # | Ticket | Blocked by |
|---|---|---|
| 45 | Rider membership and join codes | — |
| 46 | Tenant delivery rate: customer fee equals rider pay | — |
| 47 | Tenant-scoped offers and solo accept | 45, 46 |
| 48 | Tenant-aware pickup code and dispatch | 45, 47 |
| 49 | Tenant-aware delivery and pay-once | 45, 46, 48 |
| 50 | Stage-2/3 cancellation money and return creation | 46, 47, 48 |
| 51 | Return handback, auto-close, and penalty | 50 |
| 52 | Owner Unable-to-Fulfil at stage 2 | 46, 47 |
| 53 | Tenant-scoped settlement | 45, 46, 49, 50, 51, 52 |
| 54 | Tenant-scoped owner-combined batching | 45, 46, 47, 48, 50 |
| 55 | Tenant-scoped rider location, push, and caches | 45, 47 |
| 56 | S2 verification: gate, A-vs-B suite, demo/docs | 45–55 |

- **Review gates (risk-gated, not per ticket):** after #46 (Cluster A), after #49 (Cluster B),
  after #52 (Cluster C; #50 high-effort), after #55 (Cluster D; #53 high-effort), and #56
  (final full-slice). Every `code-review` pass runs at **high** effort, with the level passed
  first: `code-review high <pr>`; never `max` and never a bare PR number.

## Decisions / notes

- **S2 spec refresh (2026-12-11, #44):** the spec now points at the real parent
  (`.scratch/multi-tenant-saas/spec.md` §9 P3/M5) instead of the missing `spec-v2.md`; records that
  the ADRs/GLOSSARY live on `sync/upstream-2026-12-09`; names the existing stage-3 refund bug (food
  GST is subtracted from `paid − fee − delivery`); pins the per-km delivery rate to tenant
  `restaurant_settings_v2` (#42 stays adjacent); and corrects the current-code facts (solo second
  accept, return-leg pay, 20-minute force-close, unconditional admin batch cleanup). #41 stays a
  separate refund-recovery fix. The local spec file `.scratch/rider-dispatch/spec.md` is untracked;
  #44 is the copy agents should read.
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
