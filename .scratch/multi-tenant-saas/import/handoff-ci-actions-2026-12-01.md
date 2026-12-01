# Handoff — source import on GitHub Actions (2026-12-01)

## Goal

Run the phased source import (`.scratch/multi-tenant-saas/import/phase-2-wave1.md`,
`phase-3-wave2.md`) as a GitHub Actions pipeline. No Anthropic login, no throwaway
Supabase: the agent goes through the **OpenCode Go gateway**, and the DB target is the
**current Supabase** from `.env` (project `bgwzvaprkorvfzxdigpj`), used read-only.

Use Matt Pocock skills:
- `mattpocock-skills:wizard` — human-only provisioning steps.
- `mattpocock-skills:pr` — write/refresh the PR body.
- `mattpocock-skills:handoff` — next handoff.
The current Claude session was started before all 38 skills were enabled; **restart
Claude Code** so the full plugin skill list loads (plugin edits live in
`C:\Users\iamku\.claude\plugins\cache\claude-plugins-official\mattpocock-skills\1.3.1`).

## Where the work lives

- Setup worktree: `E:\desktop\goodrest-ci-setup`, branch `chore/import-ci-setup`,
  HEAD `42e7ac5` (pushed). PR #1: https://github.com/Repobolt32/go4bite-saas/pull/1
- Main worktree `E:\desktop\goodrest-claude` is **mid-merge of wave1** (`1f8bf31`) with
  conflict markers. Do not continue or clean it; the CI pipeline exists to do this merge.
- Run branch names are generated per run: `import/source-common-<phase>-r<run_number>`.

## Done

Workflow `.github/workflows/source-import.yml`:
- Agent step uses `ANTHROPIC_API_KEY` + `ANTHROPIC_BASE_URL=https://opencode.ai/inference/anthropic`
  + `ANTHROPIC_CUSTOM_HEADERS=x-opencode-plugin: opencode-console/0.1.16`
  + `ANTHROPIC_MODEL=opencode-go/deepseek-v4.1-flash` (gateway default model is unavailable);
  haiku/small = `opencode-go/mimo-v2.6-flash`. OAuth line removed.
- DB step is mode-aware: `IMPORT_DB_ENABLED` gates it; `IMPORT_DB_MODE=types-only`
  (default) regenerates `src/types/database.types.ts` only; `full` also replays
  `scripts/apply_migrations.mjs` and runs the integration suite. Types-only skips both.
- Quality gates include `npm run verify:scheduler`.

Also updated: `preflight.sh` (mode validation, OpenCode wording, integration creds required
only in `full`), `setup-wizard.sh` (stages 3–7: auto-read OpenCode token; read `.env`
read-only; vars `IMPORT_DB_ENABLED=true`, `IMPORT_DB_MODE=types-only`; dispatch on the
checked-out branch), `.github/import/README.md`, and the PR body in
`C:\Users\iamku\AppData\Local\Temp\import-ci-setup-pr.md`.

GitHub repo state (values never printed):
- Secrets: `ANTHROPIC_API_KEY` (from
  `C:\Users\iamku\.local\share\opencode-console\cli\opencode-console.exe token`),
  `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
  `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
  `IMPORT_DB_URL` (from `SUPABASE_DB_URL`), `JWT_SECRET`, `ADMIN_PASSWORD`,
  `E2E_VERIFICATION_SECRET`. `IMPORT_PAT` was already set.
- Vars: `IMPORT_DB_ENABLED=true`, `IMPORT_DB_MODE=types-only`.
  `INTEGRATION_ENABLED` and `E2E_ENABLED` are deliberately **unset** (live project).
- Latest `ci.yml` run on master is green (`9dfce9e`).

## Blocker (start here)

Dispatch failed:

```bash
gh workflow run source-import.yml --repo Repobolt32/go4bite-saas \
  --ref chore/import-ci-setup -f phase=preflight -f dry_run=true
# HTTP 422: Workflow does not have 'workflow_dispatch' trigger
```

Verified: default branch is `master`; the API shows `workflow_dispatch` on master's
`source-import.yml`; branch `chore/import-ci-setup` exists at `42e7ac5`; workflow
`436125958` is `active`. A dispatch from `master` was attempted but the **user rejected
it and nothing ran** — do not dispatch from master without explicit approval (master's
workflow is the older one, without the OpenCode env / types-only mode).

Diagnose the 422 without launching waves. Suggested checks: the exact API response through
`gh api --method POST "repos/Repobolt32/go4bite-saas/actions/workflows/436125958/dispatches"`,
whether the "Run workflow" button appears for the branch in the Actions UI, and whether a
minimal `workflow_dispatch`-only workflow on the branch dispatches (test on a scratch
branch, not master). Fix that first, then dispatch preflight from `chore/import-ci-setup`.

## After preflight

1. `phase=preflight, dry_run=true` must be green.
2. `phase=wave1, dry_run=true`; inspect the diff/log artifacts.
3. `phase=wave1, dry_run=false` pushes the branch and opens the draft PR.
4. Review PR (quality + DB typegen + guard). The destructive pickup-OTP migration needs
   explicit human approval before any full migration replay.
5. Merge with a **merge commit** (no squash, imported second parent must survive).
6. `phase=wave2`, same dry-run → publish flow.

## Hard rules

- Never run `IMPORT_DB_MODE=full` against the current Supabase. It has 44 public tables,
  47 restaurants, 5 orders, and no `supabase_migrations` tracking; the replay is
  untracked and stops on first error. Full mode only on an empty/disposable DB, with
  user confirmation.
- Never print secret values. `gh secret set` from stdin only.
- Approval-gated files and tenant-core rules in `CLAUDE.md` still apply to the agent's PR.
- The setup branch's workflow is the only one with the current edits until PR #1 merges.
