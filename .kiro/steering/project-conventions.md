---
inclusion: always
---
# Project Conventions

## Commands (npm — no pnpm/yarn in this repo)
```bash
npm run dev                 # dev server (next dev --hostname 0.0.0.0)
npm run build                # production build — must pass before claiming done
npm run lint                 # eslint (includes type-aware checks via eslint-config-next)
npm run test                  # vitest run (unit tests)
npx playwright test          # E2E tests (full suite)
npm run test:cod:unit        # COD-slice unit tests only
npm run test:cod:integration # COD-slice integration tests (vitest.integration.config.ts)
npm run test:cod:e2e         # COD-slice Playwright tests
npm run verify:cod           # lint + build + all COD-slice tests, in order
```
There is no separate `typecheck` script — `next build` and `eslint` cover type errors for this project. If you need a standalone check, `npx tsc --noEmit` works against `tsconfig.json` (test files are excluded there).

## Definition of Done
- Run `npm run lint` and `npm run build` before claiming any code works.
- Run `npm run test` for any logic change; add/adjust the matching test file next to existing ones (`*.test.ts`/`*.test.tsx` colocated with unit code, or under `src/tests/unit/...` mirroring `src/app`/`src/lib`/`src/hooks`).
- If `npm run build` fails, it is not done.

## Testing
- Unit: Vitest — colocated `*.test.ts(x)` files and `src/tests/unit/**` — run with `npm run test`.
- Integration: `src/tests/integration/cod/**` — run with `npm run test:cod:integration` (separate Vitest config, `vitest.integration.config.ts`).
- E2E: Playwright — `src/tests/e2e/**` — run with `npx playwright test` (or the scoped `npm run test:cod:e2e`).
- Non-trivial logic always gets one test. Trivial one-liners do not.
- Known gap per `progress.md`: `offerActions`, `settlementActions`, `riderActions`, `adminActions`, `ownerActions` have some or partial coverage — check before assuming a test exists.

## Session Startup Order
1. Read `progress.md` (primary status file — always read first, updated 2026-07-30 as of this writing)
2. Check `.planning/active/DESIGN.md` and `IMPL-PLAN.md` if the task touches in-progress work
3. Check relevant skills in `.agents/skills/` for the task domain (per `AGENTS.md` routing table)
4. If `graphify-out/graph.json` exists, run `graphify query "<topic>"` before touching any file

## Source of Truth
- `progress.md` — current build status and next steps (updated after every feature slice)
- `src/app/actions/` — business logic, 13 files (per `progress.md`: ~66 exported functions)
- `supabase/migrations/` — canonical data model, 24 migrations
- `src/types/database.types.ts` — generated Supabase types, regenerate after schema changes rather than hand-editing
- `docs/superpowers/specs/` — design specs (read before implementing a feature)
- `docs/superpowers/plans/` — slice plans (implementation detail)
- `.planning/active/` — current DESIGN.md / IMPL-PLAN.md
- `.planning/*.md` outside `active/` — stale historical plans, do not treat as current guidance
- Many root-level `.md` reports (`BUG-KILL-REPORT.md`, `handoff_bug.md`, `continue.md`, etc.) are historical session artifacts, not live specs — verify dates/content before relying on them

## Git
- Conventional commits: `feat:`, `fix:`, `chore:`, `docs:`, `test:`
- No push to main without explicit instruction.
- No `git add .` — stage specific files only.

## After Every Code Change
- If `graphify-out/graph.json` exists, run `graphify update .` to keep the code graph current.
- Update `progress.md` after completing a feature slice or session — keep the Build Status table and "What's Built"/"In Progress"/"Known Issues" sections accurate.
