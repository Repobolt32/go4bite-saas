# Current work — updated 2026-12-12

Read this before exploring or continuing implementation. It is the cached answer to
"where are we?", so a fresh session does not need to re-derive it from `git log`,
`gh issue list`, and the spec. Update it at the end of each batch.

## Now

- **Integration target:** `master`, via PR + required checks (`Lint, unit tests, build`, `secret-scan`).
- **Branch:** `master` at `f2357d13` (S2-01 through S2-12 plus the #41/#42 fixes and the
  agent-pipeline commits) — clean except untracked local notes. **S2 is complete and merged**
  (#58–#71); #44 is closed. Every local gate is green (395 unit files / 3545 tests, typecheck,
  lint, 21 static gates, 3/3 DB migration tests, build, regenerated types). The live two-tenant
  suite and the S2 demo transcript still need a clean throwaway Supabase (none is configured in
  CI), documented in `docs/agents/s2-verification.md`.
- **Uncommitted local batch (2026-12-12):** port of the source repo's WhatsApp order recovery
  (OTP + phone-verified customer session) as a tenant-scoped feature. New:
  `supabase/migrations/20261213000000_tenant_recovery_otps.sql`, `src/lib/phone.ts`,
  `src/lib/recoveryOtp.ts`, `src/app/actions/recoveryActions.ts`, a full
  `TrackRecoveryForm`, unit tests, and `recovery-isolation.live.test.ts`. Modified:
  `tenantDb.ts`/`check-tenant-scoping.mjs` (four RPCs allow-listed), `whatsapp.ts`
  (`sendWhatsAppOtp`), `auth.ts` (`signCustomerSession` ttl param), `track/page.tsx`,
  `.env.example`. All gates green; the live suite **skips** when `recovery_otps` is absent, so
  no live-DB mutation. Not committed; no ticket/PR yet.
- **Next step:** S3–S6 have no tickets yet; the remaining operational step is the clean-DB
  acceptance run for S1 and S2 (`docs/agents/s1-verification.md`, `docs/agents/s2-verification.md`).
- **Known red CI job:** `Build Android APK (Capacitor)` fails on every `master` push because
  `CAPACITOR_SERVER_URL` (and the optional `ANDROID_KEYSTORE_BASE64` signing set) are not
  configured as repo secrets; it refuses to build without a target URL. `CI` and `Security Scan`
  are green.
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
| #51 S2-07 return handback, 2h auto-close, penalty | #66 | `d46bd553` |
| #52 S2-08 owner Unable-to-Fulfil at stage 2 | #67 | `a906f5a7` |
| #53 S2-09 tenant-scoped settlement | #68 | `db6f19b3` |
| #54 S2-10 tenant-scoped owner-combined batching | #69 | `7c747618` |
| #55 S2-11 tenant-scoped rider location/push/caches | #70 | `ff79698` |
| #56 S2-12 verification: gate, live suite, demo/docs | #71 | `f2357d13` |

## Ticket frontier

- **Open issues:** none. #41–#56 are merged and closed, and the #44 S2 parent/spec issue is
  closed as completed.
- **Next slice:** S3–S6 have no tickets yet; scope bullets are in the slice docs. The clean-DB
  acceptance run for S1/S2 remains an operational step (`docs/agents/s1-verification.md`,
  `docs/agents/s2-verification.md`).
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

- **Review gates (risk-gated, not per ticket), all executed:** Cluster A after #46 (PR #59),
  Cluster B after #49 (PR #64), Cluster C after #52 with #50 high-effort (PR #65), Cluster D
  after #55 with #53 high-effort (PR #68/#70), and the final full-slice review on the #56 PR.
  Every `code-review` pass runs at **high** effort, with the level passed first:
  `code-review high <pr>`; never `max` and never a bare PR number.

## Decisions / notes

- **S2-12 verification (2026-12-12, #56):** the tenant gate now covers `batches` (restaurant_id)
  and the parent-order-scoped `delivery_assignments` / `order_return_otps` (order_id); R13 pins the
  ten tenant-aware rider RPCs in the allow-list. The S2 live suite (6 two-tenant files) provisions
  a rider + active membership per tenant; the A-vs-B S2 sections now seed memberships too.
  `npm run db:types` replayed 141 migrations and the regenerated types are committed (FK +
  S2-10 column + tenant-aware overloads). `npm run demo:s2 -- --confirm-throwaway` runs the
  tenancy suite and writes `.scratch/s2-demo-transcript.txt`; the transcript itself is MANUAL —
  no throwaway Supabase is configured in CI. Full record: `docs/agents/s2-verification.md`.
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
