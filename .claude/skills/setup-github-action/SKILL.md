---
name: setup-github-action
description: Set up the Claude Code GitHub Action to implement issues through the repo's implement skill, with a frontier guard, label-driven chain, and transcript verification. Use when wiring Claude Code into a repo's issue pipeline or auditing an existing setup.
---

# Set up the Claude Code GitHub Action issue pipeline

This is the runbook used in go4bite. It runs one issue per CI run, has the agent invoke the repo's `implement` skill, opens one PR, merges it after CI, and re-labels the next frontier ticket.

It is the CI adaptation of Matt Pocock's **per-issue** `implement` skill. It is **not** `implement-spec`: that skill takes a whole spec and its ticket graph in one local run, with implementer subagents in git worktrees and an integration branch. A single GitHub Actions run is the wrong shape for it; use this pipeline instead.

## What it gives you

- Adding `ready-for-agent` to an issue starts a run. A trusted collaborator can also comment `@claude` on an issue.
- Parent/spec issues and issues with open native blockers are skipped, so only the frontier is worked.
- The agent creates a feature branch, invokes `Skill(implement)` with the issue number, runs the proof gate, opens one PR, waits for CI, runs the risk-gated review when configured, merges, and re-labels the next frontier ticket.
- `ready-for-human` tickets are never grabbed.
- The full agent transcript is uploaded as an artifact, so "did it use the skill?" is checkable instead of assumed.

## Prerequisites

- The Claude GitHub App is installed on the repo. It mints its app token via OIDC, pushes branches, and authors the PRs as `app/claude`.
- Repo secrets: `ANTHROPIC_API_KEY`, plus `ANTHROPIC_BASE_URL` when using a gateway. The go4bite setup also sets `ANTHROPIC_CUSTOM_HEADERS`, the `ANTHROPIC_DEFAULT_*_MODEL` variables, and `API_TIMEOUT_MS`.
- Admin permission to create labels and edit workflow files.
- The skills the agent needs are **committed to the repo**: `.claude/skills/implement/` and `.claude/skills/tdd/` (with their `agents/`, `tests.md`, `mocking.md`, and the vendored license/source). The action checks out the default branch; untracked local skills do not exist in CI.
- Triage labels: `ready-for-agent`, `ready-for-human`, `spec`. The `spec` label marks a parent/reference issue that automation must skip.

## Files

- `.github/workflows/claude-agent.yml` — the pipeline.
- `.github/workflows/approve-agent-runs.yml` — approves `action_required` CI runs when the app token outlives its one-hour life.
- `.claude/skills/implement/SKILL.md` — the per-issue process.
- `.claude/skills/tdd/` — the test-first sub-skill and its references.
- `.github/workflows/ci.yml` — the checks the agent watches before merging.

## Workflow anatomy

**Triggers**

- `issues: [labeled]` — the `ready-for-agent` label.
- `issue_comment: [created]` — `@claude` on an issue. The job gate must require `github.event.issue.pull_request == null`; without it, a `@claude` comment on a PR runs the issue-implementation prompt with the PR number as the "issue".
- `pull_request_review_comment` / `pull_request_review` — optional review follow-ups. They skip the frontier guard.

**Job gate**

Only `OWNER`, `MEMBER`, or `COLLABORATOR` comments count, and the body must contain `@claude`. The `issues` trigger fires for any added label, but the job only proceeds when that label is `ready-for-agent`.

**Frontier guard** (runs for issue tickets and issue comments)

- Skip when the issue has the `spec` label.
- Skip when `sub_issues_summary.total > 0` (it is a parent).
- Skip when `issue_dependencies_summary.blocked_by > 0` (open native blockers).
- The Claude steps use `if: steps.frontier.outputs.skip != 'true'`, so a blocked ticket finishes in seconds without spending model turns.

**Permissions and identity**

```yaml
permissions:
  contents: write
  pull-requests: write
  issues: write
  id-token: write
  actions: read
```

`allowed_bots: "claude"` is required for the self-chain. The action normalizes `claude[bot]` to `claude` and compares exactly; do not use `*`.

**The action inputs**

- `anthropic_api_key`.
- `trigger_phrase: "@claude"`.
- `label_trigger: ready-for-agent` (must match the job gate).
- `allowed_bots: "claude"`.
- `claude_args`: model, effort, `--max-turns`, and `--allowedTools`. Include `Skill`; the prompt invokes the skill through it. If a skill needs subagents, add `Task`/`Agent` to the allowlist.

**The prompt contract**

1. Create and check out a feature branch first (never master).
2. Invoke `Skill(implement)` with the issue number as the ticket reference.
3. The issue's acceptance criteria are the pre-agreed test seams, so do not stop for seam confirmation.
4. Produce evidence for every criterion: an asserting test, or `MANUAL` with the reason.
5. Run `npm run lint && npm run typecheck && npm run verify:static`, the touched tests, and `npm run build` for behavior changes.
6. Open exactly one PR whose body starts with `Closes #<issue>` and includes the verification table.
7. Wait for CI, fix failures, run the configured `code-review` level for the risky ticket list, merge only when green, and confirm the issue closes.
8. Hand off: list open `ready-for-agent` issues, pick the lowest one with no sub-issues, zero open blockers, and no open PR; remove and re-add the label to fire the next run.

