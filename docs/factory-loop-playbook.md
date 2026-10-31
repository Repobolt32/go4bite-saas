# Factory Loop Playbook

How to run an autonomous coding factory on any repo. You discuss and plan like always with your agent, then hand off a batch of tasks, and a plain script runs them one by one — each task in a fresh session — checks the results itself, and leaves PRs for you to test and merge.

This doc is project-agnostic. Copy it into any repo. The only project-specific part is the deny-list in section 7 (edit it per project).

Sources this is based on (read before changing anything):

- Ralph Wiggum loop, Geoffrey Huntley: https://ghuntley.com/ralph — original documented pattern: `while :; do cat PROMPT.md | agentic-tool ; done`
- The Ralph Playbook (repo ghuntley forked): https://github.com/ghuntley/how-to-ralph-wiggum — phases, loop mechanics, files, backpressure
- Anthropic, "Building effective agents": https://www.anthropic.com/research/building-effective-agents — our loop is their documented "orchestrator-workers workflow" (+ "gates" + "evaluator-optimizer")
- Anthropic, "Effective harnesses for long-running agents": https://www.anthropic.com/research/effective-harnesses-for-long-running-agents — why: one task per fresh session + a plan file on disk as shared memory ("engineers working in shifts")
- opencode docs: https://opencode.ai/docs/cli and https://opencode.ai/docs/commands — `opencode run` non-interactive, `--file`, custom commands in config

---

## 1. The roles

| Role | Who | Job |
|---|---|---|
| Boss | You | Decides what gets built. Tests and merges PRs. Nothing merges itself. |
| Planner | Agent in a normal session | Discusses with you, researches, then writes the sprint file |
| Engineer | Agent in a fresh goal session (one per task) | Does exactly one task, exits |
| Tech lead / QA | Plain script (`factory.mjs`) | Starts sessions, runs the real checks, counts attempts, writes the report |
| Fresh eyes | Read-only reviewer agent (one per finished task) | Reviews the final diff, approves or rejects |

One rule holds the system together: the model can *say* it is done; only the script's own check results count as done.

## 2. Files you need in a project

```
.agent/
  sprint.md          ← the handoff file (you write tasks here)
  runs/              ← plain state + logs, one folder per run
  reports/           ← one report per run
scripts/
  factory.mjs        ← the loop (Node built-ins only, zero dependencies)
.opencode/
  agents/reviewer.md ← read-only reviewer agent
  (your goal command stays as-is in opencode config)
```

Nothing to install. No imports. No packages. The "Ralph loop" is not library code you download — it is a pattern: a dumb loop plus text files on disk.

## 3. Sprint file format (strict)

Markdown. `##` heading starts an item; blank line ends it; fields are `key: value` lines.

```
# Sprint 2026-04-01

## item-001 — Fix cart race condition
status: READY
risk: low
paths: src/hooks/useCart.ts, src/tests/unit/hooks/useCart.test.ts
verify: npm run lint && npx vitest run src/tests/unit/hooks/useCart.test.ts && npm run build
success: two rapid add-to-cart calls do not create duplicate items; a test proves it
notes: optional extra context for the session
```

Rules:

- `status`: READY (clear to run), DONE, BLOCKED, or RUNNING (script-managed). Script adds `attempt: n`.
- A READY item without `verify:`, `success:` AND `paths:` is invalid — the script refuses the whole run. No success criteria = NOT READY = no run. This is non-negotiable.
- Items are small: target 1-3 files. Small tasks are the speed limit of the whole system.
- Markdown, not JSON: sessions and humans both read it cheaply (playbook rule).

## 4. How one run works

You start it by hand, in the repo: `node scripts/factory.mjs`

```
while there are READY items:
    1. pick the next item
    2. git checkout -b factory/<item-id>          ← never touches master
    3. build the task text: success criteria, allowed paths,
       the exact verify commands, run-limited note ("[goal:complete]
       only after [goal:evidence]")
    4. start ONE fresh goal session
       opencode run --command goal "<brief>"  (or via --file)
       — the session runs with its own auto-continue, does the task, exits
    5. script runs the checks ITSELF: every command from verify:, exit codes only
    6. script checks the diff ITSELF:
       - changed files only inside paths:
       - deny-list untouched (section 7)
       - no deleted files, no test files deleted, no skipped tests
    7. all green → commit, push, open PR, mark DONE in sprint.md, next item
    8. red → fresh session again, with the failure log pasted in as
       "previous attempt failed like this, fix exactly this", max 3 attempts
    9. still red → mark BLOCKED + where the last failure log is, move on
after the loop: write report, print summary, exit
```

