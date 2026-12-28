# Testing

Three layers: fast Vitest unit tests, DB-backed Vitest integration suites, and Playwright E2E against real dev servers. Use the smallest layer that proves the change.

Counts marked *estimate* come from [AGENTS.md](../AGENTS.md); treat them as planning numbers, not guarantees.

## Pyramid

| Layer | Location | Runner / env | Scope | Cost |
|-------|----------|--------------|-------|------|
| Unit | [`src/tests/unit/`](../src/tests/unit/) plus co-located `*.test.ts(x)` under `src/` | `vitest.config.ts`, jsdom | Pure logic, components, actions with mocked I/O | ~2,650 tests / ~5.5 min *estimate* |
| Integration | [`src/tests/integration/`](../src/tests/integration/) | `vitest.integration.config.ts`, node | Real Supabase writes, RLS, lifecycle, payments | Slower; needs a test DB |
| E2E | [`tests/`](../tests/), [`src/tests/e2e/`](../src/tests/e2e/) | Playwright + dev servers | Critical customer, owner, rider, payment flows | Smoke: 15 tests / ~5 min *estimate* |

E2E is for critical flows that lower layers cannot cover. Do not use E2E as the only coverage for business logic.

## Commands

| Command | Does |
|---------|------|
| `npm run test` | Full Vitest unit run (`vitest run`); excludes the embedded-Postgres replay |
| `npm run test:db` | Embedded-Postgres migration replay (`bootstrapReplay.test.ts`) |
| `npm run test:progress` | Unit run with a live files/tests progress counter |
| `npx vitest run <path>` | Targeted unit run (Tier 1 default) |
| `npm run test:cod:unit` | Fixed seven-file COD unit slice |
| `npm run test:integration` | All integration suites against the test DB |
| `npm run test:cod:integration` | COD integration suites only |
| `npm run test:lifecycle:integration` | Lifecycle business-rules suite |
| `npm run test:e2e:smoke` | Six critical Playwright specs |
| `npm run test:e2e:full` | Full Playwright suite |
| `npm run test:cod:e2e` | COD happy-path + cancel-window specs |
| `npx playwright test` | Full Playwright suite |
| `npm run test:e2e:install` | Install Playwright browsers/deps |
| `npm run lint` | ESLint + type checking |
| `npm run build` | Production build |
| `npm run verify:static` | Template/safety static gates |
| `npm run verify:build-secrets` | Build output secret scan |
| `npm run verify:spec` | Spec completion gate: lint + typecheck + static + unit + DB replay + build + build-secret scan |
| `npm run verify:predeploy` | `verify:spec` + full Playwright |

## Unit Setup

[`vitest.config.ts`](../vitest.config.ts) uses the React plugin, `globals: true`, `clearMocks: true`, and alias `@` → `src`. It defines three projects: `node` (`threads` pool) for pure logic/server suites (actions, migrations, security, api, config, printer, types, redirect, rider, electron, design, `src/lib`), `jsdom` (`vmForks` pool) for anything that renders or touches browser globals, and `jsdom-forks` (single `forks` worker) for the one hook test that replaces `window.location` wholesale. `vmForks` builds the DOM environment once per worker instead of once per file, which was the dominant cost on Windows; avoid moving files back to `forks` without checking that. [`vitest.db.config.ts`](../vitest.db.config.ts) isolates the embedded-Postgres migration replay from the everyday unit run.