**Transcript artifact**

The action keeps the transcript out of the log, so a silent run leaves no evidence. The workflow uploads `steps.claude.outputs.execution_file` with `if: always()` and also reports the number of permission denials to the job summary.

**`approve-parked`**

A separate job watches the ticket's PR for `action_required` runs and approves them. It exits immediately for parent or blocked issues.

## Labels are the scheduler

- `ready-for-agent` — grabbable.
- `ready-for-human` — needs a human or infrastructure the agent does not have (throwaway database, real phone, staging, owner approval). The hand-off only lists `ready-for-agent`, so this label is what prevents a stall.
- `spec` — parent/reference; the guard skips it.

## Verification: do this before trusting it

1. **Guard test.** Comment `@claude guard test` on a ticket that still has an open native blocker. The run must complete in under ~15 seconds, the Claude step must be skipped, and no PR must appear. Delete the test comment. (go4bite: #77, run `49006056997`, 9 seconds.)
2. **Pilot a real ticket.** After it finishes, download the `agent-transcript-<issue>-<run>` artifact and check the tool calls. The proof is a call like `{"skill": "implement", "args": "#<issue>"}`. When the ticket is behavior-driven, check for `{"skill": "tdd", ...}` too.
3. **Check the delivery.** The PR author is `app/claude`, CI is green, the issue is closed, and the next frontier ticket has been re-labeled.
4. **Check the denials.** The transcript's last entry has `permission_denials`. The agent is instructed to retry with an allowed alternative, not stop; confirm it did.
5. **Check cost.** The same entry has `total_cost_usd`, `num_turns`, and `duration_ms`. go4bite's two pilots were ~$2.47 / 72 turns and ~$2.62 / 89 turns.

## Pitfalls

- **A `prompt` means automation mode.** The comment text is never read; `trigger_phrase` is only a gate. Issue comments are triggers, not instructions. Edit the issue body to change scope.
- **`issue_comment` fires on PRs.** Exclude PRs in both the implementation job and any watcher job, or the PR number becomes the issue number.
- **Skills must be committed.** A skill that exists only in a local `.claude/skills` tree is invisible to the action.
- **`--allowedTools` is an allowlist.** Heredocs and command substitution can make an otherwise permitted prefix get denied. The agent should retry with a simpler form (for example `gh pr create --body-file` instead of `--body "$(cat <<EOF ...)"`).
- **`allowed_bots` matches normalized logins.** `claude` matches `claude[bot]`; `app/claude` is not the spelling.
- **`@v1` is a floating tag.** This job has write and self-merge permissions; pin to a commit SHA with the tag in a trailing comment if supply-chain drift matters.
- **Non-Claude gateway models are unsupported by Anthropic's docs.** `--effort` levels depend on the model. If you route through a gateway, verify the model and effort actually apply before relying on them.
- **Database-dependent tickets skip in CI.** A live suite that checks `NEXT_PUBLIC_SUPABASE_URL` + a service key will skip when those are absent. Do not hand production Supabase credentials to an autonomous agent; mark the ticket `ready-for-human` until you have a dedicated throwaway project.
- **A prompt is not enforcement.** The transcript is the evidence. If you need machine-checked compliance, add a post-run step that fails when the transcript has no `Skill(implement)` call.
- **The hand-off is lowest-number-first.** A ticket that cannot be evidenced in CI will stall the chain; label it `ready-for-human` before enabling the chain.

## Adapting to another repo

1. Copy `.github/workflows/claude-agent.yml` and `.github/workflows/approve-agent-runs.yml`.
2. Change the risky-ticket review list, `--allowedTools`, the proof commands, and the model/env to match the repo.
3. Commit the `implement` and `tdd` skills (or your own equivalents) so the checkout contains them.
4. Install the Claude app, add the secrets, and create the three labels.
5. Run the blocked-ticket guard test, then one real ticket; inspect the transcript before enabling the chain.
6. Only then let the hand-off re-label the next ticket.

## Evidence from go4bite

- PR #83: frontier guard extended to `issue_comment` on issues.
- PR #86: PR comments excluded from the issue prompt and the watcher.
- PR #87: `implement` and `tdd` tracked; the prompt invokes `implement`.
- Pilot #79 (run `49009215143`): `implement` + `tdd`, $2.47 / 72 turns; PR #88 merged by `app/claude`.
- Pilot #80 (run `49010142339`): `implement`, $2.62 / 89 turns; PR #89 merged by `app/claude`.
- After #80 the chain stopped; #77 and #81 remained `ready-for-human` by design.
