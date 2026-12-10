# Documented solutions for four factory failures

Research date: 2026-12-10. Scope: primary sources only — official Claude Code docs, the `anthropics/claude-code-action` repo (action.yml + docs + source), the PostgreSQL manual, GitHub Actions docs, Matt Pocock's `software-factory` skill, and the local `github-agent-pipeline` skill. Current factory configs read from `E:\desktop\goodrest-claude\.worktrees\factory\.github\workflows\`.

Anything I could not confirm against a primary source is marked **[unverified]**. Where no documented answer exists at all, the section says so explicitly — that is a finding.

Context from the live configs (not a plan, just mapping):

- `claude.yml`: `--max-turns 400`, `--effort max`, gateway `ANTHROPIC_BASE_URL`, `--allowedTools` list covering Read/Glob/Grep/Edit/Write/git/npm/vitest/gh.
- `agent-review.yml`: `--max-turns 120`, `allowed_bots: "claude"`, gateway `ANTHROPIC_BASE_URL`, read-only `--allowedTools`, prompt requires the PR to link `Closes #N`.
- `factory-retro.yml`: `--max-turns 120`, opens a PR with `--label agent:review`, prompt never asks it to close an issue.

---

## 1. S1-02 and S1-05: max-turns, permission denials, and the missing transcript

### What happened

- S1-02: result `subtype: error_max_turns`, `num_turns: 201`, `total_cost_usd: 27.73`, `permission_denials_count: 24`; the run left no branch, no PR, and no comment.
- S1-05: result reported success at `num_turns: 279` with 19 denials, but the workflow failed because the configured cap was 200.

### 1a. `--max-turns` semantics (official)

The CLI reference defines the flag as a print-mode cap, and the Agent SDK docs define the same option:

> `--max-turns` | Limit the number of agentic turns (print mode only). No limit by default.
> — <https://code.claude.com/docs/en/cli-reference> (CLI flags table)

> `maxTurns` | `number` | `undefined` | Maximum agentic turns (API round-trips) before stopping
> — <https://code.claude.com/docs/en/agent-sdk/typescript#options> (subagent/options table)

A "turn" is defined precisely, which matters because it is not the same as a tool call:

> A turn is one pass through the loop: Claude produces output, and if it includes tool calls, the SDK executes them and the results feed back to Claude automatically.
> — <https://code.claude.com/docs/en/agent-sdk/agent-loop#turns-and-messages>

The limit is off by default and, when hit, produces a result subtype with **no final response**, which explains S1-02 leaving nothing behind:

> You can cap the loop with `max_turns` / `maxTurns`. Count each turn with tool calls, plus one for the final text-only response. Without that extra turn, the run ends with a `ResultMessage` of subtype `error_max_turns` and no final response.
> — <https://code.claude.com/docs/en/agent-sdk/agent-loop#turns-and-messages>

> `error_max_turns` | Hit the `maxTurns` limit before finishing | No [`result` field]
> — <https://code.claude.com/docs/en/agent-sdk/agent-loop#handle-the-result> (result-subtype table)

The SDK type union lists `error_max_turns` among the four error subtypes, and states that even error results carry cost/turn/session data:
> "All result subtypes carry `total_cost_usd`, `usage`, `num_turns`, and `session_id` so you can track cost and resume even after errors."
> — <https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage>, <https://code.claude.com/docs/en/agent-sdk/agent-loop#handle-the-result>

**Why S1-05 was marked failure despite `subtype: success`:** this is the action's own post-check, not the SDK's. `base-action/src/run-claude-sdk.ts` throws when a "successful" result reports more turns than the configured cap:

```ts
if (
  resultMessage.subtype === "success" &&
  !resultMessage.is_error &&
  sdkOptions.maxTurns !== undefined &&
  resultMessage.num_turns > sdkOptions.maxTurns
) {
  const message = `Claude reported a successful result after ${resultMessage.num_turns} turns, exceeding the configured maximum of ${sdkOptions.maxTurns}`;
  core.error(message);
  throw new Error(message);
}
```
> — <https://github.com/anthropics/claude-code-action/blob/main/base-action/src/run-claude-sdk.ts> (lines ~290–299)

The same file parses `--max-turns` from `claude_args` into `sdkOptions.maxTurns` and passes it to `query({ prompt, options: sdkOptions })`:
> — <https://github.com/anthropics/claude-code-action/blob/main/base-action/src/parse-sdk-options.ts> (`const maxTurnsFromClaudeArgs = extraArgs["max-turns"]`), and `run-claude-sdk.ts` (`query({ prompt, options: sdkOptions })`)

**Documented alternative to a turn cap:** the SDK docs document a spend cap, which bounds cost without truncating by turn count:
> `--max-budget-usd` | Stop the run once estimated spend on API calls reaches this amount (print mode only). … Spend from subagents counts toward the cap.
> — <https://code.claude.com/docs/en/cli-reference> (CLI flags table)
>
> `error_max_budget_usd` | Hit the `maxBudgetUsd` limit before finishing | No
> — <https://code.claude.com/docs/en/agent-sdk/agent-loop#handle-the-result>

**[unverified]** No primary source states that 400 (the current cap) is "safe" for this repo; that is a capacity decision, not a documented constant.

### 1b. What `permission_denials_count` is

The action computes the field as the length of the SDK result's `permission_denials` array — it is a count of denied tool calls, not a reason or a verdict:

```ts
permission_denials_count: resultMsg.permission_denials?.length ?? 0,
```
> — <https://github.com/anthropics/claude-code-action/blob/main/base-action/src/run-claude-sdk.ts> (line ~166)

