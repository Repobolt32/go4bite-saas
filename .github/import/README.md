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

## Agent credential

The import agent runs headless Claude Code through the **OpenCode Go** gateway.
The workflow sets `ANTHROPIC_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS`, and
`ANTHROPIC_MODEL` explicitly (the gateway's default model is not available), and
the `ANTHROPIC_API_KEY` secret holds the OpenCode console token:

```bash
opencode-console token | gh secret set ANTHROPIC_API_KEY --repo Repobolt32/go4bite-saas
```

A `CLAUDE_CODE_OAUTH_TOKEN` secret still satisfies preflight, but the workflow's
gateway variables assume the OpenCode token. Set exactly one of the two.

## Required secrets

| Secret | Scope |
|---|---|
| `ANTHROPIC_API_KEY` **or** `CLAUDE_CODE_OAUTH_TOKEN` | Agent auth. The wizard reads the OpenCode token automatically. |
| `IMPORT_PAT` | Fine-grained token: **Contents read** on `Repobolt32/go4bite`; **Contents read/write**, **Pull requests read/write**, **Actions read**, **Workflows read/write** on `Repobolt32/go4bite-saas`. `Workflows` is required because the import brings A's workflow changes. |
| `IMPORT_DB_URL` | Postgres URL of the **current** Supabase project, from `.env` (`SUPABASE_DB_URL`). Use the pooler URL (port **6543**): `apply_migrations.mjs` rewrites 5432, but `supabase gen types` does not. The project is populated, so the workflow runs **read-only** by default: typegen only, no migration replay, no integration suite. |
| Existing CI secrets | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_PASSWORD`, `JWT_SECRET`, `E2E_VERIFICATION_SECRET` — read from `.env`. Razorpay **test** keys only if a suite needs them. |

## Required variables

| Variable | Effect |
|---|---|
| `IMPORT_DB_ENABLED=true` | **Required for `wave1`/`wave2`.** Turns on database verification inside the import job. |
| `IMPORT_DB_MODE=types-only` | Default. Regenerates `src/types/database.types.ts` against the current project and **skips** migration replay and the integration suite. |
| `IMPORT_DB_MODE=full` | Opt-in. Replays the entire migration chain and runs the integration suite. Only use on an empty or disposable database — the migration runner has no tracking table and stops on first error. |
| `E2E_ENABLED=true` | Lets `ci.yml` run the smoke job on the import PR. Leave unset for the current live project. |
| `INTEGRATION_ENABLED=true` | Lets `ci.yml` run its integration job on the import PR. Leave unset for the current live project. |
| `IMPORT_ALLOW_LEGACY_DOCS=1` | Only for an intentional skip of the docs-reset prerequisite. |

Set them with the wizard:

```bash
bash .github/import/setup-wizard.sh
```

Or by hand (run these yourself — this file does not execute them):

```bash
opencode-console token | gh secret set ANTHROPIC_API_KEY --repo Repobolt32/go4bite-saas
gh secret set IMPORT_PAT         --repo Repobolt32/go4bite-saas
gh secret set IMPORT_DB_URL      --repo Repobolt32/go4bite-saas  < <(grep '^SUPABASE_DB_URL=' .env | cut -d= -f2-)
gh variable set IMPORT_DB_ENABLED --body true        --repo Repobolt32/go4bite-saas
gh variable set IMPORT_DB_MODE    --body types-only  --repo Repobolt32/go4bite-saas
```

## Dispatch order

Until this setup merges to `master`, dispatch with
`--ref chore/import-ci-setup` so GitHub uses the updated workflow. After the
merge, dispatch from `master`; the workflow always bases the run branch on
`origin/master`.

1. `phase=preflight`, `dry_run=true` — must be green.
2. `phase=wave1`, start with `dry_run=true` to inspect the patch artifact; then
   re-dispatch with `dry_run=false` to push and open the draft PR.
3. Review the PR (quality + DB verification + smoke). Record approval for the
   destructive pickup-OTP migration. Merge with a **merge commit** — no squash,
   so the imported second parent survives.
4. `phase=wave2` (same dry-run → publish flow).

Each dispatch uses a run-numbered branch
(`import/source-common-<phase>-r<run_number>`) so no force-push is ever needed.
If a run must be retried, close the superseded PR first.

Private-repo Actions minutes are limited. Budget one dry run and one published
run per wave; the import job can consume well over an hour of runner time.

## Security model

- The checkout never persists credentials (`persist-credentials: false`).
- The agent step receives only the gateway token — no PAT, no DB URL.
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

The agent is capped at `--max-turns 300` and `--max-budget-usd 50`. The import
job timeout is 330 minutes. In the default `types-only` mode the DB step
regenerates types and moves on; the full migration replay and integration
suite run only with `IMPORT_DB_MODE=full`. A full gate run (lint, typecheck,
static, unit, build) happens once inside the agent and once in the workflow as
an independent check.
