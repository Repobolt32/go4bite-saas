# Current work — updated 2027-01-01

Read this before exploring or continuing implementation. It is the cached answer to
"where are we?", so a fresh session does not need to re-derive it from `git log`,
`gh issue list`, and the spec. Update it at the end of each batch.

## Now

- **Spec #193 — shipping 14 of 23 tickets on `feat/batch1-parity-owner-orders`
  (PR #225, 2027-01-01):**
  - Included: Batch 1 (#194, #197, #198, #200) plus #202 (automatic ready-only
    batching core), #203 (per-parcel pickup dispatch, pickup issue recovery,
    batch-safe cancellation), #205 (per-tenant batching switch + cap 1/2), #210
    (penalty carry-forward debt balance), #214 (customer-unavailable 7-minute
    DB-clocked wait, call attempts, location proof), #216 (private evidence
    bucket, owner review, retention cron), #218 (visiting card + report date
    range), #219 (tracker overhaul + poll reliability + slim Deliver tap), #222
    (60 s stationary heartbeat JS + Android), #223 (tenant-scoped dish ratings
    aggregate). 17 additive migrations (`20270101000001`–`20270101001800`), all
    registered; approval-gated files untouched; no files deleted.
  - Batch gate passed on tip `d9a2a76`: `npm run lint` (0 errors, 7 pre-existing
    warnings), `npm run typecheck`, touched unit tests (109 files / 1545 tests
    with `--pool forks` for jsdom isolation), `npm run test:db` (10 files /
    71 tests), `npm run build`, `npm run verify:static`, `npm run verify:scheduler`.
    Stale expectations in `hunt022-023.test.ts` and `bootstrapReplay.test.ts`
    updated for #205 switch fields, #214 delivery location proof and #210
    non-negative cash settlement.
  - **Deferred (9 open tickets, not closed by PR #225):** #206 (destructive manual
    batching retirement — owner confirmation required), #207/#208/#209 (batch
    holds, guards/UI, alerts/cron), #211 (immutable earnings ledger Phase 1 —
    committed `321324c` on `ticket/211-settlement-ledger`, unmerged), #212/#213
    (debt surfaces, rider lock, adjustment ledger), #217 (customer-unavailable
    guarded declaration + money path), #221 (single rider auth verification —
    approval-gated `src/lib/auth.ts`, owner confirmation required).

