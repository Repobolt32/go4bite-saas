# Issue tracker: GitHub Issues

Tickets live in GitHub Issues, not in files. The autonomous factory reads them directly:

- **Implementer** (`.github/workflows/claude.yml`): triggers on the `ready-for-agent` label, reads the issue, and opens one PR.
- **Reviewer** (`.github/workflows/agent-review.yml`): reads the issue linked by `Closes #N` in the PR body.

## Conventions

- One ticket per GitHub issue. The issue body is the contract; a `## Agent Brief` section (in the body or a comment) overrides it when present.
- The acceptance-criteria checklist is the behavioral contract. The PR Verification table carries one evidence row per criterion.
- Triage state is labels, not a `Status:` line. See `triage-labels.md`.
- Blocking is native GitHub issue dependencies (`issue_dependencies_summary.blocked_by`), not prose. A `**Blocked by:**` line in the body is human context; the frontier guard reads the native edge.
- Design specs live in `.scratch/<feature-slug>/spec.md`. They are reference material, not tickets; a missing spec path does not make the issue unreadable.

## When a skill says `publish to the issue tracker`

Open a GitHub issue. Create `.scratch/<feature-slug>/spec.md` only for a design spec or scratch notes, never as a substitute ticket.

## When a skill says `fetch the relevant ticket`

Run `gh issue view <N> --json title,body,comments,labels`.

## PR contract

Implementation PRs:

- The body starts with `Closes #<N>`.
- A `Verification` table has one row per acceptance criterion.
- The PR carries the `agent:review` label so the cold reviewer runs.

## Retro PRs

A retrospective proposal is titled `retro: factory improvements <date>` and carries the `factory-retro` label. It has no linked issue and no Verification table by design. The reviewer checks that every change stays inside the factory's steering files and deterministic checks, and that each change cites a PR or run URL as evidence.

## Local planning notes

Design specs and scratch notes may live under `.scratch/<feature-slug>/`. They are not the ticket tracker.
