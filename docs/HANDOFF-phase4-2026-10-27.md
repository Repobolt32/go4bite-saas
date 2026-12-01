# HANDOFF — Phase 4 (Security / Ops Verification) — 2026-10-27

> Next session: **pure goal session**. Read this file first, then AGENTS.md and
> `docs/plans/2026-10-26-phase4-security-ops-verification-PLAN.md`.
> **No worktrunk.** Do not create/switch worktrees, do not run `git-wt`/`wt`.
> Work directly in the existing directory below.

- Worktree: `E:\desktop\go4bite\go4bite-code\.worktrees\phase3-4`
- Branch: `feat/phase3-4-return-money-security`
- Head: `774b79d` (Phase 3 commit; 3 commits ahead of master `8ab80ae`)
- Phase 3 goal: COMPLETE (archived). Phase 4 goal: PAUSED (was being executed).
- Working tree: dirty with Phase 4 work only (6 files; see §3). Nothing from Phase 4 committed yet.

## 1. Mission

Finish `docs/plans/2026-10-26-phase4-security-ops-verification-PLAN.md`
task-by-task, tick every `- [ ]`, and close the goal only when every row of its
"Goal-Session Verification Map" has pasted evidence. Task 8 is approval-gated
(inventory only). Task 2 needs a branch push to prove CI green — ask first.

## 2. Hard rules (carry over)

- Commit only on this branch; never master, never merge.
- Explicit `git add <paths>` only — **no `git add -A`**.
- Never stage `.env`, `.env.local`, `.claude/`, or
  `docs/refund-payment-core-issues-2026-10-25.md`.
- Never print or commit secret values.
- No restaurant-specific values in migrations/code.
- Do not rotate keys, rewrite history, force-push, or delete `.env` without
  explicit confirmation (Task 8).
- Do not run a blanket `supabase db push` (Phase 4 Task 4 gate); it is not
  needed — see §4 Task 4.
- On any red gate/ambiguity: stop and report with `goal_block`.

## 3. Uncommitted diff (Phase 4)

```
 M .opencode/scripts/security_scan.py   # --fail-on-match, tightened patterns, skips fixtures
 M next.config.ts                        # outputFileTracingExcludes += '.env*'
 M scripts/apply_migrations.mjs          # allowlist += 20261026200000_return_penalty_evidence.sql
 M scripts/test_db_probes.mjs            # anon RPC/table + dish_ratings probes
 M todo.md                              # VC evidence + accepted risks (VC-4.5-A, VC-4.5-OBS)
?? .github/workflows/security.yml        # CI secret scan + build artifact scan + env-audit
```

Also untracked (intentional, do not commit unless asked):
`HANDOFF-phase4-2026-10-27.md`, `.superpowers/sdd/...` (gitignored scratch:
briefs, dev logs, full-test.log, helper scripts).

The `scripts/apply_migrations.mjs` edit was applied **after** the last full test
run and is **unverified** (the verification command was aborted). Verify it first.

## 4. Phase 4 task status