Each denial carries the tool name and input:
```ts
type SDKPermissionDenial = {
  tool_name: string;
  tool_use_id: string;
  tool_input: Record<string, unknown>;
  auto_mode_unchecked?: "no_check_in_session" | "no_verdict";
};
```
> — <https://code.claude.com/docs/en/agent-sdk/typescript#sdkpermissiondenial>

The docs call the result-message list the authoritative record:
> … occasionally Claude Code records a denial without emitting this event, so `permission_denials` on the result message is the authoritative record.
> — <https://code.claude.com/docs/en/agent-sdk/typescript#sdkpermissiondeniedmessage>

The action's sanitized output prints only the count; the full list (tool names + inputs) requires `show_full_output: true` or reading the execution file:
> `show_full_output` | Show full JSON output from Claude Code. WARNING: This outputs ALL Claude messages including tool execution results which may contain secrets …
> — <https://github.com/anthropics/claude-code-action/blob/main/action.yml>
>
> "Rerun in debug mode or enable `show_full_output: true` in your workflow file for full output."
> — `run-claude-sdk.ts` (~line 206)

### 1c. Why denials happen in this automation, and how `--allowedTools` reduces them

The action runs the Agent SDK with no permission mode unless `claude_args` sets one. In that state, every call that no allow rule covers is denied:

> In Claude Code v2.1.302 or later, `claude -p` and Agent SDK runs with no permission mode set start in Manual mode. This mode appears as `default` in SDK options and settings. Calls needing approval are denied unless you approve them with an allow rule, hook, `canUseTool` callback, or `--permission-prompt-tool`.
> — <https://code.claude.com/docs/en/permission-modes#tool-calls-denied-in-claude--p-and-agent-sdk-runs>

The documented remedies are allow rules or auto mode:
> * **Add allow rules**: Claude runs the calls you list. Pass `--allowedTools "Bash(npm test)"` to `claude -p`, or set your SDK's allowed-tools option.
> * **Start in auto mode**: a classifier model reviews calls, so you list nothing beforehand. Pass `--permission-mode auto` to `claude -p` …
> — <https://code.claude.com/docs/en/permission-modes#tool-calls-denied-in-claude--p-and-agent-sdk-runs>

`--allowedTools` and `permissions.allow` are documented as the same kind of allow rule:
> `permissions.allow` | Approve listed tool uses without a prompt
> — <https://code.claude.com/docs/en/settings-reference#permissions-allow>
>
> **Per-session overrides**: `--allowedTools` adds allow rules for one session …
> — <https://code.claude.com/docs/en/settings-reference#permissions-allow>

**The gateway is the reason auto mode does not apply here.** The action docs state that setting `ANTHROPIC_BASE_URL` keeps the earlier (Manual) defaults:
> **`ANTHROPIC_BASE_URL` is set:** sessions keep the earlier defaults, because the safety check depends on what a gateway passes through. Add `--permission-mode auto` once your gateway supports it.
> — <https://github.com/anthropics/claude-code-action/blob/main/docs/usage.md#when-auto-mode-doesnt-apply>

The action's FAQ confirms the consequence for prompt-driven workflows:
> With `--permission-mode acceptEdits` or `default`, most Bash commands are denied unless allowed. To allow individual bash commands using `claude_args`:
> ```yaml
> claude_args: |
>   --allowedTools "Bash(npm:*),Bash(git:*)"  # Allows npm and git commands without asking
> ```
> — <https://github.com/anthropics/claude-code-action/blob/main/docs/faq.md#why-doesnt-claude-execute-my-bash-commands>

**On "denials derail runs":** the official docs document only that a denial returns an error and the run continues; they do not document "derailing." The claim that denials derail a run is the local skill's heuristic, not an official statement:
> Check `permission_denials_count` in the result JSON (denied tool calls can derail it), and re-fire with an explicit instruction to post one comment before exiting.
> — `E:\desktop\go4bite\go4bite-code\.agents\skills\github-agent-pipeline\references\run-debugging.md` (§4)
>
> **[unverified]** as an official Claude Code/action behavior. It is a plausible operator heuristic, not a documented mechanism.

What *is* documented is the failure shape that matches S1-02: `error_max_turns` produces **no final response**, so an agent that has not yet run its `gh pr create` / comment step leaves no artifact.

### 1d. Where the transcript lives, and the "transcript as a run artifact" pattern

Official location:
> By default, Claude Code stores transcripts as JSONL at `~/.claude/projects/<project>/<session-id>.jsonl`, where `<project>` is your working directory path with non-alphanumeric characters replaced by `-`.
> — <https://code.claude.com/docs/en/sessions#where-transcripts-are-stored>

> `projects/<project>/<session>.jsonl` | Conversation transcript: messages, tool calls, and tool results, plus the system prompt, tool definitions, and parameters of the requests Claude Code sent the model
> — <https://code.claude.com/docs/en/claude-directory#application-data>

Transcripts are written by default; they are only suppressed if you opt out:
> Set the `CLAUDE_CODE_SKIP_PROMPT_HISTORY` environment variable to skip writing transcripts and prompt history in any mode. In non-interactive mode, you can instead pass `--no-session-persistence` alongside `-p` …
> — <https://code.claude.com/docs/en/claude-directory#application-data>

The action does not pass `--no-session-persistence`, does not set `persistSession`, and does not set `CLAUDE_CONFIG_DIR` (code search for all three across `anthropics/claude-code-action` returned no hits). So the default location should apply on the runner. **[unverified]** that the file is always present at `/home/runner/.claude/projects/...` for action runs — the docs describe the CLI default, not the action's runtime guarantee.

