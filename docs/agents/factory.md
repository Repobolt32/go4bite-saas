# Factory Operations

Reference for the autonomous factory. Read it before changing
`.github/workflows/claude.yml`, `.github/workflows/agent-review.yml`, or
`.github/workflows/factory-retro.yml`, and before running a retro.

## Topology

| Workflow | Role | Writes |
| --- | --- | --- |
| `claude.yml` | Implementer: `ready-for-agent` issue to one PR | contents, pull requests, issues |
| `agent-review.yml` | Cold reviewer: one verdict comment | PR comments; read-only otherwise |
| `factory-retro.yml` | Retro: proposals as one PR | contents, pull requests |

## Retro permission boundary

The retro's token is scoped by `permissions:` in `factory-retro.yml`:
`contents: write`, `pull-requests: write`, `issues: read`, `id-token: write`.
It has no `workflows: write`.

The retro can therefore edit `CLAUDE.md`, `AGENTS.md`, `.claude/**`, and
`docs/agents/**`, but it cannot commit `.github/workflows/**`: the GitHub API
returns `403 Resource not accessible by integration` as soon as the tree
contains a workflow path. The retro prompt still lists
`.github/workflows/**` as an allowed target. Treat workflow changes as a
written proposal in the PR body, not a committed change. A human must add
`workflows: write` to the workflow's `permissions:` block before a retro can
land them itself.

## Retro branch and concurrency

- **Unique branch**: use `retro/<YYYY-MM-DD>-<run_id>`. A date-only branch
  collides with an earlier same-day retro; `retro/2026-12-10` is already the
  head of PR #16, so a second run cannot open a new PR on it.
- **Serialize**: add
  `concurrency: { group: factory-retro, cancel-in-progress: false }`. Three
  retro runs started within six seconds of the 2026-12-10 dependency merges
  (runs 48565530050, 48565544487, 48565567333), so the merged-PR count and the
  branch must be read by one run at a time.
- **Check open PRs first**: a fix already open (for example #16 or #24) is not
  a candidate; cite it instead of re-proposing it.

## Reviewer gate evidence

The reviewer checks out the PR without `node_modules`, so it cannot re-run
lint, typecheck, tests, or build. Give it `checks: read` and
`Bash(gh pr checks:*)`, and require it to read the PR's check runs. A failing
lint, typecheck, test, build, or `verify:static` check is blocking unless the
PR explains it as pre-existing. The review on PR #19 said it did not
re-execute the gates; it relied on the PR's Verification table instead.

## APK build

`build-apk.yml` refuses to build without `CAPACITOR_SERVER_URL`. The secret is
not configured, so the workflow fails at that step on every push to `master`
(runs 48524841591, 48565445804, and every dependency merge). An always-red
check carries no signal. Gate the build on a preflight that reads the secret
and skips with a notice when it is absent; keep the refusal so no APK is built
without a target URL.

## Evidence

- PR #16: <https://github.com/Repobolt32/go4bite-saas/pull/16>
- PR #19 review: <https://github.com/Repobolt32/go4bite-saas/pull/19>
- PR #24 (merged): <https://github.com/Repobolt32/go4bite-saas/pull/24>
- Retro runs: <https://github.com/Repobolt32/go4bite-saas/actions/runs/48565530050>,
  <https://github.com/Repobolt32/go4bite-saas/actions/runs/48565544487>,
  <https://github.com/Repobolt32/go4bite-saas/actions/runs/48565567333>
- APK failures: <https://github.com/Repobolt32/go4bite-saas/actions/runs/48524841591>,
  <https://github.com/Repobolt32/go4bite-saas/actions/runs/48565445804>
