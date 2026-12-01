# Phase 1 — Preflight (no product change)

**Goal:** prove the repository, source history, rollback point, and baseline
gates are ready before any merge. This phase makes no commit, branch, or push.

**Mode:** local.

## One-time human setup

1. **Commit the working-tree docs reset.** The import reads committed state
   only: retire `.agents/`, `AGENTS.md`, `GEMINI.md`, `GOAL.md`, `todo.md`,
   `batch_todo.md`, `docs/plans/`, `docs/specs/`, `docs/archive/`,
   `docs/superpowers/**`.
2. **Keep the rollback point.** The annotated tag `pre-import-2026-11-30` must
   point at `d310373`.
3. **Run the checks locally:** `PHASE=preflight bash .github/import/scripts/preflight.sh`.

## Checks run by the preflight script

`.github/import/scripts/preflight.sh` fails closed on:

- missing required files (phase docs, exclusion manifest, scripts);
- a shallow checkout;
- missing pin commits (`5342114`, `8cf7d80`, `1f8bf31`, `85e9e30`, `d310373`);
- legacy pre-SaaS docs still tracked on `master`;
- graft proof: with `git replace --graft 5342114 8cf7d80`, merge-base with
  `1f8bf31` must be `8cf7d80`;
- a rollback tag that exists but does not point at `d310373`.

## Behaviour-based verification criteria

| ID | Behaviour | Verification | Pass condition |
|---|---|---|---|
| P1.1 | The clone has the fork's full history and the source's three checkpoints. | `preflight.sh` pins + `git rev-parse --is-shallow-repository`. | Exit 0. |
| P1.2 | A graft connects B's root to A's baseline, so the wave merge is a true 3-way merge rather than a snapshot. | Temporary `git replace --graft 5342114 8cf7d80`; assert `merge-base(HEAD, 1f8bf31) = 8cf7d80`. | Exit 0; the replace ref is deleted afterwards. |
| P1.3 | `master` is green before the import starts. | `npm run lint`, `npm run typecheck`, `npm run test`, `npm run verify:static` on `master`. | All exit 0. |
| P1.4 | A durable rollback point exists. | `pre-import-2026-11-30^{commit} = d310373`. | Tag resolves to the pre-import commit. |
| P1.5 | Source A is fetchable and the agent session works. | `git fetch source main`; start the local agent session. | Both succeed. |
| P1.6 | Full verification can run against a throwaway DB only. | Point the local env at the throwaway Supabase project; no production credentials in the shell. | Throwaway project confirmed. |
| P1.7 | The repository is in the intended post-docs-reset state. | `git ls-files` over the retired doc paths. | Empty. |

## Exit criteria

- All P1 VCs pass.
- No branch or commit was created by this phase.
- Phase 2 (`wave1`) is authorised.

## Rollback

None needed: Phase 1 makes no changes.
