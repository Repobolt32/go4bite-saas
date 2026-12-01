# Source import — phased runbook

Imports the common product work from source A (`Repobolt32/go4bite`, forks at
`8cf7d80`) into fork B (`Repobolt32/go4bite-saas`) **without** importing the
clone/license machinery and **without** overwriting B's tenant layer.

Runs locally. The full original plan is provenance, not executable:
[`./source-plan.md`](./source-plan.md). Exclusion manifest and scripts:
`.github/import/`.

## Phase split

| Phase | What changes | Exit gate |
|---|---|---|
| 1 — Preflight | Nothing. Proves history, rollback point, baseline gates. | All P1 VCs pass; no branch created. |
| 2 — Wave 1 | Merge `1f8bf31` (common work through `v0.2.0`): rider earnings/settlements, pickup codes, refunds/returns, printing, batch combine, cancellation fee, COD settlement, perf, Electron/Android. | All V2 behaviour VCs pass; commit locally; human merge. |
| 3 — Wave 2 | Merge `85e9e30` (security/integration batch): tenant-keyed TOTP 2FA, auth throttling, delivery handover code, signed tracking links, WhatsApp outbox, webhook ledger lifecycle, QA/CI hardening. | All V3 behaviour VCs pass; approval-gated files reviewed; human merge. |

Phase 2 is a precondition for Phase 3: `git merge-base(master, 85e9e30)` must
equal `1f8bf31`, which only holds after Wave 1 is merged.

The executable phase docs supersede `source-plan.md` where the 2026-12-01 dry
run disagreed with it: `orders.restaurant_id` already exists in B (no
`20261111000007` migration), the webhook lifecycle migration is inside the
Wave 1 range and keeps its original name, and the whole-file conflict is
`src/app/actions/ownerActions.ts` (not `adminActions.ts`).

## Global rules (non-negotiable)

1. Tenant identity comes only from the URL path or session — never from body,
   query, or a client-supplied header.
2. Tenant core files are byte-identical to `origin/master` after the import:
   `src/proxy.ts`, `src/app/page.tsx`, `src/lib/tenant*.ts`,
   `scripts/check-tenant-scoping.mjs`, the three `2026111100000*` migrations,
   `src/tests/integration/tenancy/**`, and the tenant unit/E2E fixtures.
3. Clone/license machinery: keep B's versions; never import A's changes or
   A-added files (`LicenseLock`, `RenewalCard`, `PlanUsage*`, `license.ts`,
   `licenseActions.ts`, `plans.ts`, `config/restaurant.ts`, `scripts/clone*`,
   `scripts/check-clone-license.mjs`, `redirect-app/**`, clone/license docs).
4. Agent/docs/planning trees from A are never imported (`.agents/`, `.kiro/`,
   `.claude/`, `.planning/`, `AGENTS.md`, `GEMINI.md`, `GOAL.md`, `todo.md`,
   `batch_todo.md`, `docs/plans/`, `docs/specs/`, `docs/archive/`,
   `docs/superpowers/**`).
5. Migrations stay restaurant-neutral and are renumbered as stated per phase.
6. The agent commits locally but never pushes. Merging to `master` stays human.
7. No production database, no live Razorpay account. DB verification uses a
   throwaway Supabase project; Razorpay uses test keys.
8. `npm run verify:static` must be green before any commit. New
   `DEBT_ALLOWLIST` entries are phase-labelled; `TENANT_TABLES`/`TENANT_RPCS`
   are not extended in this import.

## Run order

1. Phase 1 — checks only.
2. Phase 2 — stage the merge, the agent completes the tasks, gates pass,
   commit locally, human merges with a **merge commit**.
3. Phase 3 — same, after Wave 1 is merged.

## What stays human

- Committing the docs reset (Phase 1).
- Reviewing and merging each phase.
- Approving the destructive `drop_awaiting_pickup_otp_status` migration and the
  approval-gated auth/webhook/razorpay files.
