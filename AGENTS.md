# go4bite — Agent Rules

Restaurant ordering template (clone-per-restaurant): customer menu/checkout, admin dashboard, rider delivery tracking.

## Project Map

- `src/app/actions/` — Server Actions: mutations, auth, business logic (**source of truth**)
- `src/app/` — App Router: pages, API routes, webhooks
- `src/components/` — React UI (admin, checkout, tracking)
- `src/lib/` — Infra glue (supabase, razorpay, distance, pricing)
- `src/types/` — Shared/generated types
- `supabase/migrations/` — DB schema (**canonical data model**)
- `.planning/` — Reference only (do not edit)

## Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Dev server |
| `npm run build` | Prod build |
| `npm run lint` | ESLint + types |
| `npm run test` | Vitest unit (~2,650 tests / ~5.5 min) |
| `npm run test:integration` | DB integration (test Supabase; nightly) |
| `npm run test:e2e:smoke` | Critical E2E (6 specs / 15 tests, ~5 min) |
| `npx playwright test` | Full E2E (87 tests / 29 files; nightly/pre-deploy) |
| `npm run verify:static` | Template/safety static gates |
| `npm run verify:predeploy` | Lint + unit + build + full E2E |

## How to Work

- Smallest correct change. No new abstraction/file/dependency unless needed.
- Read file first; follow its patterns.
- Don't ask what an obvious fix answers. Ask only when wrong guess = real waste.
- Load skill only if truly in-domain and unsure — never on keyword match.

## Code Style

- TS strict — no `any`
- Concise, direct, no over-engineering
- Self-documenting; minimal comments
- Follow patterns in file being edited
- Server Actions return `{ success, data?, error? }`

## Safety Rules

- `.planning/` read-only
- `supabase/migrations/` — no destructive change without confirmation
- `src/lib/razorpay.ts` + auth — approval required
- No "fixed" claim without verification
- Never delete/move any file/dir without explicit user confirmation
- New billable external API call: first grep for existing call to same endpoint (+ recent commits) — reuse, widen field mask, or cache. Unavoidable? justify why reuse impossible.

## Template Rules (clone-per-restaurant; multi-tenant later)

- No restaurant-specific values in code/migrations/tests. Names, coords, URLs, package IDs, storage keys → `NEXT_PUBLIC_RESTO_*` env or `docs/clone-config.sql`.
- Migrations restaurant-neutral. Never bake coords/names/seeds — applied migrations can't be edited per clone. Per-clone data → `docs/clone-config.sql` only.
- Keep multi-tenant doors open. Don't drop `restaurant_id`-style keys; don't assume "exactly one restaurant ever" in schema/code.
- `TEMPLATE-DRIFT` tests = gates. Need hardcoded brand string? Design wrong — make env-driven.

## Verification (MANDATORY — tiered)

Proof, not claims. Run smallest tier that proves the change.

| Tier | When | Run This | Cost |
|------|------|----------|------|
| 1 — Targeted | Any code change | `npm run lint` + `npx vitest run <touched test files>` | seconds |
| 2 — Component | Logic/behavior change | Tier 1 + `npm run build` | ~3 min |
| 3 — Milestone | Batch pre-commit, post-merge, session end | `npm run lint && npm run verify:static && npm run test && npm run build` | ~7 min |
| 4 — Pre-deploy | Release / push main | `npm run verify:static && npm run verify:predeploy` (+ `npm run test:integration` if test DB configured) or `python .opencode/scripts/checklist.py` | ~30 min |

E2E: `npm run test:e2e:smoke` = 6 critical specs / 15 tests (~5 min) — cart, COD happy+cancel, blocked-order, owner-rider, Razorpay CSP — PR gate. Full `npx playwright test` = 87 tests / 29 files, nightly/pre-deploy; needs `e2e-serial-global` (shared DB state). Flake? Rerun single spec `--workers=1`.

**"Done" = tier above passed, no regressions. Skipping tiers silently = only sin; full suite not needed for a 5-line change.

## Fact Discipline (hard rule)

Any checkable claim — versions, CLIs, APIs, repos, prices, benchmarks, doc contents — verify with tool (Tavily, `gh`, `--version`, file read) BEFORE stating. Tag `[verified: <source/command>]`. Unverified → write `[unverified]`; never state as fact. Long sessions, compressed context, "I remember" = highest risk. GitHub/local → `gh`/file reads; open web → Tavily. Tool contradicts prior claim → correct explicitly next message.

## CI Gates

`.github/workflows/ci.yml` = enforcement:

- `quality` every PR/push — `npm ci`, lint, `verify:static`, unit, build (placeholder env). Required check in branch protection.
- `smoke` PR when `vars.E2E_ENABLED=true` — dedicated test Supabase only, never prod.
- `integration` nightly when `vars.INTEGRATION_ENABLED=true` — fail if suite silently skipped (DB unconfigured).

Green local ≠ gate unless CI enforces. Never merge with red `quality`/`smoke`.

## Test Integrity

- Test behavior, not source text. No `readFileSync`+regex on components/migrations; durable invariants → `scripts/check-static-gates.mjs` or ESLint.
- No test-of-test assertions; no meta-tests breaking on normal product changes.
- No bare `test.skip` in unit tests. DB-gated skips explicit + fail CI when DB expected; irreversible integration rows documented.
- Mock-only (`toHaveBeenCalled`) insufficient for money/auth/refund/order-state; assert outputs + DB payloads.
- Deterministic: fake timers; no arbitrary `waitForTimeout` in E2E; web-first assertions/`expect.poll`.
- Pyramid: many fast unit, fewer integration, few E2E. E2E only for critical flows without lower-level coverage.

## Anti-Patterns

- Don't trust client input — validate server-side
- No `any`
- Don't skip error handling
- No "done" claims without verification
- Don't batch unrelated changes
- No source-string/meta tests; no asserting on another test file
- No undocumented/unreasoned skipped tests
- No E2E as sole coverage for business logic

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