- Fresh session per attempt = clean context per attempt (Anthropic's fix for long-run failure modes).
- A diff-guard breach counts as red. 3 breaches = BLOCKED.
- Ctrl+C = safe stop: state file says exactly where it stopped; rerun resumes.

## 5. What the script writes

Per run: `.agent/runs/<runId>/state.json` — one record per attempt: item id, attempt number, session ended okay, check results, diff verdict.

Per run: `.agent/reports/<runId>.md` — table of items (verdict, attempts, link to last failure log), run duration, list of BLOCKED reasons verbatim. Report is written even when the run dies halfway. It commits the updated sprint.md at the end of the run so the next run sees the fresh state.

## 6. The reviewer agent

`.opencode/agents/reviewer.md` — read-only, fresh session per task, never the same session as the engineer:

```
---
description: Read-only factory reviewer. Reviews the final diff. Cannot edit files.
mode: subagent
tools:
  write: false
  edit: false
---
You receive: the item (id, success criteria, allowed paths), the diff, check logs.
You do NOT trust "done" claims. Check: (1) the tests actually prove the success
criteria and are not trivially fake; (2) no scope creep beyond allowed paths;
(3) real edge cases in changed code. Output first line APPROVED or REJECTED,
then bullet reasons.
```

REJECTED counts as red (feeds back into the retry, like a failed check). Approved + all green = PR ready for the boss.

## 7. Safety rules (edit deny-list per project)

- Never on master. New branch per item; you merge PRs; the script never merges.
- deny-list for changed paths (fix for your project, e.g. payments/auth stack):
  `src/lib/razorpay.ts`, `**/auth*`, `**/migrations/**`, `.github/**`
- No file deletions. No deleted test files. No skipped tests (`test.skip(`/`it.skip(`).
- `.planning/` read-only. No `any`. Project coding rules live in AGENTS.md and apply automatically to every session.
- Hard caps: 3 attempts per item; turn/token caps on each session; stop cleanly and write the report on any wall-clock budget hit.
- Human gate at the end: you test the PR in the real app before merge. Machine results are the floor, not the ceiling.

## 8. Watching first, unattended later (documented rollout)

- Phase 1 — your PC, you watching: run `node scripts/factory.mjs` in the evening on small batches. Watch one full run end-to-end before trusting it.
- Phase 2 — your PC, unattended: bigger batches, you check reports + PRs the next morning.
- Phase 3 — scheduled without your PC: GitHub Actions `schedule:` cron at midnight-ish (00:00 IST = 18:30 UTC previous day). The workflow checks out the repo, installs opencode, runs the factory with the model API key + gh token from Actions secrets, pushes PRs. No EC2 needed. Run lint+unit tests+build in CI; keep smoke/E2E requiring real env vars local.
- A server (EC2) is only needed if an instance must hold long-lived state or you outgrow free Actions minutes. If you ever use one: a small dedicated instance with only repo + API key — never your production box holding deploy secrets (blast-radius rule: "it is not if it gets popped, it is when — what is the blast radius?").

## 9. Build-it checklist (when you decide to build)

1. Smoke-test the inner engine first: in a scratch dir, `opencode run --command goal "<trivial task> --max-turns 2" --format json` and confirm it finishes unattended (the goal plugin's auto-continue must be verified on the installed opencode version before anything depends on it).
2. Write the sprint parser + status writer (TDD; ~60 lines).
3. Write gates: verify-split, command runner, diff guards (pure functions first, git wrapper last).
4. Write the loop with dependency-injected session/check commands so tests use stubs; wire real opencode only at the end.
5. Add the reviewer agent; wire REJECTED into retries.
6. First real watched run on one trivial item; then batch; then Phase 2/3 above.

## 10. Why it is shaped this way (one line each)

- One task per fresh session, plan file as shared memory: fixes long-run context rot (Anthropic harness research).
- Script owns iteration and the done-verdict: agent self-reports never count; determinism comes from exit codes, not opinions.
- Small tasks with verify commands: feedback rate decides speed; big items are where silent failures live.
- Human merge gate: safe for a sandbox-less setup; documented alternative to full sandboxing for unattended runs.
- Markdown over JSON for the handoff: cheapest for both sessions and humans to read and write.

Glossary: sprint = your batch of tasks; session = one `opencode run` process with the goal command; attempt = one engineer session per item; run = the script going through all READY items once.