| Task | Status | Evidence / remaining |
|---|---|---|
| 1 — VC-1.2 artifact scan | DONE | `.env*` excluded; `npm run build` exit 0; `rg -il "sk_test\|sk_live\|rzp_(live\|test)_[A-Za-z0-9]{16,}" .next` → no match; direct value scan of `.next/static` + `.next/server` for JWT_SECRET/CRON_SECRET/SUPABASE_SERVICE_ROLE_KEY/RAZORPAY_KEY_SECRET → NONE. `.next/cache` + `.next/dev` (Turbopack caches that held env values) were deleted; regenerate as needed. No `release/` or APK present. Electron ships only `electron/.next/standalone/**/*` and copy-standalone skips `.env*`. |
| 2 — VC-1.3 CI secret scan | PARTIAL | `.github/workflows/security.yml` added. Local: canary `sk_test_canary` in `src/app/scan-canary.tmp.ts` → script exit 1 CRITICAL; removed → exit 0 SECURE. **CI green run PENDING: branch push needs user approval.** If declined: record VC-1.3 CI row pending and do not claim the plan complete. |
| 3 — VC-4.5 anon probe | DONE | `node scripts/test_db_probes.mjs` exit 0: anon EXECUTE false for `settle_rider_week`, `force_close_stale_returns`, `deliver_order`; `order_return_otps` absent from anon grants; `rider_locations` anon grants `[]`; `db_now` anon EXECUTE true → filed `VC-4.5-A` (accepted risk, timestamp-only). Broad anon SELECT grants on legacy tables all have RLS on + service-role policies → `VC-4.5-OBS` (dated accepted risk, re-audit at multi-tenant RLS). `node scripts/check_realtime.js` exit 0 (publication empty). |
| 4 — VC-OPEN-1 dish_ratings | DONE (no push) | Live DB already hardened: `dish_ratings` RLS=true; grantees only postgres + service_role; `chk_app_settings_rating_threshold` and `idx_dish_ratings_order_deleted` present. No `db push` needed. |
| 5 — VC-OPEN-2 logout race | DONE | Handler already awaits `setRiderOnline(..., false)` before `logoutRider`/`router.push` (`src/app/rider/dashboard/page.tsx:340-345`). 5 consecutive `npx vitest run src/app/rider/dashboard/page.test.tsx --pool=threads` → 28/28 each. (Default fork pool twice hit a 60s worker-start timeout under load; runner issue, not the test. Use `--pool=threads`.) |
| 6 — P6 quoteOrder throttle | DONE (already implemented) | `quoteOrder` already has `rateLimit('quote_order_ip_<ip>', 10)` + license gate in `src/app/actions/orderActions.ts`. Test `orderActions.quote.test.ts` covers blocked limiter (15/15 with push tests). Do **not** add a duplicate limiter; AGENTS says reuse. P21 recorded as D4-2 accepted risk (in-memory limiter is per-instance). |
| 7 — P8 push scoping | DONE (unit) | `pushSubscriptionActions.test.ts` has P8 steal-token + delete-scoped cases; 15/15 with quote test. Manual two-rider browser probe **not run** (needs two rider sessions); VC row passes on unit evidence, note the manual probe as not performed. |
| 8 — VC-1.1 rotation/purge | INVENTORY ONLY | `git log --all --full-history -- .env` → empty; only `.env.example` ever committed (019ca6c, 938ac8e). Current `.env` key names inventoried; no values printed. No rotation/purge/history rewrite performed (approval-gated). |
| 9 — final sweep | INCOMPLETE | Lint exit 0 (8 pre-existing warnings). Full unit run #2: 4 files / 7 tests failed (details §5). Build exit 0. `npm run test:e2e:smoke` **not run yet** (must be 15/15). Phase 4 plan checkboxes **not ticked yet**. Phase 4 commits **not made**. |

## 5. Full-suite failures to triage (run #2, after embedding postgres binary)

Command: `npx vitest run --reporter=dot` → `4 failed | 312 passed | 2 skipped`,
`7 failed | 2674 passed | 13 skipped`.

1. `src/tests/unit/migrations/runnerCoverage.test.ts > CS-04` — **our regression**:
   new migration missing from `scripts/apply_migrations.mjs` allowlist.
   **Fix applied but unverified**: line `'supabase/migrations/20261026200000_return_penalty_evidence.sql'` added.
2. `src/tests/unit/actions/orderLifecycle.test.ts` — 2 failures (dispatchOrder).
3. `src/tests/unit/actions/ownerActions.test.ts` — 3 failures (`recoverStuckRefunds`
   sweep; two `initiateRefund ambiguous failures (F21)` cases).
4. `src/tests/unit/actions/ownerSearchDispatch.test.ts` — 1 failure
   (offline refusal / SOLO dispatch).

Items 2-4 are in files **not touched by Phase 4**; Phase 3 touched
`ownerActions.ts` (returns functions only), so determine flake vs. regression:
run those files individually. If they still fail, run the same files in the main
clone at master (`workdir=E:\desktop\go4bite\go4bite-code`) to check whether they
are pre-existing. Do not modify master.

First verification command (unverified allowlist fix):
```
npx vitest run src/tests/unit/migrations/runnerCoverage.test.ts ^
  src/tests/unit/actions/orderLifecycle.test.ts ^
  src/tests/unit/actions/ownerActions.test.ts ^
  src/tests/unit/actions/ownerSearchDispatch.test.ts --reporter=dot
```
(`^` is PowerShell line continuation.)

Environment note: the worktree `node_modules` was missing
`@embedded-postgres/windows-x64/native/bin/initdb.exe`; it was copied from the
main repo. If `bootstrapReplay.test.ts` fails with ENOENT again, re-copy that
package. Do not treat it as a code failure.

## 6. Exact next steps (in order)

1. Read this file, AGENTS.md, Phase 4 plan. Set the goal from §8.
2. Verify allowlist fix (§5 command). Triage the 6 unrelated failures.
3. `npm run lint && npm run test && npm run build` (tier 3). Must be green.
4. `npm run test:e2e:smoke` → **15/15**. (Playwright auto-starts dev servers;
   `reuseExistingServer: true`. Port 3000 must be free or reusable.)
5. Tick every Phase 4 plan `- [ ]` → `- [x]` (leave Task 2 Step 2/CI unticked
   if push is declined).
6. Commit A (explicit paths):
   `next.config.ts`, `.opencode/scripts/security_scan.py`,
   `.github/workflows/security.yml`, `scripts/test_db_probes.mjs`,
   `scripts/apply_migrations.mjs`
   Message (plan label; add body noting P6 was already implemented + migration
   allowlist fix):
   `chore(security): CI secret scan, quoteOrder throttle, artifact scan wiring (VC-1.2/1.3, P6)`
