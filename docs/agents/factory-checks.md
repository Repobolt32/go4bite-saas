# Factory checks

Reference for the autonomous factory in `.github/workflows/`. It records the checks that guard agent work and the deterministic-check patches that still need a token with `workflows: write`.

## Why some patches live here

A retrospective run currently has `contents: write` but not `workflows: write`. The REST API reports the requirement directly:

```text
X-Accepted-Github-Permissions: contents=write; contents=write,workflows=write
```

Creating a branch at `master` and pushing to one both fail with:

```text
refusing to allow a GitHub App to create or update workflow `.github/workflows/claude.yml` without `workflows` permission
```

So the retro can commit steering files, but it cannot commit `.github/workflows/**`. A human, a PAT with the `workflow` scope, or a GitHub App with `workflows: write` must apply the patches below. Do not weaken the checks to work around this; grant the permission.

## Findings and patches, most severe first

### 1. The reviewer cannot see CI or execute the tests

**Evidence.** The S1-01 review said: "I did not re-execute the suite/gates (the checkout has no `node_modules`); this verdict is from reading the diff and code." (https://github.com/Repobolt32/go4bite-saas/pull/19#issuecomment-7582858424). The reviewer's allowed tools are only `Read,Glob,Grep` and `gh pr view/diff/issue view/comment`; it has no `Bash(gh pr checks)` or `gh run view`, and the job lacks `checks`, `statuses`, and `actions` read permission.

**Why it matters.** The PR body's Verification table is the claimed proof, but the cold reviewer can only re-read it. A failing or missing required check is invisible, so the review is a book review of the diff, not a check of the verification.

**Patch: `.github/workflows/agent-review.yml`**

```yaml
permissions:
  contents: read
  pull-requests: write
  issues: read
  checks: read
  statuses: read
  actions: read
  id-token: write
```

```yaml
            --allowedTools "Read,Glob,Grep,Bash(gh pr view:*),Bash(gh pr diff:*),Bash(gh pr checks:*),Bash(gh run list:*),Bash(gh run view:*),Bash(gh issue view:*),Bash(gh pr comment:*)"
```

Add a step to the prompt, after reading the diff:

```text
3. Read the PR checks with `gh pr checks <number>`. For each failing required check, read the failing job with `gh run view <run-id> --log-failed`. A failing required check is blocking evidence; cite the check name and run URL. The CI run is the verification source; do not re-run the suite locally.
```

### 2. Retro PRs are sometimes blocked for having no linked issue

**Evidence.** The first retro PR received `VERDICT: REQUEST CHANGES` solely because it had no `Closes #N` (https://github.com/Repobolt32/go4bite-saas/pull/16#issuecomment-7577378860). A later re-review of the same PR approved it and said a linked issue is not expected for a factory/steering PR (https://github.com/Repobolt32/go4bite-saas/pull/16#issuecomment-7589244208). The same prompt produced both verdicts, so the outcome is variance, not policy.

**Why it matters.** A retro PR can be permanently blocked by the review brake it is trying to improve, and the human cannot tell a real block from a prompt mismatch.

**Patch: `.github/workflows/agent-review.yml` prompt**

Add this as step 1, before the linked-issue lookup:

```text
1. Classify the PR. It is a factory-retro proposal when it carries the `factory-retro` label or its title starts with `retro:`. For that branch, do not require a linked issue (`Closes #N`) or a Verification table. Check only that every change is confined to `CLAUDE.md`, `AGENTS.md`, `.claude/**`, `docs/agents/**`, `.github/workflows/**`, lint config, `tsconfig`, or `package.json` scripts, and that each change cites a PR or run URL as evidence and explains the failure it prevents. Treat application code, `src/**`, `supabase/migrations/**`, secrets, or runtime changes as blocking.
```

Then change step 4's fallback to: "If the diff cannot be read, say so and use `VERDICT: REQUEST CHANGES`. A factory-retro PR without a linked issue is expected; do not block on that."

The retro prompt already adds `--label agent:review`; add `--label factory-retro` so the branch is explicit.

### 3. The nightly master guardrail is red or cancelled, not green

**Evidence.** Scheduled CI runs failed from 2026-11-24 through 2026-12-04 (for example https://github.com/Repobolt32/go4bite-saas/actions/runs/47262132124) and were cancelled at the 30-minute job ceiling from 2026-12-05 through 2026-12-09 (for example https://github.com/Repobolt32/go4bite-saas/actions/runs/48341882215: `npm run test` started at 15:53:41 and the job was cancelled at 16:23:04). The same suite passes on pull requests in about two minutes. Master push runs are also cancelled by the shared concurrency group (for example https://github.com/Repobolt32/go4bite-saas/actions/runs/48565540050).

**Why it matters.** The only check that runs against master on a schedule has not produced a green result for sixteen days. A cancelled run reads as "not finished", not as "broken", so the guardrail is silently absent.

**Patch: `.github/workflows/ci.yml`**

```yaml
concurrency:
  group: ci-${{ github.event_name }}-${{ github.ref }}
  cancel-in-progress: true
```

```yaml
  quality:
    name: Lint, unit tests, build
    runs-on: ubuntu-latest
    timeout-minutes: 60
```

The separate group isolates the nightly from pushes; the longer ceiling lets the full suite finish on a slower scheduled runner. If the suite still hangs, split `test` and `test:db` into their own job instead of hiding the timeout.

### 4. The retro cannot edit files and can open duplicate retro PRs

**Evidence.** The prior retro reported that `Edit` and `Write` were permission-denied and it had to use the Contents API (https://github.com/Repobolt32/go4bite-saas/pull/16, follow-up A). That PR is still open at ten merged PRs, so a second retro would create a duplicate; the canonical branch `retro/2026-12-10` is already its head. This run hit the same branch collision and the same `workflows: write` block.

**Why it matters.** Every retro is a manual workaround, and a re-run can pile up competing PRs that a human must reconcile.

**Patch: `.github/workflows/factory-retro.yml`**

```yaml
            --allowedTools "Read,Glob,Grep,Edit,Write,Bash(git checkout:*),Bash(git switch:*),Bash(git branch:*),Bash(git add:*),Bash(git commit:*),Bash(git push origin *),Bash(git log:*),Bash(git show:*),Bash(git diff:*),Bash(gh pr create:*),Bash(gh pr edit:*),Bash(gh pr list:*),Bash(gh pr view:*),Bash(gh pr diff:*),Bash(gh pr checks:*),Bash(gh pr comment:*),Bash(gh issue view:*),Bash(gh run list:*),Bash(gh run view:*),Bash(gh api *)"
```

Add a dedupe step after the due check: list open PRs labelled `factory-retro`; if one exists, comment on it that a retro is due, set `due=false`, and skip. In the prompt, say: "If a retro branch already exists, append a short suffix and explain it in the PR body; never push to another run's branch. If an open `factory-retro` PR exists, add the new evidence as a comment to it and do not open a second PR."

Also add the fallback for a short history: "If fewer than ten merged PRs exist, use all merged PRs and recent direct-to-master commits." The prior retro spent calls discovering a one-PR history (https://github.com/Repobolt32/go4bite-saas/pull/16, follow-up D).

And report the sample composition: among the last ten merged PRs, three are dependabot bumps (#12, #13, #14) and four are factory fixes (#15, #17, #18, #20, #21, #23); only #19 is an agent-authored feature PR. Say so when it happens and use the agent-authored feature PRs as the behavioral sample.

### 5. The implementer is not allowed to run the repo's install command

**Evidence.** `.agents/environment.json` (added in #20) defines the install as `npm ci --ignore-scripts` plus `npm rebuild @embedded-postgres/linux-x64` on x86_64. The implementer's `--allowedTools` only permits the exact string `Bash(npm ci)` and has no `npm rebuild`; the failed S1 runs reported 24 and 19 permission denials (https://github.com/Repobolt32/go4bite-saas/actions/runs/48524885685, https://github.com/Repobolt32/go4bite-saas/actions/runs/48524940050).

**Why it matters.** The canonical setup command cannot run, so a fresh worktree either fails the DB tests or burns turns on denials.

**Patch: `.github/workflows/claude.yml`**

```yaml
            --allowedTools "Read,Glob,Grep,Edit,Write,Bash(git branch:*),Bash(git checkout:*),Bash(git switch:*),Bash(git add:*),Bash(git commit:*),Bash(git push origin *),Bash(git status),Bash(git diff:*),Bash(git log:*),Bash(npm ci:*),Bash(npm rebuild:*),Bash(npm run *),Bash(npx vitest*),Bash(gh issue *),Bash(gh pr *),Bash(gh api *)"
```

In the prompt, replace "If node_modules is missing, run npm ci first" with "If node_modules is missing, run the install command in `.agents/environment.json`."

## Verification for these patches

- `agent-review.yml`: parse the YAML; confirm the reviewer can run `gh pr checks` and that a `retro:` PR without `Closes #N` is approved when its changes are in scope.
- `ci.yml`: confirm `schedule` and `push` runs use different concurrency groups; confirm the quality job ceiling is 60 minutes.
- `factory-retro.yml`: confirm the workflow still stops after opening one PR and skips when a `factory-retro` PR is open.
- `claude.yml`: confirm `npm ci --ignore-scripts` and `npm rebuild @embedded-postgres/linux-x64` match the allowed tools.

None of these changes touch application code, migrations, secrets, or runtime behavior.