All Vitest npm scripts go through [`scripts/run-vitest.mjs`](../scripts/run-vitest.mjs), which normalizes the Windows drive-letter casing of the working directory. Without that, Vitest can load two copies of its runtime (`e:\...` vs `E:\...`) and every suite fails with "Vitest failed to find the runner" — see [vitest#11872](https://github.com/vitest-dev/vitest/issues/11872). Both share [`src/tests/envBootstrap.ts`](../src/tests/envBootstrap.ts), which injects safe placeholder env values for Supabase, auth, Razorpay, maps, and restaurant coordinates; the jsdom project's [`src/tests/setup.ts`](../src/tests/setup.ts) also adds jest-dom and a localStorage mock. Keeping non-DOM suites out of jsdom avoids constructing a browser window per file, the dominant unit-test cost.

Unit discovery uses Vitest's default glob (`*.test.ts` / `*.test.tsx`), so it picks up both [`src/tests/unit/`](../src/tests/unit/) and co-located tests under `src/components/`, `src/lib/`, `src/hooks/`, and `src/app/`. The config excludes `src/tests/e2e/`, `src/tests/integration/`, `tests/`, build output, and worktree/profile directories.

## Integration Setup

[`vitest.integration.config.ts`](../vitest.integration.config.ts) runs in `node`, includes `src/tests/integration/**/*`, excludes `*-helpers.ts`, and sets `fileParallelism: false` because suites share real DB state.

| Directory | Covers |
|-----------|--------|
| [`cod/`](../src/tests/integration/cod/) | Order creation, offline restaurant, owner lifecycle |
| [`lifecycle/`](../src/tests/integration/lifecycle/) | Customer → owner → rider → delivered |
| [`payments/`](../src/tests/integration/payments/) | Payment settings and live test-mode calls |
| [`rls/`](../src/tests/integration/rls/) | Anon RLS and RPC lockdown |
| [`settings/`](../src/tests/integration/settings/) | Auto-reject window and settings persistence |

Additional root suites cover billing, settlement atomicity, webhook ledger, tracking RPCs, and order-total guards.

Integration writes real rows, mutates global settings (for example delivery enablement), and relies on `afterAll` cleanup with tag-prefixed fixtures. A crashed or interrupted run can leave residue. Point all of this at a dedicated test Supabase project, never production.

Suites use `describe.skipIf` when DB env is absent. CI's integration job deliberately fails when zero tests pass, so an unconfigured DB cannot look green.
`menuAi-live.test.ts` is a manual Vertex AI provider probe, not an automated suite test: it skips unless `RUN_LIVE_MENU_AI=1` is set on a machine with Vertex AI config, gcloud ADC, and a menu image at `os.tmpdir()/menu-test.png`; the request/parse path is covered in unit tests.

## E2E Setup

[`playwright.config.ts`](../playwright.config.ts) loads `.env` first, then `.env.e2e`; dotenv does not override already-set keys, so shared infra belongs in `.env`. Global setup [`src/tests/e2e/global-setup.ts`](../src/tests/e2e/global-setup.ts) seeds a minimal menu only when `E2E_MODE=true`, using the service-role key via [`e2eMenuSeed.ts`](../src/tests/e2e/e2eMenuSeed.ts).

Two dev servers start automatically:

| Port | Purpose | Notes |
|------|---------|-------|
| 3000 | Normal app | Base URL for `tests/` and most `src/tests/e2e/` |
| 3001 | Keyless maps server | `GOOGLE_MAPS_API_KEY=''`, `NEXT_DIST_DIR=.next-keyless`; exercises map failure paths |

Projects:

- `e2e-serial-global` runs five global-state mutators with `workers: 1` and `fullyParallel: false`.
- `e2e-src` runs the remaining `src/tests/e2e/` specs and depends on `e2e-serial-global`.
- `chromium` runs specs under `tests/` and also depends on `e2e-serial-global`.

[`playwright.smoke.config.ts`](../playwright.smoke.config.ts) inherits the base config with one worker and a fixed six-spec list: cart persistence, COD happy path, COD cancel window, owner/rider smoke, platform provisioning, and Razorpay CSP. Full `npx playwright test` is the larger nightly/pre-deploy run.

[`playwright.14.config.ts`](../playwright.14.config.ts) is a manual config for the keyless `:3001` server; it starts no web server, so start that server yourself.

## DB Needs And Isolation

| Layer | Database requirement |
|-------|----------------------|
| Unit | None; env is mocked in `src/tests/setup.ts` |
| Integration | Real test Supabase project with migrations applied and seed/menu rows available |
| E2E | Separate test Supabase project; menu seed runs in global setup |

| Env group | Used by |
|-----------|---------|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Integration, E2E, menu seed |
| `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | Integration admin clients, E2E setup |
| `SUPABASE_DB_URL` | Direct-Postgres settings suites |
| `E2E_MODE`, `E2E_ALLOWED`, `E2E_VERIFICATION_SECRET` | Playwright dev servers only |

`E2E_MODE` and `E2E_ALLOWED` are dev-only gates. [`src/proxy.ts`](../src/proxy.ts) rejects E2E mode when `NODE_ENV=production` and requires both flags for the admin bypass. Never set these in production. Copy [`.env.e2e.example`](../.env.e2e.example) to `.env.e2e` for the E2E-only keys.

Isolation is best-effort: unit mocks I/O, integration serializes against one test DB and cleans up tagged rows, and E2E puts global-state mutators in the serial project. A crashed run can still leave rows or global settings changed.

## Flake Handling

- Global-state races are contained by `e2e-serial-global`, which runs first with one worker; the other projects depend on it.
- CI uses `retries: 2` and `workers: 1`; local runs default to no retries and parallel workers.
- The keyless `:3001` server makes maps-failure paths deterministic instead of network-dependent.
- `reuseExistingServer: true` avoids restart cost, but a stale dev server can serve old code. Restart it when behavior looks impossible.
- `trace: 'on-first-retry'` and `screenshot: 'only-on-failure'` preserve evidence without slowing normal runs.
- Re-run a flaky spec alone with `npx playwright test <spec> --workers=1`; do not mask it with sleeps.

## CI And Pre-Deploy Gates

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml):

| Job | Trigger | Steps |
|-----|---------|-------|
| `quality` | Every PR/push | `npm ci`, lint, `verify:static`, unit, DB replay (`test:db`), build, `verify:build-secrets` (placeholder env) |
| `smoke` | Push/same-repo PR when `vars.E2E_ENABLED=true` | Apply pending DB migrations, install Playwright, run smoke suite against test Supabase |
| `full-e2e` | `workflow_dispatch` or nightly schedule (on demand) | Apply pending DB migrations, install Playwright, run the full Playwright suite; private-repo artifacts on failure |
| `integration` | Push/same-repo PR + nightly + `workflow_dispatch` when `vars.INTEGRATION_ENABLED=true` | Apply pending DB migrations, integration JSON report; fails if zero tests pass |

`node scripts/apply_pending_migrations.mjs` applies unapplied `supabase/migrations/*.sql` files to `SUPABASE_DB_URL`, tracking them in `supabase_migrations.schema_migrations` (the Supabase CLI table) and failing closed if that table is missing. Every DB-backed CI job runs it before tests; the shared-database concurrency group (`e2e-shared-db`) serializes `smoke`, `integration`, and `full-e2e`.

A green local run is not a CI gate unless CI enforces it. Never merge with red `quality` or `smoke`.

Pre-deploy, per [AGENTS.md](../AGENTS.md):

| Tier | Run |
|------|-----|
| 1 — Targeted | `npm run lint` + `npx vitest run <touched tests>` |
| 2 — Component | Tier 1 + `npm run build` |
| 3 — Milestone | `npm run lint && npm run verify:static && npm run test && npm run build` |
| 4 — Pre-deploy | `npm run verify:static && npm run verify:predeploy` (+ integration when a test DB is configured) |

`verify:predeploy` does not include integration; run `npm run test:integration` separately when the test DB is available. Full E2E needs the test database and its seeded menu state.

## Test Integrity

- Test behavior, not source text. Durable static invariants belong in [`scripts/check-static-gates.mjs`](../scripts/check-static-gates.mjs) or ESLint, not regex-over-file tests.
- No test-of-test assertions and no bare `test.skip` in unit tests. DB-gated skips must be explicit.
- Mock-only assertions are insufficient for money, auth, refund, or order-state paths; assert outputs and DB payloads.
- Keep tests deterministic with fake timers and web-first assertions. No arbitrary `waitForTimeout` in E2E.
- Tests must stay restaurant-neutral: no hardcoded names, coordinates, domains, or storage keys. Use env or clone config.
- No "done" claim without running the appropriate verification tier.