The observability type is documented by Matt Pocock under "Type 1: None":
> **What it is**: the human reads each run where the runner or orchestrator already shows it: the CI run page, the sandbox dashboard, the agent's transcript saved as a run artifact. No hook to build, as self-hosted as the runner, and bundled with its cost.
> — <https://github.com/mattpocock/skills/blob/main/skills/in-progress/software-factory/OBSERVABILITY-PLATFORMS.md> (Type 1)

GitHub documents the mechanics for saving it on failure:
> `failure` Returns true when any previous step of a job fails. … `- name: The job has failed` / `if: ${{ failure() }}`
> — <https://docs.github.com/en/actions/reference/evaluate-expressions-in-workflows-and-actions>
>
> `actions/upload-artifact` accepts `name:`, `path:`, and `retention-days:`.
> — <https://github.com/actions/upload-artifact#usage>

**Gap:** no source documents a ready-made recipe that uploads the `claude-code-action` transcript on failure. The pieces (transcript path, `if: failure()`, `upload-artifact`) are each documented, but the combination is not. **[unverified]** as a single documented pattern.

**What the action itself exposes instead of an artifact option:** it has no transcript/artifact input (see §4). It does expose:
- `execution_file` — "Path to the Claude Code execution output file" (`action.yml`). The file is `claude-execution-output.json` in `RUNNER_TEMP`, containing the streamed message array:
  > `const EXECUTION_FILENAME = "claude-execution-output.json";` … `await writeFile(executionFile, JSON.stringify(messages, null, 2));`
  > — <https://github.com/anthropics/claude-code-action/blob/main/base-action/src/execution-file.ts>
- `session_id` — "The Claude Code session ID that can be used with `--resume` to continue this conversation" (`action.yml`).
- `show_full_output` and `display_report` for log/step-summary output, plus OTel env passthrough (`CLAUDE_CODE_ENABLE_TELEMETRY`, `OTEL_*`) documented in `action.yml` and <https://code.claude.com/docs/en/monitoring-usage>.

So the documented artifact path for this action is: upload `${{ steps.<id>.outputs.execution_file }}` (path in `RUNNER_TEMP`) with `actions/upload-artifact` under `if: failure()`, and/or upload `~/.claude/projects/**/*.jsonl`. The first is action-documented; the second relies on the CLI default and is **[unverified]** for the action runtime.

---

## 2. S1-05: changing a column's semantics safely (Postgres)

### What happened

The migration added `cancellation_fee_type text NOT NULL DEFAULT 'percentage'` beside a legacy `cancellation_fee numeric` column that stores flat rupee amounts (e.g. 50). Existing rows are therefore stamped `percentage`, so stored flat amounts can be read as percentages. The cold reviewer flagged it `[blocking]`.

### 2a. What `SET DEFAULT` does and does not do — verbatim

> These forms set or remove the default value for a column (where removal is equivalent to setting the default value to NULL). The new default value will only apply in subsequent INSERT or UPDATE commands; it does not cause rows already in the table to change.
> — <https://www.postgresql.org/docs/current/sql-altertable.html> (Description, `ALTER [ COLUMN ] column_name SET DEFAULT expression`)

So `SET DEFAULT 'percentage'` would **not** have retroactively changed existing `cancellation_fee_type` values — but that is not what the migration did. It used `ADD COLUMN ... NOT NULL DEFAULT`, and that form *does* make existing rows read the default:

> When a column is added with ADD COLUMN and a non-volatile DEFAULT is specified, the default value is evaluated at the time of the statement and the result stored in the table's metadata, where it will be returned when any existing rows are accessed.
> — <https://www.postgresql.org/docs/current/sql-altertable.html> (Notes)

> That will cause all existing rows in the table to be filled with null values for the new column.
> — <https://www.postgresql.org/docs/current/sql-altertable.html> (Examples, `ADD COLUMN address varchar(30)`)

This is the crux: `ADD COLUMN ... DEFAULT 'percentage'` retroactively labels every existing row `percentage`, which is exactly the reinterpretation hazard. The correct Postgres pattern for "existing rows get one value, future rows get another" is documented as two subcommands:

> To add a column and fill it with a value different from the default to be used later:
> ```sql
> ALTER TABLE transactions
>   ADD COLUMN status varchar(30) DEFAULT 'old',
>   ALTER COLUMN status SET DEFAULT 'current';
> ```
> Existing rows will be filled with `old`, but then the default for subsequent commands will be `current`. The effects are the same as if the two sub-commands had been issued in separate ALTER TABLE commands.
> — <https://www.postgresql.org/docs/current/sql-altertable.html> (Examples)

Applied to this case: `ADD COLUMN cancellation_fee_type text DEFAULT 'flat', ALTER COLUMN cancellation_fee_type SET DEFAULT 'percentage'` stamps existing rows `flat` and future rows `percentage` — without a separate `UPDATE`. The migration as written omitted the first value, so existing rows inherited `percentage`.

### 2b. If the numeric column itself must change meaning

If `cancellation_fee` must become a percentage rather than flat rupees, the documented type-change primitive rewrites the table and needs an explicit `USING` expression:

> Changing the type of an existing column will normally cause the entire table and its indexes to be rewritten.
> — <https://www.postgresql.org/docs/current/sql-altertable.html> (Notes)

