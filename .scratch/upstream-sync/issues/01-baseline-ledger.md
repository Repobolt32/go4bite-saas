# SYNC-01 — Baseline, branch, and ledger

**Status:** done  
**Blocked by:** none  
**Wave:** 1  
**Source range:** `85e9e30..951e8f8`

## Goal

Start Wave 1 from a known-green baseline and a complete classification of every upstream commit, so no port is done from memory.

## Work

- Confirm `source/main` resolves to `951e8f8` and `package.json` is unchanged upstream.
- Create `sync/upstream-2026-12-09` from `master`.
- Record the baseline results of: `npm run lint`, `npm run typecheck`, the current unit suite, `npm run build`, `npm run verify:static`.
- Validate `docs/upstream-sync.md`: 56 commits, every row has bucket, wave, and status; no blank rows.
- Create `.scratch/upstream-sync/issues/` and link this ticket set from the ledger.
- Do not port code in this ticket.

## Acceptance

- Branch exists and is pushed only if the user asks.
- Baseline commands are recorded with their pass/fail state in this ticket's comments.
- Ledger has exactly 56 commit rows and one terminal-or-todo status each.
- No product code changed.

## Out of scope

- Any port. Any migration. Any change to `master`.

## Comments

- **2026-12-09** Baseline confirmed: `source/main` = `951e8f8` (2026-12-08), 56 commits since `85e9e30`, no `package.json` change. Branch `sync/upstream-2026-12-09` created from `master`, not pushed.
- Ledger validated: 56 rows, each with bucket, wave, and status. Ticket set created under `.scratch/upstream-sync/issues/`.
- Baseline gates on untouched `master`: typecheck clean, `verify:static` clean, build clean. Whole-repo `npm run lint` already red before this work — Vitest/ESLint both pick up the nested `.claude/worktrees/orktree` copy (300+ `require()` lint errors). Recorded as environmental; verification uses `npx eslint <touched files>` and `--project node` instead.
