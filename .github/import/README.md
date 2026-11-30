# Source-import CI

Automation for the phased import described in
`.scratch/multi-tenant-saas/import/`. The workflow merges source A's common
history into a branch, applies deterministic exclusions, lets a headless Claude
Code session resolve the remaining conflicts and adapt migrations, runs the
gates, and opens a **draft** PR. It never merges, never touches production, and
never pushes the agent's credentials.

## Files

| File | Purpose |
|---|---|
| `exclusions.list` | Git pathspecs restored to `origin/master` (or removed if A added them) after every merge. Generator-managed files are deliberately absent. |
| `pr-body.md` | Draft-PR template with the human review gates. |
| `scripts/preflight.sh` | Fails closed on missing pins, credentials, rollback tag, docs reset, or a red baseline. |
| `scripts/graft-and-merge.sh` | Creates the run branch, applies the Wave-1 graft, stages `git merge --no-commit --no-ff <pin>`, drops the replace ref. |
| `scripts/apply-exclusions.sh` | Restores/removes every manifest path; leaves true conflicts for the agent. |
| `scripts/guard.sh` | Post-agent invariants: merge parent, tenant core untouched, exclusions untouched, workflow untouched, migration names, clean tree. |
| `scripts/publish.sh` | Pushes the branch with the PAT and creates/updates the draft PR. |
| `setup-wizard.sh` | Interactive wizard that provisions the secrets and variables below. Run `bash .github/import/setup-wizard.sh` from the repository root. |

## Required secrets

| Secret | Scope |
|---|---|
| `ANTHROPIC_API_KEY` **or** `CLAUDE_CODE_OAUTH_TOKEN` | Claude Code auth. Set exactly one. |
| `IMPORT_PAT` | Fine-grained token: **Contents read** on `Repobolt32/go4bite`; **Contents read/write**, **Pull requests read/write**, **Actions read**, **Workflows read/write** on `Repobolt32/go4bite-saas`. `Workflows` is required because the import brings A's workflow changes. |
| `IMPORT_DB_URL` | Postgres URL of a **throwaway** Supabase project. Never production. Use the pooler URL (port **6543**): `apply_migrations.mjs` rewrites 5432, but `supabase gen types` does not. Reset/recreate the project before each wave — the script replays the full chain and does not track applied migrations. |
| Existing CI secrets | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_PASSWORD`, `JWT_SECRET`, `E2E_VERIFICATION_SECRET`, Razorpay **test** keys if the suite needs them. Must point at the same throwaway project as `IMPORT_DB_URL`. |

## Required variables

| Variable | Effect |
|---|---|
| `IMPORT_DB_ENABLED=true` | **Required for `wave1`/`wave2`.** Runs migrations, typegen, and the integration suite inside the import job before the quality gates. |
| `E2E_ENABLED=true` | Lets `ci.yml` run the smoke job on the import PR. |
| `INTEGRATION_ENABLED=true` | Lets `ci.yml` run its integration job on the import PR. |
| `IMPORT_ALLOW_LEGACY_DOCS=1` | Only for an intentional skip of the docs-reset prerequisite. |

Set them with the wizard (walks you through the GitHub and Supabase dashboards):

```bash
bash .github/import/setup-wizard.sh
```

Or by hand (run these yourself — this file does not execute them):

```bash
gh secret set ANTHROPIC_API_KEY  --repo Repobolt32/go4bite-saas
gh secret set IMPORT_PAT         --repo Repobolt32/go4bite-saas
gh secret set IMPORT_DB_URL      --repo Repobolt32/go4bite-saas
gh variable set IMPORT_DB_ENABLED --body true --repo Repobolt32/go4bite-saas
```

## Dispatch order

Dispatch from the default branch (`master`); the workflow always bases the run
branch on `origin/master`.

1. `phase=preflight`, `dry_run=true` — must be green.
2. `phase=wave1`, start with `dry_run=true` to inspect the patch artifact; then
   re-dispatch with `dry_run=false` to push and open the draft PR.
3. Review the PR (quality + DB verification + smoke). Record approval for the
   destructive pickup-OTP migration. Merge with a **merge commit** — no squash,
   so the imported second parent survives.
4. Recreate/reset the throwaway DB to a clean post-Wave-1 schema state (the
   migration runner replays from the first file), then `phase=wave2` (same
   dry-run → publish flow).

Each dispatch uses a run-numbered branch
(`import/source-common-<phase>-r<run_number>`) so no force-push is ever needed.
If a run must be retried, close the superseded PR first.

Private-repo Actions minutes are limited. Budget one dry run and one published
run per wave; the import job can consume well over an hour of runner time.

## Security model

- The checkout never persists credentials (`persist-credentials: false`).
- The agent step receives only the Claude credential — no PAT, no DB URL.
- The PAT is used only by the fetch step and the publish step; the source
  remote is removed after fetching.
- `verify:static`, the guard, and human PR review are the tenant-isolation
  backstop.
- The agent may run arbitrary shell inside the ephemeral runner. It has no
  push credentials and no production secrets; this is accepted for this
  trusted internal job.

## Dry-run artifacts

- `import-<phase>-diff` — `git diff --binary origin/master..HEAD`.
- `import-<phase>-log` — commit list + merge stat.
- `claude-output-<phase>` — the headless session's JSON result (uploaded even
  on failure).

## Cost / time

The agent is capped at `--max-turns 300` and `--max-budget-usd 50` (the budget
cap is applied only with `ANTHROPIC_API_KEY`; OAuth sessions skip it). The
import job timeout is 330 minutes and includes migrations, typegen, and the
integration suite on the throwaway DB before the quality gates. A full gate run
(lint, typecheck, static, unit, build) happens once inside the agent and once in
the workflow as an independent check.