> The `USING` option of `SET DATA TYPE` can actually specify any expression involving the old values of the row; that is, it can refer to other columns as well as the one being converted. … Because of this flexibility, the `USING` expression is not applied to the column's default value (if any); … In such cases, drop the default with `DROP DEFAULT`, perform the `ALTER TYPE`, and then use `SET DEFAULT` to add a suitable new default.
> — <https://www.postgresql.org/docs/current/sql-altertable.html> (Notes)

Adding `NOT NULL` requires a table scan; `NOT VALID` + `VALIDATE CONSTRAINT` is the documented lower-lock alternative:
> Adding a CHECK or NOT NULL constraint requires scanning the table to verify that existing rows meet the constraint, but does not require a table rewrite.
> — <https://www.postgresql.org/docs/current/sql-altertable.html> (Notes)
>
> The main purpose of the `NOT VALID` constraint option is to reduce the impact of adding a constraint on concurrent updates. With `NOT VALID`, the `ADD CONSTRAINT` command does not scan the table and can be committed immediately. After that, a `VALIDATE CONSTRAINT` command can be issued to verify that existing rows satisfy the constraint.
> — <https://www.postgresql.org/docs/current/sql-altertable.html> (Notes)

### 2c. The "add nullable → backfill → constrain → swap" pattern

The PostgreSQL manual documents every primitive this pattern uses (`ADD COLUMN`, `UPDATE`, `SET NOT NULL`, `VALIDATE CONSTRAINT`, `SET DATA TYPE ... USING`, `DROP COLUMN`), but it does **not** name or describe a single "backfill-then-convert" procedure. **[unverified]** if presented as "the Postgres-documented pattern" as a whole. What is documented verbatim is the narrower, directly applicable form in 2a: `ADD COLUMN ... DEFAULT <existing-value>, ALTER COLUMN ... SET DEFAULT <future-value>`.

Also note: the conversion expression from flat rupees to a percentage cannot come from the docs — it needs an order total that the `restaurant_settings` row does not contain. That is a product/domain decision, not a SQL-documented one. **[unverified]** as anything a doc can settle.

---

## 3. Per-kind review contracts (retro PRs have no `Closes #N`)

### What happened

The cold reviewer's prompt requires every PR to reference a closing issue (`Closes #N`). The retro workflow opens PRs that change factory config (`CLAUDE.md`, `AGENTS.md`, `.claude/skills/**`, `.github/workflows/**`) and never closes an issue, so the reviewer fails them by construction.

### What the sources actually document

Matt Pocock's software-factory skill defines the reviewer as one of three "brakes," with no per-kind scoping:

> There are three brakes:
> - **Automated checks**: deterministic gates (types, lint, tests) that every run must pass.
> - **Automated review**: a separate run that reads the diff cold against the codebase's standards and the ticket, when there is one.
> - **Human review**: a human reads the PR before it merges …
> — <https://github.com/mattpocock/skills/blob/main/skills/in-progress/software-factory/SKILL.md#start-slow>

The example task says the reviewer checks "the ticket it came from," again one contract for all PRs:

> **Automated review task**
> - Trigger: a PR opens with no automated review yet, or a human labels it.
> - Does: reviews the diff against the codebase's standards and the ticket it came from.
> — <https://github.com/mattpocock/skills/blob/main/skills/in-progress/software-factory/EXAMPLE-TASKS.md#prs-wait-for-review>

The closest documented graceful-degradation rule is in the `code-review` skill: when no spec/ticket exists, it skips the Spec axis rather than inventing requirements.

> With no spec at all, the skill skips the Spec sub-agent and the report says "no spec available" rather than inventing requirements.
> — <https://github.com/mattpocock/skills/blob/main/docs/engineering/code-review.md#prerequisites>

That is a general "missing spec" fallback, **not** a per-PR-kind contract.

The local `github-agent-pipeline` skill has no review-contract material at all. It covers triggers, publishing, guards, and run forensics; its only `Closes #N` references are output-verification commands (`gh pr list --search "Closes #<n>"`) and the implementer template's instruction to open a PR whose body starts with `Closes #<issue number>`. It never discusses scoping review checks by PR kind.
> — `E:\desktop\go4bite\go4bite-code\.agents\skills\github-agent-pipeline\SKILL.md`, `references\run-debugging.md`, `references\claude-workflow-template.yml`

`claude-code-action`'s "Custom PR Review Checklist" applies one checklist to every PR; it does not branch on PR kind:
> Review this PR against our team checklist: … For each item, check if it's satisfied and comment on any that need attention.
> — <https://github.com/anthropics/claude-code-action/blob/main/docs/solutions.md#custom-pr-review-checklist>

The only documented *scoping* primitive in that repo is per-author, not per-kind: a job-level `if:` on `github.event.pull_request.user.login` with a separate prompt/job.
> ## Author-Specific Code Reviews
> Automatically review PRs from specific authors or external contributors …
> ```yaml
> jobs:
>   review-by-author:
>     if: |
>       github.event.pull_request.user.login == 'developer1' ||
>       github.event.pull_request.user.login == 'external-contributor'
> ```
> — <https://github.com/anthropics/claude-code-action/blob/main/docs/custom-automations.md#author-specific-code-reviews>

The docs also state that any GitHub context variable is interpolable, including `github.event.pull_request.body`, so a label/kind condition could be written in the workflow or prompt — but no source shows that as a review-contract pattern. **[unverified]** as a documented per-kind contract.

### Verdict