- **Batch 1 owner-orders parity (#193: #194, #197, #198, #200) — branch
  `feat/batch1-parity-owner-orders` (2027-01-01):**
  - **#194:** pickup-code confirmation now issues order + code reads in parallel and skips
    rebuilding the confirmed order's route polyline when it already exists; rider stat reads
    run in parallel; pickup-code entry clears immediately after a successful confirmation.
    Daily human-readable order numbers (`PREFIX-NNNN`, per tenant + IST day, resets at IST
    midnight, widens past 9999) via additive migration
    `20270101000001_daily_order_friendly_id.sql` (tenant-keyed `order_daily_counters`,
    trigger `assign_order_friendly_id` in the SECURITY DEFINER audit, blank-only backfill,
    per-tenant/day unique index, registered in `scripts/apply_migrations.mjs`, types
    regenerated). Shared release-window resolver `src/lib/releaseWindow.ts` (30 s, `paid_at`
    anchor for online / `created_at` for COD) plus database clock `src/lib/dbClock.ts`
    (`db_now()`); owner order reads/pages hide unreleased confirmed orders, fixed 30 s
    `created_at` cutoff and `NEXT_PUBLIC_GRACE_PERIOD_MS` removed; bell timing unchanged.
  - **#197:** owner dashboard three views (Orders | Cancelled | All Orders) over one active
    board (`confirmed`/`preparing`/`ready`/`out_for_delivery`); readers
    `ownerOrdersRead` / `cancelledOrdersRead` / `completedOrdersRead` with shared helpers;
    active reader honors only active status filters, cap 50, tenant filter, uncached; client
    polls 15 s with abort, fingerprint skip and StrictMode duplicate guard; unified Rapido
    control (Msg Customer removed, tenant checks kept).
  - **#198:** Cancelled view defaults to unresolved with fingerprint/`cancelled_q` search
    (all cancelled incl. settled, 15/page, linked order/return) and pending-return cards
    show unified Return Code countdown, confirm returned, penalty confirmation (100% or
    custom + mandatory reason), overdue "Food not returned"; non-pending cards show a
    read-only refund footer. Return force-close threshold unified to env-driven
    `RETURN_FORCE_CLOSE_MINUTES` default **20** (policy change from hard-coded 120) shared by
    card gate, action and sweep. All Orders lazily loads delivered + settled cancellations,
    default 7 IST days, 15/page, optional `?q=`/date range, tenant-filtered, uncached,
    server-validated; minimal date-input `ReportRangePicker` (no `react-day-picker` dep).
  - **#200:** owner cancellation accepts released `confirmed` (DB-clock release gate),
    `preparing`, `ready`, never `out_for_delivery`; no return/OTP/penalty; full online refund
    once via `executeRefund` + late-capture reconciliation; frozen rider pay untouched;
    `cancelled_by='owner'` labelled "Restaurant cancelled".
  - **Batch gate:** lint (0 errors, 4 pre-existing warnings), typecheck, touched unit tests
    (35 files / 350 tests), `npm run test:db` embedded-Postgres replay (2 files / 10 tests),
    `npm run build`, `npm run verify:static`, `npm run verify:build-secrets`, and one batch
    diff review whose findings were fixed (All Orders tab re-entry cache, tenant-prefixed
    tab URL, uncaptured-payment refund display/unresolved predicate, server-configured
    force-close window prop, cancelled search spinner reset, penalty input validation,
    stale two-hour docs). Note: grouped jsdom runs on the 2-CPU machine can need
    `--pool forks`; each touched file passes individually.

- **Spec #135 implementation complete on `spec/135-integration` (2026-12-27, PR #156):**
  all remaining adoption tickets implemented on a single integration branch (`spec/135-integration`,
  targeting `master` via PR #156) with `npm run verify:spec` passing (exit 0: `lint` 0 errors /
  4 pre-existing warnings, `typecheck`, `verify:static` 17 static + 13 tenant gates, `440` unit
  files / `4205` tests, `test:db` embedded-Postgres migration replay `1` file / `3` tests across
  `151` migrations, `next build` 20/20 static pages, `verify:build-secrets` clean):
  - **Workstream C (`#140`–`#143`):** tenant-scoped `AddAddressSheet` + delivery-location row (`#140`),
    `HeaderLocationChip` wired via `HomeClient` -> `Header` when `tenantId` is present (`#141`),
    Razorpay UPI-only `"Pay using PhonePe UPI"` + primary `"Place Order"` + phone-gated COD driven
    from tenant bootstrap without `NEXT_PUBLIC_*` UI gating or edits to approval-gated
    `paymentSettingsActions.ts` (`#142`), and tenant-derived `cancellationPolicyCopy` (`#143`).
  - **Workstream A (`#144`–`#147`):** order card header redesign & unified `cancelOrderByOwner`
    (`#144`/`#145`, ported from `spec/135-owner-orders`), `rapido-drop` JWT role + `/drop/[token]`
    page + reserved `'drop'` slug + `/drop/*` proxy headers under `#132` approval (`#146`), and
    unified `RapidoDispatch` panel with `qrcode` QR minting, live countdown, `"New QR"`, Book/Unbook/
    Dispatched controls, and preserved WhatsApp tools (`#147`), plus tenant-scoping hardening on
    `bookForRapido`/`unbookRapido` and `tenantDb(tenantId)` conversions in `ownerActions.ts`.
  - **Workstream B (`#148`–`#151`):** three additive migrations (`20261227000001_tenant_rider_base_pay.sql`,
    `20261227000002_settlement_breakdown_snapshots.sql`, `20261227000003_return_pay_and_peak_pay.sql`)
    splitting tenant `rider_base_rate_per_km`, adding return-pay and IST peak-pay toggles/windows,
    freezing `rider_earning` / `rider_base_pay` / `rider_return_pay` / `rider_peak_pay` at placement,
    flipping `deliver_order` / `resolve_customer_unreachable` / batching / cancellations / rider reads off
    `delivery_fee`, extending `settle_rider_week` (12 args) + owner settlement views (`Base pay`,
    `Return pay`, `Peak pay`) while keeping rider surfaces total-only, and regenerating
    `src/types/database.types.ts` via `npm run db:types`.
  - **Operational follow-up before merge:** apply the 3 new `20261227000001`–`20261227000003`
    migrations to the env test DB (`npm run test:integration` / Playwright E2E against hosted DB,
    and update `src/tests/e2e/acceptance-payout.spec.ts` if targeting the new split payout UI).
- **CI/testing alignment (2026-12-27):** `package.json` adds
  `test:e2e:full` (`playwright test`) and `verify:predeploy` is now
  `npm run verify:spec && npm run test:e2e:full`. `.github/workflows/ci.yml` adds an
  on-demand/nightly `full-e2e` job (`workflow_dispatch` or `schedule`,
  `ubuntu-24.04`, 120-min timeout, preflight for Supabase/DB/Razorpay/E2E secrets,
  shared `e2e-shared-db` concurrency, private-repo failure artifacts) and includes
  `github.event_name` in the workflow concurrency group so a push cannot cancel the
  nightly E2E run. `.claude/skills/implement-spec/` is now tracked so `/implement-spec`
  exists on fresh clones; `docs/TESTING.md` updated for the command/CI tables.
  Proof: YAML parses with all four jobs, `npx playwright test --list` finds 140 tests
  in 47 files, `npm run verify:static` passes.
- **Test-infrastructure adoption + legacy cleanup batch (2026-12-27, uncommitted,
  branch `spec/135-owner-orders`):** ported verification practices from the sibling
  `go4bite-code` repo. `CLAUDE.md` gains tiered Verification, Test Integrity,
  Anti-patterns and Verified gotchas; `.scratch/multi-tenant-saas/spec.md` gains a
  `## Testing Decisions` contract. New `npm run verify:spec` (lint + typecheck +
  verify:static + test + test:db + build + verify:build-secrets).
  `vitest.integration.config.ts` calls `assertIntegrationEnv()` at config load
  (`src/tests/integration/support/env.ts`) so missing/placeholder Supabase env fails
  instead of silently skipping; new helpers `support/requestContext.ts` (mocked
  `next/headers`) and `support/baseline.ts` (`snapshotTenantSettings`), plus unit test
  `integrationEnv.test.ts`. Embedded-Postgres harness extracted to
  `src/tests/unit/migrations/support/embeddedPg.ts` and reused by
  `bootstrapReplay.test.ts`. Static gates enforce no new `readFileSync` migration tests
  and fail-fast integration config. Playwright fixtures in
  `src/tests/e2e/support/fixtures.ts` add tracked `resources` teardown, tenant settings
  snapshot/restore, `newAdminContext`/`newRiderContext`. CI: smoke + integration share
  concurrency group `e2e-shared-db`, preflight secret checks, private-repo-only artifact
  upload, integration env adds `SUPABASE_DB_URL` + `NEXT_PUBLIC_RESTO_ID`; triggers
  aligned — smoke on push/same-repo PRs, integration nightly + `workflow_dispatch` only.
  Housekeeping: `.scratch/**` ignored by ESLint/Vitest; added missing
  `allocate_order_invoice_number` row to `docs/SECURITY-DEFINER-AUDIT.md`.
  **Legacy license/plan prune:** removed unused license/plan modules, routes, actions,
  components, scripts, tests, smoke entry and docs references (`src/lib/license.ts`,
  `plans.ts`, `monthlyUsage.ts`, `licenseActions.ts`, `usageActions.ts`,
  `LicenseLock.tsx`, `RenewalCard.tsx`, `PlanUsage*`, `/admin/plan*`,
  `check-clone-license.mjs`, `docs/central-license-plan-fields.sql`, `test:license`).
  Kept `supabase/migrations/20260918000000_license_table.sql` (and its
  `apply_migrations.mjs` entry) because it creates `restaurants.restaurant_id` used by
  the apex deployment bridge. **Test drift fixed:** `adminSessionCookie` helper uses
  `domain` + `path: '/'` (Chromium `__Host-` rejection on http); `cod-cancel-window`
  stage-0 expectations aligned (zero fee/refund, `accepted_at: null`); 10 integration
  suites repaired for path-derived tenant headers, tenant location/memberships, v2
  settings and refund/payment expectations; return-handback stage-3 cancel now uses
  customer `cancelOrder` (S1-06 blocks raw admin cancel from `out_for_delivery`);
  confirmed-order fixtures backdated to 60s instead of 10m to avoid hosted-DB
  `pg_cron` `auto_reject_expired_orders()` racing tests (5m30s cutoff). **Production
  fix:** new additive migration `20261227000000_deliver_order_after_cancelled_stop1.sql`
  lets `deliver_order` / `deliver_order_leave_at_door` deliver batch stop 2 after stop 1
  was owner-resolved/cancelled (report closed; deferred return clock starts on stop-2
  delivery); registered in `scripts/apply_migrations.mjs`, applied to the `.env` DB, and
  covered by a new live integration test. **Skipped tests:** `rpc-lockdown` placeholder
  replaced with real behavioral anon denial proof for `auto_reject_expired_orders`;
  `menuAi-live.test.ts` is an explicit manual Vertex probe gated by
  `RUN_LIVE_MENU_AI=1` (documented in `docs/TESTING.md`) — the only remaining integration
  skip. **Proof:** `npm run verify:spec` exits 0 (lint 0 errors/4 pre-existing warnings,
  typecheck, static + tenant-scoping gates, 428 unit files / 3989 tests, embedded
  migration replay 1 file / 3 tests incl. new migration, build, secret scan clean).
  Live integration against `.env` DB: 48 passed | 1 skipped (49 files), 245 passed |
  1 skipped (246 tests). E2E smoke: 14/14 passed (3.8m) after seeding active
  `rider_memberships` for fresh riders in `cod-happy-path` (and membership cleanup).
- **Port batch in working tree (uncommitted) — #110 bell lag, page-load #133–#138,
  action-queue #157–#160/#150, rider nav latency #146, and Terminal earnings parity #155:**
  implemented per `docs/plans/2026-12-19-go4bite-code-issue-port-PLAN.md`, tested,
  typecheck + verify:static + build pass; targeted ESLint clean in all touched files (full
  lint shows only pre-existing errors under `.scratch/` and warnings in untouched tests).
  #134 admin-layout snapshot includes stale `confirmedOrders` pruning (matches reference
  review fix). **Workstream 2 (action-queue) done:** owner admin orders, batch
  recommendations, lost-batch alerts, pending returns, pickup code, and rider info moved
  off Server Actions onto abortable no-store GET routes (`/api/admin/orders`,
  `/api/admin/batch-recommendations`, `/api/admin/lost-batch-alerts`,
  `/api/admin/pending-returns`, `/api/admin/orders/[orderId]/pickup-code`,
  `/api/admin/riders/[riderId]`); rider dashboard polls `/api/rider/dashboard` on a 10 s
  cadence with abort/backoff/auth-expiry streak; `OwnerDashboardClient`, `PickupCodePanel`,
  `RiderPanel` and rider dashboard page updated with fetch-based tests (20 files / 355
  tests touched passing). **Workstream 3 (#146 rider APK nav latency) done:** shared
  Bearer + active-membership gate `authenticateRiderGetRequest` (`requireRiderMembership`,
  fail-closed 401/503) powers abortable `/api/rider/history` and `/api/rider/earnings`
  routes; tenant-scoped `readRider24HHistory` (ADR-0003/0005 payable cancellations only)
  and `readRiderEarningsHistory`; `withAbortTimeout`; History/Earnings views show
  error+Retry; Earnings polls single-flight with exponential backoff + visibility refresh;
  rider dashboard history uses `fetchHistory` (8 s timeout, 30 s TTL, abort on
  unmount/logout/forced refresh). New/updated tests: 10 files / 274 tests passing.
  **Workstream 3 (#155 Terminal earnings parity) done:** `computeRiderStats` in
  `src/lib/riderDashboardRead.ts` now composes today/week earnings with saas's
  `computeSettlementBreakdown` (delivered + payable cancelled-after-pickup via
  `isSettlementPayableCancellation` with `cancellation_stage`/`utf_at`, cancelled legs
  windowed by `updated_at`, null/zero excluded, IST today/Monday boundaries, return-leg
  pay stays 0 per ADR-0003/0005, both order reads filter `restaurant_id = tenantId`);
  delivered-only counts/distance; stats omitted on any read failure/timeout. Updated tests:
  `riderActions.test.ts`, `riderDashboardActions.test.ts`, `failure-path-sweep.test.ts`,
  new `riderStatsParity.test.ts` (4 files / 170 tests passing). Added live-browser E2E
  `src/tests/e2e/rider-terminal-earnings.spec.ts` (plus Terminal stats `data-testid`s);
  targeted run passed (`npx playwright test src/tests/e2e/rider-terminal-earnings.spec.ts
  --project=e2e-src --no-deps --workers=1`). The broader Playwright suite was not green
  when its serial-global project was pulled in as a dependency: 4 pre-existing failures
  (`__Host-admin_session` cookie validation in `acceptance-settings-delivery` /
  `failure-path-sweep`, plus stale offer/fee expectations in `offer-scenarios` /
  `checkout-fee-display`); full-suite repair is a separate batch. #139 live verification
  and the remaining workstreams (#113 ratings aggregate, #126/#152/#153 report date range,
  #5 rider speed/tracker) are next in plan order; nothing committed/pushed yet.
- **Adjacent-repo issue triage (2026-12-19, plan):**
  `docs/plans/2026-12-19-go4bite-code-issue-port-PLAN.md` classifies the 27 open GitHub
  issues in `Repobolt32/go4bite` (`E:\desktop\go4bite\go4bite-code`): 14 are
  tenant-independent adoption candidates in 6 workstreams (page load #132–#139, rider
  APK nav latency #146, rider Terminal earnings #154/#155 minus saas's no-return-leg
  policy, rider bell lag #110, ratings aggregate #113, rider speed/tracker #5), plus
  recently merged action-queue (#157–#160) and report-range (#126/#152/#153) workstreams
  absent here. Next session: pick a workstream and turn it into tickets/implementation.

- **Integration target:** `master`, via PR + required checks (`Lint, unit tests, build`, `secret-scan`).
- **S4 accounts/auth slice is merged and env-DB verified (close-out
  2026-12-13):** #100→#111, #101→#113, #102→#114, #103→#116, #104→#119, #105→#120,
  #106→#115, #107→#117, #108→#112, #109→#121, #110→#122. The live two-tenant S4 suite
  passed **31/31 against the env-configured DB** (`bgwzvaprkorvfzxdigpj`; 7 files:
  admin-auth, switcher, rider session, customer session, platform provisioning,
  webhook path isolation, payment-secret isolation). The agent run's earlier
  throwaway-DB evidence did not meet #110 criterion 1 (no Docker/throwaway) and is
  superseded by the env-DB proof — see `docs/agents/s4-verification.md` ("Env-DB
  proof", incl. the 18-migration apply and test-row cleanup). The normal gate passes.
  **Next frontier:** write the next slice spec (S5 = P5 lockdown or P4.5 POS — owner's
  call; see spec §9); the #81 real-phone recheck stays open.
- **Branch:** `master` at `d392660e` (PR #122 merge) plus the uncommitted S4
  close-out edits — clean except untracked local notes. `CI` and `Security Scan` are
  green on `d392660e`; the `quality` job runs the
  full gate (migration-prefix check, lint, typecheck, static gates, unit tests, embedded-DB
  migration replay, build, build-secret scan), so the green CI run is the gate evidence for the
  merged tree. **S1 and S2 are complete and merged** (#58–#71); #44 is closed. The live
  two-tenant suite does not run in the general CI or the agent gate (`integration` is
  gated by `vars.INTEGRATION_ENABLED`); it is a manual operator step against the
  env-configured DB at slice handoff. `scripts/ci/bootstrap.sh` is removed
  (retired 2026-12-13, deleted 2026-12-15) and the agent workflow does not call it.
- **S3 WhatsApp order recovery is merged and its ticket chain is closed:** #78 (#82), #75
  (#84), #76 (#85), #79 (#88), #80 (#89), and #77 (#97, live two-tenant evidence). #81 was
  closed 2026-12-13 on code-complete status, and the #74 parent is closed. **#81 carries a
  recheck obligation** — its real-phone acceptance pass is not finished (see below).
- **#81 evidence already in hand:** owner approval for the `src/lib/auth.ts` TTL/issued-at
  change is recorded on #74 (2026-12-12T17:20:34Z); the two-tenant live suite passed **10/10**
  against the bootstrapped throwaway Supabase in agent run 49072016384 (`bootstrap-result.json`
  ok in 82s); flag-off behaviour is covered by `TrackRecoveryForm` VC-S7 and the recovery-action
  flag tests; the recovery-logger calls carry only error codes/status, never phone, code, or
  hash; every S3 PR merged through required checks. **Remaining for #81:** the real-phone
  staging pass (wrong, expired, replayed, resent codes; new-device recovery; cancel from the
  recovered session) and the staging-log inspection. Those need a handset with the approved
  WhatsApp Authentication template; #81 was closed pending that recheck (see below).
- **#81 staging pass (2026-12-13, closed pending recheck):** driven on a real handset (OnePlus CPH2487,
  Android 16) against the hosted E2E Supabase project with a local mock Graph API because Meta
  credentials are not available yet. Verified: flag-on form; wrong code rejected (DB attempt
  counter incremented); a valid code recovered the seeded order (`TEST-OTP-1`); the session
  cookie was then deleted and a fresh OTP recovered again from a clean new-device session; the
  order detail renders and reaches the cancel confirmation. **Not yet verified:** the cancel
  confirm itself, replayed/expired-code rejection, and the staging-log scan; real WhatsApp
  delivery is blocked on Meta credentials. The mock sender config lives only in the git-ignored
  `.env.local` (`WHATSAPP_API_BASE_URL=http://127.0.0.1:3100`) and must be removed when real
  credentials arrive. The hosted test DB was missing `20261210000002_cancellation_policy.sql`,
  which was applied additively (no drops) to unblock the order detail/cancel path. #81 was
  closed for phase tracking with this residual list in its closing comment; reopen or comment
  there when credentials arrive.
- **No open PRs other than S4-11 (#110).** No open `ready-for-agent` leaf tickets after it;
  S5–S6 have no tickets yet.
- **Known red CI job:** `Build Android APK (Capacitor)` fails on every `master` push because
  `CAPACITOR_SERVER_URL` (and the optional `ANDROID_KEYSTORE_BASE64` signing set) are not
  configured as repo secrets; it refuses to build without a target URL. `CI` and `Security Scan`
  are green.
- **Agent pipeline:** removed 2026-12-15. The CI agent workflow, parked-run
  approver, supervisor/retry scripts, `scripts/ci/verify.sh`, `.github/CODEOWNERS`,
  `docs/agents/agent-pipeline.md`, and the user-level `setup-github-action` recipe
  are deleted. Implementation follows the Matt Pocock skills locally (`/implement`,
  `/tdd`, `/code-review`); PRs go through normal CI and are merged by a human.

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
| #78 S3-04 remove phone-only backdoor + static gates | #82 | `00ee9116` |
| #75 S3-01 bound customer-session TTL + issued-at | #84 | `c14a8a07` |
| #76 S3-02 tenant-scoped WhatsApp order recovery | #85 | `baddbb43` |
| #79 S3-05 track-page recovery-state fallback | #88 | `e912f594` |
| #80 S3-06 migration registration, types, rollout docs | #89 | `1f3b90b5` |
| #77 S3-03 live two-tenant isolation + abuse evidence | #97 | `93330fa5` |
| #100 S4-01 M6 schema + atomic provisioning | #111 | `e4ad33f1` |
| #101 S4-02 account-based admin authentication | #113 | `a45b8900` |
| #102 S4-03 restaurant switcher | #114 | `3a03faa0` |
| #103 S4-04 tenant-bound rider session/membership gate | #116 | `30eb6ffb` |
| #104 S4-05 customer session tenant claim | #119 | `330f7dd7` |
| #105 S4-06 platform session + operator surface | #120 | `392dabda` |
| #106 S4-07 encrypt tenant payment secrets | #115 | `db5074a7` |
| #107 S4-08 webhook path cutover + per-tenant replay | #117 | `0e4ffccb` |
| #108 S4-09 remaining M7 RPC tenantization | #112 | `36aca515` |
| #109 S4-10 static-gate guardrails | #121 | `4e828f7c` |

## Ticket frontier

- **Open issues:** #99 (S4 spec) and #98 (S4 parent plan) — closed by the S4 close-out
  (see below) once this batch lands. Everything else in S4 is closed and merged
  (#100–#110). #81 (S3-07 final verification/staging) and the #74 S3 parent were
  closed 2026-12-13; #81 is code-complete with the real-phone acceptance pass still
  outstanding. #75–#80 and #77 are merged and closed; #41–#56 are merged and closed; the
  #44 S2 parent/spec issue is closed as completed.
- **Next step:** write the next slice spec and tickets (spec §9 orders P4.5 POS before
  P5 lockdown; S5 = P5 if POS is deferred — owner's call). The standing recheck is the
  #81 real-phone pass: when Meta credentials (`WHATSAPP_PHONE_NUMBER_ID`,
  `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_OTP_TEMPLATE_NAME`, `WHATSAPP_OTP_TEMPLATE_LANG`) and the
  handset number arrive, reopen #81, restart the dev server on 3001 and the mock Graph API on
  3100, confirm the cancel from the recovered session, run the replay/expired checks and the
  log scan, and record the result. The clean-DB acceptance run for S1/S2 remains an operational
  step (`docs/agents/s1-verification.md`, `docs/agents/s2-verification.md`).
- **S3–S6:** S3 has only the human staging pass left; S4 is merged, env-DB verified
  31/31, and closed (`docs/agents/s4-verification.md`); S5–S6 have no tickets yet.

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

- **Agent pipeline removed (2026-12-15):** deleted `.github/workflows/claude-agent.yml`
  (auto-merge), `.github/workflows/agent-supervisor.yml`,
  `.github/workflows/approve-agent-runs.yml`, `scripts/ci/*`, `.github/CODEOWNERS`,
  `docs/agents/agent-pipeline.md`, and the user-level `setup-github-action` skill.
  The repo is back to the Matt Pocock skills plus normal pull-request CI.
- **S4 database policy (standing) + close-out (2026-12-13):** no Docker, no
  `supabase start`, no separate/throwaway Supabase. CI's DB proof is `npm run
  test:db` (embedded-Postgres replay); the live two-tenant suite runs against the
  env-configured DB as a manual operator step at slice handoff, deleting only its
  own tenant-tagged rows. **Env-DB proof:** the 18 pending
  migrations (`20261210…`–`20261213000004`) were dry-run in a rolled-back
  transaction (18/18 clean), then applied to `bgwzvaprkorvfzxdigpj` in one
  transaction (guarded `webhook_events` ledger confirmed empty); the 7-file suite
  then passed 31/31 against the env DB, and the 8 orphan test `accounts` left by
  `customer-session-binding`/`payment-secrets-isolation` were deleted. The earlier
  throwaway-DB 31/31 is retained only as history. Record:
  `docs/agents/s4-verification.md`.
- **S4 verification (2026-12-13, #110):** the live two-tenant S4 suite passed 31/31
  (env DB; see the close-out note above). Added `tenancy/payment-secrets-isolation.live.test.ts`
  so sealed payment secrets are proven across two provisioned tenants (the legacy
  `payments/payment-settings-live.test.ts` still needs a configured deployment tenant). E2E
  login specs now fill email + password at `/<slug>/admin/login`; global setup seeds an owner
  account/membership and a platform admin; `authTokens.ts` mints account/membership-epoch
  tokens and uses the host-only `__Host-admin_session` cookie; the platform
  login-and-provision smoke is `src/tests/e2e/platform-provisioning.smoke.spec.ts`. Playwright
  itself is MANUAL (browser + dev servers; smoke is gated by `vars.E2E_ENABLED`); the E2E
  bypass tenant rewrite is unit-tested in `proxy-tenant.test.ts`. Proof: `bash
  scripts/ci/verify.sh`. Record: `docs/agents/s4-verification.md`.
- **S3 recovery acceptance (2026-12-13):** all seven sub-issues are closed (#78→#82, #75→#84,
  #76→#85, #79→#88, #80→#89, #77→#97, #81 closed on code-complete status). #81 needs a
  real-phone recheck when Meta credentials arrive; owner approval for the `auth.ts` TTL/issued-at change is already recorded
  on #74 (2026-12-12T17:20:34Z), the live two-tenant suite passed 10/10 in run 49072016384,
  and CI is green on `93330fa5`. The recovery logger emits only error codes/status, never
  phone, code, or hash.
- **Agent CI hardening (2026-12-13):** extracted the inline Supabase bootstrap to
  `scripts/ci/bootstrap.sh` (polls `supabase status -o env` until the API/keys appear; writes
  `bootstrap-result.json` on success and failure; redacts keys) and the proof gate to
  `scripts/ci/verify.sh` (migration-prefix check, lint, typecheck, verify:static, test,
  test:db, build, verify:build-secrets). The parked-run approver now checks the **PR author**
  is a bot (`claude[bot]`/`app/claude`/`github-actions[bot]`) plus the git author name, because
  PR #97's API commit author is `github-actions[bot]` after the token fallback. The supervisor
  now handles run-level `cancelled` when the `claude` job failed (run 49061570585 was missed),
  reads `bootstrap-result.json`, and retries only transient classes. `approve-parked` exits
  when the `claude` job completes instead of holding the concurrency group for 125 minutes.
  Added `.github/CODEOWNERS`; updated action pins to checkout v7.0.1 / upload-artifact v7.0.2.
  Second pass (same day): the post-agent PR gate (required checks + merge; bot-author /
  `Closes #N` filter; `AGENT_REQUIRED_CHECKS`), supervisor classes
  `ci-red`/`ci-timeout`/`no-checks`/`no-pr`/`unmerged`/`gate-error` with failed-check detail in
  the retry comment, and the prompt's existing-PR resume instruction. The live red path was
  verified against PR #97 (`AGENT_PR_GATE_FAILED`; classify `ci-red`).
  Remaining manual steps (ruleset: require code-owner review, strict checks, remove
  `RepositoryRole:5` bypass; add integration/live DB to required checks; central reusable
  workflows + nightly controller) are recorded in the `setup-github-action` skill.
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
