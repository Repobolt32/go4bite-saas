# go4bite

Multi-tenant restaurant SaaS: one codebase, one Supabase database. Tenants are served at `/<slug>` (storefront), `/<slug>/admin` (owner dashboard), and `/<slug>/rider` (rider surface). Architecture spec and phase plan: `.scratch/multi-tenant-saas/spec.md`.

**Current work:** read `docs/agents/current-work.md` first — it holds the live branch, open PRs, ticket frontier, and next step. Update it at the end of each batch instead of re-deriving state from `git log` and `gh issue list`.

## Safety core

- Tenant identity comes only from the URL path (proxy-set `x-go4bite-tenant`) — never body, query, or a client-supplied header.
- All tenant-table reads/writes go through `tenantDb(tenantId)`. `supabaseAdmin` bypasses RLS; isolation = `tenantDb` + `npm run verify:static` + A-vs-B tests.
- Approval required before changing: `src/lib/razorpay.ts`, `src/lib/razorpayCredentials.ts`, `src/app/api/webhook/razorpay/**`, `src/app/actions/paymentSettingsActions.ts`, `src/lib/auth.ts`, `src/lib/jwtSecrets.ts`, `src/app/actions/authActions.ts`, `src/lib/supabaseAdmin.ts`, and tenant/auth logic in `src/proxy.ts`.
- Migrations are restaurant-neutral; no destructive migration without confirmation.
- Never delete or move files without explicit confirmation.
- Test against localhost + throwaway Supabase + Razorpay test keys; never probe a live deployment.
- Server actions return `{ success, data?, error? }`; no `any`; validate all client input server-side.

## Verification (tiered proof)

Proof, not claims. Run the smallest tier that proves the change.

- Docs/config only: `npm run verify:static`.
- Logic / per-ticket loop: `npm run typecheck` + `npm run test -- <touched test files>` (or `npm run test:changed`).
- Money / auth / refund / order-state / tenant data: unit + integration where applicable. Mock-only calls (`toHaveBeenCalled`) are not proof — assert outputs and persisted DB payloads.
- Spec completion gate (`/implement-spec` — once at spec finish, never per ticket):
  1. **Always:** `npm run verify:spec` (lint + typecheck + verify:static + unit + embedded-DB migration replay + build).
  2. **Conditional on the spec's `## Testing Decisions`:** DB/RLS/money/auth/order-state changes → `npx vitest run --config vitest.integration.config.ts <file-or-dir>` against the env-configured throwaway Supabase (never a live deployment). App Router journeys jsdom cannot run → `npx playwright test <spec>`. The integration config fails fast when env is missing — a skip is not a pass.
  3. **Review:** independent review subagent on tenancy, money, auth, concurrency, or shared-interface specs (skip simple copy/wiring).
  4. **Batch / release:** `npm run test:e2e:smoke` + full integration once per batch, never per spec.
- No `fixed` / `done` claim without the verification output that proves it.

## Test Integrity

- Test behaviour through public seams (server actions, `tenantDb`, HTTP routes, rendered UI), not source text. No `readFileSync`+regex on migrations in new tests — use the embedded-Postgres replay (`npm run test:db`, `src/tests/unit/migrations/support/embeddedPg.ts`); durable static invariants belong in `scripts/check-static-gates.mjs` or `scripts/check-tenant-scoping.mjs`.
- No test-of-test assertions or meta-tests.
- No silent skips: the integration suite fails at config load without real env; DB-gated skips must be explicit.
- Deterministic: fake timers (`vi.useFakeTimers`), no `waitForTimeout`/arbitrary sleeps in E2E (use web-first assertions / `expect.poll`); unique TAG/phone/IP per fixture; clean up in dependency order and verify zero rows remain.
- Pyramid: many fast unit/RTL tests, fewer integration tests, few E2E. Push regression tests to the lowest tier that catches the failure; reserve E2E for runtime flows jsdom/Node cannot test.
- Expected values come from the spec or worked literals, never recomputed the way the code computes them.

## Anti-patterns

- Don't trust client input — validate server-side; no `any`; don't skip error handling.
- Don't batch unrelated changes.
- Don't treat a mocked call assertion as money/auth/order-state proof; assert stored rows and totals.
- Don't write E2E as the sole coverage for business logic; don't write new migration tests as SQL regex.

## Verified gotchas

- `envBootstrap` fills placeholder Supabase/JWT/Razorpay values for unit tests; never rely on them for DB proof — the integration config asserts real env at load. [verified: `vitest.integration.config.ts`, `src/tests/envBootstrap.ts`]
- Migration replay against embedded Postgres is ~76 s and lives in `npm run test:db`, excluded from `npm run test`; CI's quality job runs it. [verified: `vitest.config.ts`, `.github/workflows/ci.yml`]
- `tenantDb(tenantId)` is the only path for tenant tables; `supabaseAdmin` bypasses RLS. Actions read tenant from the proxy-set `x-go4bite-tenant` header — integration tests mock `next/headers` to supply it.
- Rate limiting is per client IP; give each integration fixture a distinct IP (`src/tests/integration/support/requestContext.ts`).
- Settings are per tenant (`restaurant_settings_v2.restaurant_id`); snapshot/restore a tenant's rows around mutating integration tests (`src/tests/integration/support/baseline.ts`).
- E2E: `playwright.config.ts` splits global-state specs into `e2e-serial-global`; `npm run test:e2e:smoke` is a curated file list (`playwright.smoke.config.ts`), not `@smoke` grep. `global-setup.ts` skips seeding and logs when Supabase env is missing — specs then fail rather than being skipped.

## Agent skills

### Issue tracker

GitHub Issues via the `gh` CLI — one issue per ticket. `.scratch/` holds specs and working notes, not the live ticket state. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five roles. See `docs/agents/triage-labels.md`.

### Domain docs

When present: `GLOSSARY.md` + `docs/adr/`. See `docs/agents/domain.md`.

### Disabled skills
Do not load or invoke the following external skills in this repository:
`agent-reach`, `brandkit`, `btw`, `find-skills`, `video-edit`, `video-shotcraft`, `video-talkcraft`, `video-understand`.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