**No documented pattern exists for scoping a review contract by PR kind** — not in Matt Pocock's `software-factory` / `code-review` / `retro` material, not in `claude-code-action`'s docs, and not in the local `github-agent-pipeline` skill. The sources document (a) a single automated-review contract, (b) a "no spec available" skip for missing tickets, and (c) workflow-level gating by event/author. Any per-kind scheme (e.g. a `factory:retro` label that selects a different checklist) is an invention, not a documented pattern. Mark it **[unverified]**.

---

## 4. `claude-code-action` inputs relevant to the fixes

Source of truth: `action.yml` at <https://github.com/anthropics/claude-code-action/blob/main/action.yml>, plus `docs/configuration.md`, `docs/security.md`, `docs/usage.md`.

### 4a. `restrict_untrusted_prs` (default `"true"`)

> On pull requests whose author does not have write access, deny commands that commonly run code from the checkout (package managers, test runners, interpreters, shells), even if `claude_args` allows them. Set to 'false' to turn this off.
> — `action.yml`, `restrict_untrusted_prs`

The security doc spells out what "untrusted" means and that **bots are untrusted even when allow-listed**:

> By default, when the pull request's author does not have write access, the action denies commands that commonly run repository code (package managers, test runners, interpreters and shells), even if `claude_args` allows them. Claude can still read and edit files, commit and push. **Bots count as authors without write access, even if they are listed in `allowed_bots`**, and if the check fails the author is treated the same way. Issues and pull requests from authors with write access are not affected.
> — <https://github.com/anthropics/claude-code-action/blob/main/docs/security.md#running-code-from-pull-requests>

Consequences for a PR authored by `claude[bot]`:
- `npm`, `bun`, test runners, interpreters, and shells are denied even if `claude_args` allows them. The cold reviewer's `gh`/Read/Glob/Grep tools are not in that category, so they still run; `npm test` would not.
- It is a command list, not a sandbox, and `settings`/settings-file rules are not checked:
  > This is a list of common commands, not a sandbox. A rule such as `Bash(./scripts/test.sh)` stays allowed … Rules in the `settings` input or settings files are not checked.
  > — same section.

This is the primary documented reason a bot-authored PR cannot run package-manager/test commands in the reviewer job unless `restrict_untrusted_prs: "false"` (which the docs frame as a security trade-off, and which the "Getting test results" guidance advises against: run untrusted tests in a separate `pull_request` workflow with no secrets instead — same section).

### 4b. `allowed_bots`

> Comma-separated list of allowed bot usernames, or '*' to allow all bots. Empty string (default) allows no bots. WARNING: On public repos with '*', external Apps may be able to invoke this action with prompts they control.
> — `action.yml`, `allowed_bots`

> By default, GitHub Apps and bots cannot trigger this action for security reasons. Use the `allowed_bots` parameter to enable specific bots or all bots.
> **⚠️ Allowed bots are not checked for repository permissions.** A bot that matches an entry does **not** need to be installed on your repository or have write access. …
> On `pull_request` events, a bot's activity does not vouch for the pull request. Before a run starts, its author must also have write access or be an allowed bot.
> — <https://github.com/anthropics/claude-code-action/blob/main/docs/security.md#access-control>

So `allowed_bots: "claude"` is what lets a `claude[bot]` PR trigger the reviewer at all; it does **not** make that PR "trusted" for §4a.

### 4c. `settings`

> Claude Code settings as JSON string or path to settings JSON file
> — `action.yml`, `settings`

Documented contents and precedence:
> The settings support all Claude Code settings options including: `model`, `env`, `permissions`, `hooks`, and more. … The `claude_args` input provides direct access to Claude Code CLI arguments and takes precedence over settings.
> — <https://github.com/anthropics/claude-code-action/blob/main/docs/configuration.md#claude-code-settings>

Example from the docs:
```yaml
settings: |
  {
    "model": "claude-opus-4-1-20250805",
    "env": { "DEBUG": "true", "API_URL": "https://api.example.com" },
    "permissions": { "allow": ["Bash", "Read"], "deny": ["WebFetch"] },
    "hooks": { ... }
  }
```
> — same section.

Caveats that matter for this factory:
- If `settings` sets `env.ANTHROPIC_BASE_URL` (or a settings file does), auto mode does not apply; pass the mode in `claude_args`:
  > **The `settings` input sets `env.ANTHROPIC_BASE_URL`, sets a `permissions.defaultMode` other than `auto`, or is a file path:** sessions keep the earlier defaults …
  > — <https://github.com/anthropics/claude-code-action/blob/main/docs/usage.md#when-auto-mode-doesnt-apply>
- The action only inspects JSON passed in `settings`; it does not parse `.claude/settings.json` for the auto-mode decision:
  > The action checks only JSON in the `settings` input, not settings files such as `.claude/settings.json` in your repository.
  > — same section.
- `settings` permission rules bypass the `restrict_untrusted_prs` command list (security caveat, quoted in §4a).

### 4d. `claude_args`

> Additional arguments to pass directly to Claude CLI
> — `action.yml`, `claude_args`

It carries `--max-turns`, `--model`, `--allowedTools`, `--disallowedTools`, `--mcp-config`, `--permission-mode`, `--max-budget-usd`, etc. The action parses `--max-turns`, `--model`, `--allowedTools`, and `--add-dir` out of it into SDK options; the rest pass through.
> — `base-action/src/parse-sdk-options.ts`; <https://github.com/anthropics/claude-code-action/blob/main/docs/usage.md#inputs>

### 4e. `base_branch`

> The branch to use as the base/source when creating new branches (defaults to repository default branch). On pull requests from authors without write access that don't target the default branch, Claude's config also comes from it, so don't set it to a value from the pull request.
> — `action.yml`, `base_branch`

