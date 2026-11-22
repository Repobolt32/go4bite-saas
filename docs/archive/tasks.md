# Task Tracker — Owner-Side Batching Fix (B1–B5) — HISTORICAL

> **Closed.** This tracker covers the owner-side batching fix. Its source prompt
> `BATCH-NIGHTLY-PROMPT.md` was removed in the SaaS fork. Current work is
> `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md`.

Branch: `batch/post-hoc-merge` (create before Phase 1).
Source of truth for WHAT/WHY: `BATCH-NIGHTLY-PROMPT.md` (historical). This file tracks status only.

## Phase 1 — B3 display fix
- [x] 1.1 Audit all `#`-prefix render sites (TerminalView :267/:290, OrderCard :71, HistoryView, DeliveryConfirmationModal, admin)
- [x] 1.2 Failing tests: helper unit tests + `##`-never-renders component assertions
- [x] 1.3 Implement `formatFriendlyId`, apply at audited sites
- [x] 1.4 Vitest affected suites pass
- [x] 1.5 Commit `fix(display): normalize friendly_id rendering`

## Phase 2+3 — Alert + post-hoc merge (combined ship)
- [x] 2a.1 Engine TDD tests (eligible / opposite-dir / OFD / diff-rider / null-location / saving math)
- [x] 2a.2 Implement `isHeldPairBatchable` + `findLostBatchPairs` (+ G1 boundary comment)
- [x] 2a.3 Engine tests pass → commit
- [x] 2b.1 Write `2026XXXXXX_join_batch_held_pair.sql` (SQL-computed geo, guarded UPDATEs, cap=2 assertion, REVOKE)
- [x] 2b.2 Patch `database.types.ts` Functions map
- [x] 2b.3 Deploy migration; throwaway verify (95° raises, 2.0× detour raises, N-cluster merges)
- [x] 2b.4 Commit `feat(batch): merge_batch RPC with geo + same-rider guards`
- [x] 2c.1 Action TDD tests (happy + guards + ownerSaving<=0 + RPC throw + merge-rec kind)
- [x] 2c.2 Implement `getLostBatchAlerts` + `combineHeldPair` + shared `priceTrip` + `kind` field
- [x] 2c.3 Action tests pass → commit
- [x] 2d.1 Component tests (merge banner + pay disclosure + separate alert map)
- [x] 2d.2 Implement OwnerDashboardClient wiring + OrderCard banner + TerminalView explainer
- [x] 2d.3 Component tests pass → commit

## Phase 4 — B5 integration tests
- [x] 4.1 `src/tests/integration/` RPC guard tests (skip-if-no-DB): 95° raises, 2.0× detour raises
- [x] 4.2 Integration tests pass → commit

## Phase 5 — B1/B2 spec strike
- [x] 5.1 Strike `sec-fixes-plan.md` batch bullets + rewrite verify step 3
- [x] 5.2 Mark `unresolved-issues.md:21` resolved
- [x] 5.3 `git diff --stat` shows only the two files → commit

## Phase 6 — Close-out
- [x] 6.1 `npm run build` passes, 0 errors
- [x] 6.2 `npm run test` passes (unit + integration)
- [x] 6.3 `npm run lint` passes, 0 errors on changed files
- [x] 6.4 Live replay: merge → joint dispatch → single settlement + opposite-dir block
- [x] 6.5 TEST cleanup verified (0 rows, stats reverted) + changelog note

## Verification log (fill during /goal session)
| Check | Result | Evidence |
|---|---|---|
| build | ✅ PASS | `npm run build` — Next 16.3.0 Turbopack, all routes rendered. Caught + fixed: exported sync `priceTrip` in `'use server'` module broke build → moved to `src/lib/batchPricing.ts` (commit 44f89be) |
| unit tests | ✅ 768/768 (62 files) | `npm run test`. Caught + fixed: TerminalView grouped-card test asserted stale copy `1 rider · 1 trip · …` → updated to `Combined by restaurant · 1 trip total ₹97` (commit 44f89be) |
| integration (RPC guards) | ✅ 3/3 live | `batch_held_pair_rpc.test.ts` via `vitest.integration.config.ts`: 95° raises direction-mismatch, 2.0× raises detour guard, eligible merge + shared batch_id + audit row |
| component (`##`, banner) | ✅ PASS | MergeBanner 6/6, MergeAlertDashboard 2/2, TerminalView 36/36 (E251 `cookies()` noise in component tests is pre-existing test-env behavior, not a failure) |
| lint | ✅ 0 errors | 12 warnings, all pre-existing in unrelated test files; none in changed/new files |
| live replay | ✅ 3/3 live | Temp `batch_live_replay_tmp.test.ts` (deleted after run): (1) same-direction held pair → `findLostBatchPairs` alert w/ lostSaving>0 → `priceTrip` disclosure ownerSaving>0, split sums to trip → `join_batch_held_pair` merge → per-stop `rider_earning` + audit row → joint `out_for_delivery` → shared-batch grouped invariant → deliver both → settlement dedup counts 1 trip, earnings = trip total; (2) opposite-direction pair → no alert + RPC raises `direction mismatch`; (3) zero leftovers |
| cleanup | ✅ 0 rows | All `TEST REPLAY` orders/riders/batches deleted, verified via LIKE queries. No stats to revert: replay never invoked settle (no `rider_settlements` rows), and delivery writes no rider counters |

## Close-out note (changelog)
Owner-side post-hoc merge shipped on `batch/post-hoc-merge`: held same-rider
solos now surface a merge alert with pay disclosure (`getLostBatchAlerts`),
merge atomically with dual engine + SQL geo gates (`combineHeldPair` /
`join_batch_held_pair`), and settle as one trip. Rider batching stays
owner-initiated only (B1/B2 spec struck as superseded). Friendly-ID rendering
normalized via `formatFriendlyId`. Commits: 1f22c86, a1f6937, f3e2fae,
4711402, 9baf6be, 45c095f, 6511420, 44f89be.
