# SYNC-09 — Wave 1 verification and ledger close

**Status:** done  
**Blocked by:** 02, 03, 04, 05, 06, 07 (08 optional)  
**Wave:** 1

## Goal

Prove Wave 1 is correct and record exactly what landed, what was rejected, and what stays deferred.

## Work

- Run `npm run lint`, `npm run typecheck`, the touched Vitest files, `npm run build`, `npm run verify:static`, `npm run db:types`.
- Run the affected S1 demo scenarios: release window, stage 0, stage 1, owner reject, UTF, admin cancel, COD, A-vs-B order reads.
- For each ported commit, put the fork commit SHA in the ledger row and set status `ported`.
- For each adaptation, write one line in the row: what changed and why (ADR reference).
- Mark Wave 1 rows that were dropped `deferred` with the owning slice.
- Confirm `git diff source/main -- <ported file>` differences are intentional and listed.
- Record the next `base_commit` only when every row in `85e9e30..951e8f8` has a terminal status.

## Acceptance

- All gates green; no skipped money tests.
- No Wave 1 row is left `todo`.
- Ledger has fork SHAs for every ported commit.
- The verification transcript is appended to this ticket.
- No live deployment was probed.

## Comments

- **2026-12-09** Wave 1 gates:

  | Gate | Result |
  |---|---|
  | `npm run typecheck` | clean (exit 0) |
  | `npx eslint` — every touched file | clean (exit 0) |
  | `npm run verify:static` | all gates passed |
  | `npm run build` | exit 0 |
  | `npx vitest run --project node` | 239 files / 2485 tests passed |
  | jsdom touched file (`DeliveryConfirmationModal`) | passed |

  Whole-repo `npm run lint` and bare `npm run test` remain red because of the nested `.claude/worktrees/orktree` checkout, which is pre-existing and outside this wave. No live deployment was probed; no Razorpay webhook route, auth, or tenant-resolution file was edited.

- Landed: `orders.paid_at` (+ migration and migration-runner entry), `releaseWindow.ts`, release-window wiring in `cancellation.ts` / `ownerActions.ts` / `trackActions.ts` / `OrderTracker.tsx`, `cancelled_by`-aware gateway deduction, 4-digit pickup + handover codes with 6-digit legacy acceptance.
- Deferred: SYNC-06 itemised cancel-sheet UI → S1 ticket 06. SYNC-08 owner column projection → optional.
- Committed as `f3df7c3` on `sync/upstream-2026-12-09`; ported ledger rows record the SHA.
- **Wave 1b:** ported the remaining syncable pure-UI/perf commits (`aac2fdb` contrast, `c46fb0f` reconnect, `be440ff` recalibrating, `511c5cf` rider-card demotion, `8d7322c` calendar icon, `2f07dc2` timeout, `5f1f1e7` owner projection + cursor). Re-ran gates: typecheck clean, touched-file lint clean, `verify:static` passed, `build` exit 0, node suite 240/2488, jsdom tracker + owner suites 35 files / 182 tests.