The security doc adds why this matters for untrusted PRs:
> On a pull request whose author does not have write access, everything this section takes from the base branch comes from your default branch instead, even if the pull request targets another branch such as a release branch. To use a different branch for pull requests that don't target the default branch, set the `base_branch` input to a fixed branch name, never to a value from the pull request.
> — <https://github.com/anthropics/claude-code-action/blob/main/docs/security.md#which-files-come-from-the-base-branch-on-pull-requests>

### 4f. Transcript / artifact / logging outputs

The action has **no** transcript- or artifact-upload input. Its documented outputs are:
- `conclusion` — "Execution status of Claude Code ('success' or 'failure')"
- `execution_file` — "Path to the Claude Code execution output file"
- `branch_name` — "The branch created by Claude Code for this execution"
- `github_token`
- `structured_output` — JSON when `--json-schema` is used
- `session_id` — "The Claude Code session ID that can be used with `--resume` …"
> — `action.yml`, `outputs`

Logging-related inputs/env:
- `show_full_output` (default `false`) — prints all Claude messages, warned as potentially containing secrets.
- `display_report` (default `false`) — writes the Claude Code Report to the GitHub Step Summary.
- OTel env passthrough: `CLAUDE_CODE_ENABLE_TELEMETRY`, `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER`, `OTEL_EXPORTER_OTLP_*`, documented in `action.yml` and <https://code.claude.com/docs/en/monitoring-usage>.
> — `action.yml`; `docs/monitoring-usage` link in the README.

Code search across `anthropics/claude-code-action` for `upload-artifact`, `transcript`, `--no-session-persistence`, `persistSession`, and `CLAUDE_CONFIG_DIR` returned **no hits**. So any artifact upload is a workflow-level addition, not an action feature. **[unverified]** as an action capability; confirmed absent from the action's inputs/outputs and source.

---

## Sources

Official Claude Code / Anthropic:
- <https://code.claude.com/docs/en/cli-reference>
- <https://code.claude.com/docs/en/headless>
- <https://code.claude.com/docs/en/monitoring-usage>
- <https://code.claude.com/docs/en/claude-directory>
- <https://code.claude.com/docs/en/sessions>
- <https://code.claude.com/docs/en/agent-sdk/typescript>
- <https://code.claude.com/docs/en/agent-sdk/agent-loop>
- <https://code.claude.com/docs/en/permission-modes>
- <https://code.claude.com/docs/en/settings-reference>
- <https://code.claude.com/docs/en/errors>

`anthropics/claude-code-action`:
- <https://github.com/anthropics/claude-code-action/blob/main/action.yml>
- <https://github.com/anthropics/claude-code-action/blob/main/README.md>
- <https://github.com/anthropics/claude-code-action/blob/main/docs/configuration.md>
- <https://github.com/anthropics/claude-code-action/blob/main/docs/security.md>
- <https://github.com/anthropics/claude-code-action/blob/main/docs/usage.md>
- <https://github.com/anthropics/claude-code-action/blob/main/docs/faq.md>
- <https://github.com/anthropics/claude-code-action/blob/main/docs/capabilities-and-limitations.md>
- <https://github.com/anthropics/claude-code-action/blob/main/docs/solutions.md>
- <https://github.com/anthropics/claude-code-action/blob/main/docs/custom-automations.md>
- <https://github.com/anthropics/claude-code-action/blob/main/base-action/src/run-claude-sdk.ts>
- <https://github.com/anthropics/claude-code-action/blob/main/base-action/src/execution-file.ts>
- <https://github.com/anthropics/claude-code-action/blob/main/base-action/src/parse-sdk-options.ts>

PostgreSQL:
- <https://www.postgresql.org/docs/current/sql-altertable.html>

Matt Pocock `software-factory` / engineering skills:
- <https://github.com/mattpocock/skills/blob/main/skills/in-progress/software-factory/SKILL.md>
- <https://github.com/mattpocock/skills/blob/main/skills/in-progress/software-factory/OBSERVABILITY-PLATFORMS.md>
- <https://github.com/mattpocock/skills/blob/main/skills/in-progress/software-factory/EXAMPLE-TASKS.md>
- <https://github.com/mattpocock/skills/blob/main/skills/in-progress/software-factory/GIT-HOSTS.md>
- <https://github.com/mattpocock/skills/blob/main/skills/in-progress/software-factory/RUNNERS.md>
- <https://github.com/mattpocock/skills/blob/main/docs/engineering/code-review.md>
- <https://github.com/mattpocock/skills/blob/main/docs/engineering/retro.md>
- <https://github.com/mattpocock/skills/blob/main/docs/engineering/pr.md>

GitHub Actions:
- <https://docs.github.com/en/actions/reference/evaluate-expressions-in-workflows-and-actions>
- <https://github.com/actions/upload-artifact>

Local primary sources:
- `E:\desktop\go4bite\go4bite-code\.agents\skills\github-agent-pipeline\SKILL.md`
- `E:\desktop\go4bite\go4bite-code\.agents\skills\github-agent-pipeline\references\run-debugging.md`
- `E:\desktop\go4bite\go4bite-code\.agents\skills\github-agent-pipeline\references\claude-workflow-template.yml`
- `E:\desktop\goodrest-claude\.worktrees\factory\.github\workflows\claude.yml`
- `E:\desktop\goodrest-claude\.worktrees\factory\.github\workflows\agent-review.yml`
- `E:\desktop\goodrest-claude\.worktrees\factory\.github\workflows\factory-retro.yml`
- `E:\desktop\goodrest-claude\.worktrees\factory\.claude\skills\retro\SKILL.md`