7. Commit B (explicit paths): `todo.md`,
   `docs/plans/2026-10-26-phase4-security-ops-verification-PLAN.md`
   Message: `docs: security tracker evidence 2026-10-26`
8. **Ask before pushing** (`git push -u origin feat/phase3-4-return-money-security`).
   If approved: wait for the `Security Scan` workflow, paste job URL/status.
   If declined: record VC-1.3's CI row as pending and do **not** claim the plan
   complete.
9. Write the final report: files changed, commit SHAs, verification commands +
   results, remaining gates (CI push, Task 8 approval, manual P8 probe, P21).
10. Close the goal only when every VC row has evidence. If CI is pending, leave
    the goal open / `goal_block` with the exact blocker.

## 7. Phase 3 (DONE — do not redo)

Commit `774b79d` `feat(returns): penalty economics, force-close evidence, SLA cron, suspension (R-4..R-6, R-8)`.

- 16 files; migration `20261026200000_return_penalty_evidence.sql` adds
  penalty/evidence columns + `riders.penalty_count` and replaces
  `force_close_stale_returns` to stamp `force_close_reason` + `notes`.
- `confirmFoodReturn(orderId, opts)` / `forceCloseReturn(orderId, opts)` with
  penalty cap = `orders.cancellation_refund_amount`, evidence, suspension at
  `RETURN_PENALTY_SUSPEND_THRESHOLD` (default 3).
- `computeSettlementEarnings` pays return legs only when `status='returned'`
  and subtracts `penalty_amount` (negative allowed).
- `/api/cron/returns-sla` (CRON_SECRET via `checkCronAuth`, heartbeat).
- Verified: lint 0 errors; build green; 56 targeted tests; live 401 → 200
  `{ok:true,closed:1}`; DB row `0e50b814-fbac-4d71-93d0-93e90d429c9f`
  `force_closed`/`system_force_close` with reason+notes.
- Side effects: Phase 3 migration was applied directly to the configured
  remote Supabase DB (idempotent additive SQL; not a blanket db push), and that
  pre-existing stale pending return was force-closed (leg ₹53 forfeited,
  penalty 0). Do not repeat.

## 8. Goal-session kickoff (paste into `goal_set` next session)

- **objective:** Execute `docs/plans/2026-10-26-phase4-security-ops-verification-PLAN.md` task-by-task in order — artifact + CI secret scans, anon RLS/RPC probe, dish-ratings migration apply, logout-race fix, quoteOrder throttle, push-scoping verification; Task 8 (VC-1.1 rotation/purge) is APPROVAL-GATED: prepare, never run without explicit user confirmation.
- **successCriteria:** Every row of "Goal-Session Verification Map" (bottom of phase4 plan) passes — canary secret FAILS the scan then clean tree passes, probes show anon denied on all privileged RPCs (only rider_locations exception), throttle + push-scoping tests green, 5× green logout-race runs, tier-3 gate + 15/15 smoke — with every tracker item closed-with-evidence or dated accepted-risk in todo.md.
- **constraints:** Work only in `E:\desktop\go4bite\go4bite-code\.worktrees\phase3-4`; no worktrunk/worktree commands; localhost + throwaway Supabase + Razorpay test keys only (rules of engagement in todo.md); never stage `.env`/`.claude`; no `git add -A`; ask before any branch push; Task 8 needs explicit approval — pause (`goal_block`) at those gates; on any red gate, stop and report.

## 9. Verification map — current status

Phase 3: all rows pass (see committed plan + `todo.md` history in `774b79d`).

Phase 4:
- VC-P4-1 (secrets cannot ship): local negative+positive pass; **CI job pending push**.
- VC-P4-2 (anon denied): PASS (probe output in §4 Task 3).
- VC-P4-3 (quote abuse throttled): PASS (`orderActions.quote.test.ts` blocked-limiter case).
- VC-P4-4 (push scoping): PASS unit; manual two-rider probe not run.
- VC-P4-5 (history clean): PASS (`git log --all --full-history -- .env` empty); rotation not needed/not run.
- VC-P4-6 (every tracker item evidence/risk): PASS after `todo.md` commit (diff reviewed).
- (all): lint PASS; full unit **RED 7 → fix applied, unverified**; build PASS; smoke **NOT RUN**; CI **PENDING**.

## 10. Do-not list

- Do not add a second quoteOrder limiter (P6 already exists at 10/min IP + license gate).
- Do not run `supabase db push` for dish_ratings (already applied) or for any
  other migration without asking.
- Do not rotate keys / purge history / force-push (Task 8 approval gate).
- Do not stage the handoff file or `.superpowers/` scratch.
- Do not re-run Phase 3 tasks; do not edit the Phase 3 plan further.
