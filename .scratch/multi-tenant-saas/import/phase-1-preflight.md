# Phase 1 — Preflight (no product change)

**Goal:** prove the repository, source history, credentials, rollback point, and
baseline gates are ready before any merge. This phase pushes nothing and changes
nothing.

**Workflow:** Actions → Source import → `phase=preflight`, `dry_run=true`.

## One-time human setup

1. **Commit and push the working-tree docs reset.** The runner cannot see
   uncommitted files. This means the 427 deletions / 14 edits already present in
   the local working tree (retiring `.agents/`, `AGENTS.md`, `GEMINI.md`,
   `GOAL.md`, `todo.md`, `batch_todo.md`, `docs/plans/`, `docs/specs/`,
   `docs/archive/`, `docs/superpowers/**`), plus this import folder,
   `.github/import/`, and `.github/workflows/source-import.yml`.
2. **Push the rollback point.** Create and push the annotated tag
   `pre-import-2026-11-30` on `d310373`. The original plan kept it local; CI
   needs a remote marker, so this is a deliberate deviation.
3. **Add repository secrets:**
   - `ANTHROPIC_API_KEY` *or* `CLAUDE_CODE_OAUTH_TOKEN` — Claude Code auth.
   - `IMPORT_PAT` — fine-grained token, *Contents: read* on
     `Repobolt32/go4bite`, *Contents: write* on `Repobolt32/go4bite-saas`.
     Used both to fetch A and to push the PR branch (so CI triggers).
   - `IMPORT_DB_URL` — Postgres URL of a **throwaway** Supabase project (for
     migrations and typegen). Never production.
   - The integration/E2E secrets already referenced by `ci.yml`
     (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `JWT_SECRET`, etc.).
4. **Add repository variables (optional for preflight, mandatory for waves):**
   - `IMPORT_DB_ENABLED=true` — required for `wave1`/`wave2`: migrations,
     typegen, and integration run inside the import job before the gates.
   - `E2E_ENABLED=true`, `INTEGRATION_ENABLED=true` — enables the existing
     smoke/integration jobs on the PR.
   - `IMPORT_ALLOW_LEGACY_DOCS=1` — only if you intentionally skip step 1.
5. **Dispatch `phase=preflight, dry_run=true`.**

## Machine checks run by the workflow

`.github/import/scripts/preflight.sh` fails closed on:

- shallow checkout, missing pin commits (`5342114`, `8cf7d80`, `1f8bf31`,
  `85e9e30`, `d310373`), or an unexpected HEAD outside the fork history;
- missing Claude credential or `IMPORT_PAT`;
- `IMPORT_DB_ENABLED=true` with an empty `IMPORT_DB_URL`;
- legacy pre-SaaS docs still tracked on `master` (unless explicitly allowed);
- graft proof: with `git replace --graft 5342114 8cf7d80`, merge-base with
  `1f8bf31` must be `8cf7d80`;
- latest `ci.yml` run on `master` not green;
- a rollback tag that exists but does not point at `d310373`.

## Behaviour-based verification criteria

| ID | Behaviour | Verification | Pass condition |
|---|---|---|---|
| P1.1 | The runner can see the fork's full history and the source's three checkpoints. | `preflight.sh` pins + `--is-shallow-repository=false`. | Exit 0. |
| P1.2 | A graft connects B's root to A's baseline, so the wave merge is a true 3-way merge rather than a snapshot. | Temporary `git replace --graft 5342114 8cf7d80`; assert `merge-base(HEAD, 1f8bf31) = 8cf7d80`. | Exit 0; replace ref exists only in the ephemeral runner. |
| P1.3 | `master` is green before the import starts. | `gh run list --workflow ci.yml --branch master` latest run. | `status=completed`, `conclusion=success`. |
| P1.4 | A durable rollback point exists. | `pre-import-2026-11-30^{commit} = d310373`. | Tag resolves to the pre-import commit. |
| P1.5 | The workflow can authenticate to Claude and to both private repos. | Secrets non-empty in `preflight.sh`. | Claude credential + `IMPORT_PAT` present. |
| P1.6 | Full verification can run against a throwaway DB only. | `IMPORT_DB_ENABLED`/`IMPORT_DB_URL` check; secret names are separate from production secrets; wave phases require the flag. | Flag off for preflight; on for waves only with URL and integration credentials present. |
| P1.7 | The repository is in the intended post-docs-reset state. | `git ls-files` over the retired doc paths. | Empty (or explicitly overridden). |

## Exit criteria

- All P1 VCs pass.
- No branch, tag, or PR was created by this phase.
- Phase 2 (`wave1`) is authorised.

## Rollback

None needed: Phase 1 makes no repository changes.