### Where nothing documented exists

1. **Per-kind review contracts (failure 3):** no source documents scoping a review contract by PR kind. The closest are a single review contract, a "no spec available" skip, and per-author workflow gating. **[unverified]** as a pattern.
2. **Uploading the `claude-code-action` transcript on failure:** the transcript location, `if: failure()`, and `upload-artifact` are each documented; no source documents the combination as an action recipe. The action has an `execution_file` output but no artifact input.
3. **"Permission denials derail a run":** the official docs document denials as tool errors that the run continues past; the derailing claim is a local-skill heuristic, not an official behavior.
4. **A named Postgres "backfill-then-convert" procedure:** the manual documents each primitive, not a single procedure. The directly applicable documented form is `ADD COLUMN ... DEFAULT <existing>, ALTER COLUMN ... SET DEFAULT <future>`.
5. **A "safe" `--max-turns` value for this repo:** not documented anywhere; it is a capacity/product decision.

---

## 5. Community verification (added 2026-12-10, via Exa search + GitHub search)

Second pass: what do people actually run in production? These are independent implementations and posts, not Anthropic docs.

### 5a. Transcript-as-artifact is standard practice, not an invention

Five independent implementations found:

- **bluerobotics/cockpit** (`claude-pr-review.yml`): uploads `${{ steps.review.outputs.execution_file }}` with `if: failure()`, 14-day retention, and states the reason: "The action keeps the transcript out of the log, so a run that ends without a review leaves no other record of why."
- **albertocavalcante/gvy** (`_claude-base.yml`, reusable workflow): uploads the hardcoded path `/home/runner/work/_temp/claude-execution-output.json` with `if: always()`, and on failure jq-extracts `{type, subtype, is_error, duration_ms, num_turns, total_cost_usd, permission_denials}` into `$GITHUB_STEP_SUMMARY`.
- **powell-clark/voice-to-text**: `if: always() && steps.<id>.outputs.execution_file != ''` upload, 30-day retention, plus a render-to-step-summary script.
- **big-emotion/ferry** (merged PR #359, 2026-05): adds `id: cc-run` and uploads with `if: always() && steps.cc-run.outputs.execution_file != ''`, 7-day retention, documents the artifact as sensitive (contains model output and repo contents).
- **Islanders-Treasure0969/claude-conductor** (commit 6fd42cc): "claude-code-action writes its full conversation log (turns, tool calls, errors, permission_denials) to /home/runner/work/_temp/claude-execution-output.json on the runner, but until now this file was thrown away when the runner was torn down." Upload `if: always()`, 30-day retention, `if-no-files-found: ignore`.

**Caveat [community-reported, single repo]:** livetemplate/client found the `execution_file` output empty even on a successful run and the printed path gone by the time the next step ran — their collector steps *search* `RUNNER_TEMP` and the workspace parent with `find` instead of trusting the output. Recommended shape: use the output, guard `!= ''`, fall back to a `find` over `RUNNER_TEMP` (that is what gvy's hardcoded path and livetemplate's search are both converging on).

**Sensitivity note:** on a public repo, run artifacts are downloadable by anyone who can see the run. Ferry documents this; dwmkerr/livedown issue #73 proposes env-value redaction before upload (open proposal, not merged). Failure-only upload with short retention is the conservative variant; `if: always()` is the common one.

### 5b. Denials: verified failure mode + verified countermeasures

- **Backgrind** ("Running a Coding Agent in CI", 2026-08, claims verified empirically on Claude Code 2.1.229/231): ran four arms of a fix-the-test prompt with `--permission-mode dontAsk` and no allowlist — **exit 0, `subtype: "success"`, working tree byte-identical to start**. "It completed. It just was not permitted to do anything. In a real workflow the next step finds no changes, skips the commit, and the job goes green. Nobody looks at a green job." Their countermeasure is a jq gate:
  ```sh
  denied=$(jq -r '.permission_denials | length' agent.json)
  if [ "$denied" -ne 0 ]; then
    echo "::error::agent hit $denied permission denials — the allowlist is wrong"
    jq -r '.permission_denials[].tool_name' agent.json
    exit 1
  fi
  ```
  Also verified empirically: `Edit` and `Write` are **separate tools** — allowing one does not allow the other (their agent lost a turn to a `Write` denial with only `Edit` allowed).
- **pavika.dev** ("Claude Code in GitHub Actions: Fix Permission Denied with Allowlists", 2026-12-04) — describes exactly our S1-02 shape: "Early on, our AI agents sometimes finished in seconds with no output. No crash, no error, no pull request. The cause was one command missing from an allowlist." Their fixes: (1) narrow per-workflow `--allowedTools`; (2) a shared "unattended" prompt block appended to every agent run: "If a command is denied, don't stop and don't ask. Retry at once with an allowed alternative. Never end your turn asking for permission."; (3) keep skills and the allowlist in sync (skills written for a laptop use `cat`/`find`/`grep`, CI must use `Read`/`Glob`/`Grep`); (4) upload the transcript and jq the `permission_denials` list into the issue comment: "Denied: <commands>".
- **Pattern syntax** (claude-code-action Discussion #871, corroborated by official docs): `Bash(gh *)` ≡ `Bash(gh:*)`; the space is load-bearing (`Bash(gh*)` would also match `ghcr.io`); compound commands are matched **per subcommand**; `settings.permissions.allow` is an equivalent mechanism (`claude_args` wins); deny always wins.

### 5c. The Postgres two-subcommand pattern is canonical

Beyond the official manual (§2a):

- **Tom Lane** (PostgreSQL core, 2020 commit message): the two-subcommand form "is to fill existing table rows with 'old', not 'current'. That's intentional and desirable."
- **Stack Overflow** accepted answers (q/69725970, q/67899158): same pattern, verified with DB Fiddle.
- **John Bachir**: "thanks to Postgres 11's magic… without needing to do any table scanning or iterating through rows in a data migration."
- **PostgresAI howto**: "use one `DEFAULT` value at column creation time, change `DEFAULT` to a different value right after creation."
- **End Point Dev** (2013): same, wrapped in `BEGIN`/`COMMIT` so no in-between state is visible.
- **fly-apps/safe-ecto-migrations** documents the inverse variant (add with no default, then `SET DEFAULT`) for the "nothing backfilled" case — both forms' semantics confirmed from opposite directions.

### 5d. The reviewer's ticket check is *already* conditional in Matt's contract

The earlier §3 verdict needs an amendment. The software-factory SKILL.md brake reads:

> **Automated review**: a separate run that reads the diff cold against the codebase's standards **and the ticket, when there is one**.
> — <https://github.com/mattpocock/skills/blob/main/skills/in-progress/software-factory/SKILL.md#start-slow>

"when there is one" is the documented escape hatch. The local `agent-review.yml` prompt drops it by hard-requiring `Closes #N` on every PR. So the minimal fix for failure 3 — make the reviewer's ticket check conditional on the PR actually referencing a ticket (implementation PRs from the factory do; retro/config PRs don't) — is grounded in the documented contract, not invented. A full per-kind label/checklist system remains **[unverified]** and unnecessary for this fix.

### 5e. Turn budgets seen in the wild

- Matt's template: `--max-turns 150 --effort xhigh`, timeout 60.
- xinyin025/3x-ui (production, two workflows): `--max-turns 300` / `--max-turns 250`, `--effort xhigh`.
- powell-clark/voice-to-text (triage): `--max-turns 120`.
- No source prescribes a number for a repo of our size; the cap is a capacity decision (§1a). Our 400 at `--effort max` is above the community range and combined with `--max-budget-usd` (documented §1a) would bound cost independently of turns.

### 5f. The `num_turns > maxTurns` post-check is a *known, acknowledged* bug (open maintainer issues)

GitHub issue search on `anthropics/claude-code-action` (2026-12-10) shows a cluster of open issues about exactly the check that falsely failed S1-05:

- **#1762** `fix(base-action): don't reject successful runs when num_turns exceeds maxTurns` [open]
- **#1795** `max_turns check compares num_turns (one per tool result) against --max-turns (API rounds) — false failures with parallel tool calls` [open]
- **#1758** `Post-result num_turns > maxTurns guard can reject batched-tool traces within the round-trip limit` [open]
- **#1806** `fix(sdk): compare maxTurns against assistant rounds, not num_turns` [open]
- **#2133** `Add tests that pin how the maxTurns check counts turns today` [open]

So S1-05's false failure is a maintainer-acknowledged defect (parallel/batched tool calls inflate `num_turns` past the real round count). Raising the cap (PR #23) mitigates; the check itself may still false-fail below cap when the agent batches tool calls. Related confirmation that `execution_file` is the maintained transcript sink: **#2053** "Write Unicode-safe execution transcripts", **#1833** "isolate execution transcripts per invocation".

Also relevant: **#1063 / #1173** — in tag/automation mode, `--allowedTools` via `claude_args` **overrides** the repo's `.claude/settings.json` `permissions.allow`, so the workflow's allowlist is the whole contract (corroborates pavika's "keep skills and allowlist in sync").

### Sources added in this pass

- <https://github.com/bluerobotics/cockpit/blob/master/.github/workflows/claude-pr-review.yml>
- <https://github.com/albertocavalcante/gvy/blob/main/.github/workflows/_claude-base.yml>
- <https://github.com/powell-clark/voice-to-text> (PR-triage workflow)
- <https://github.com/big-emotion/ferry/pull/359>
- <https://github.com/dwmkerr/livedown/issues/73>
- <https://github.com/livetemplate/client> (review workflow, "locate the execution log instead of assuming its path")
- <https://github.com/Islanders-Treasure0969/claude-conductor/commit/6fd42cc873fb1231d9633828926ea1a013654ff3>
- <https://backgrind.com/blog/run-a-coding-agent-in-ci/>
- <https://pavika.dev/blog/claude-code-allowlist-unattended-ci/>
- <https://github.com/anthropics/claude-code-action/discussions/871>
- <https://github.com/anthropics/claude-code-action/issues/261>
- <https://www.postgresql.org/message-id/E1iu0tt-0003xc-Th@gemulon.postgresql.org>
- <https://stackoverflow.com/questions/69725970>, <https://stackoverflow.com/questions/67899158>
- <https://code.jjb.cc/how-to-create-a-new-column-in-postgres-with-existing-rows-backfilled-with-a-different-value-from-the-default>
- <https://postgres.ai/docs/postgres-howtos/schema-design/ddl-operations/how-to-add-a-column>
- <https://www.endpointdev.com/blog/2013/07/speedier-column-additions-in-postgresql/>
- <https://www.dbi-services.com/blog/pgday-amsterdam-follow-up-1-adding-columns-with-a-default-value-and-changing-the-default-value-right-after/>
- <https://github.com/fly-apps/safe-ecto-migrations>
- <https://github.com/stacklok/toolhive> (claude.yml allowlist example)
