# go4bite — Agent Rules

Multi-tenant restaurant SaaS: one codebase, one deployment, one shared Supabase database. Each restaurant is served at `/<slug>` (storefront), `/<slug>/admin` (owner dashboard), `/<slug>/rider` (rider surface). P1 tenant foundation, P2 order-graph tenancy and P3 rider memberships are implemented; P3's VC table is proven for every runnable suite (external license/Google actions are named in `GOAL.md`). P4+ is not started. Clone-per-restaurant is legacy, not the target architecture.

## Project Map

- `src/app/actions/` — Server Actions: mutations, auth, business logic. Tenant tables must go through `tenantDb`.
- `src/app/` — App Router: pages, API routes, webhooks
- `src/proxy.ts` — path-slug resolution, tenant header stamping, admin auth, rewrite
- `src/lib/tenant.ts`, `src/lib/tenantSlug.ts` — tenant resolution + header constants
- `src/lib/tenantDb.ts` — scoped Supabase gatekeeper for tenant tables (**isolation boundary**)
- `src/components/` — React UI (admin, checkout, tracking)
- `src/lib/` — infra glue (supabase, razorpay, distance, pricing, homeMenu)
- `src/types/` — shared/generated types
- `supabase/migrations/` — DB schema (**canonical data model**)
- `scripts/check-tenant-scoping.mjs` — tenant isolation static gate (R1-R3, R9)
- `src/tests/integration/tenancy/` — A-vs-B tenant isolation suite
- `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md` — authoritative architecture spec
- `docs/plans/2026-11-11-multi-tenant-saas-PLAN.md` — P1 execution plan (checkboxes historical)
- `docs/plans/2026-11-22-multi-tenant-saas-P2-PLAN.md` — P2 execution plan, VC table, red classification (Session 4 = acceptance correction)
- `docs/archive/` — historical/pre-SaaS docs (not current guidance)
- `.planning/` — historical reference only (read-only; `active/` is NOT current work)

## Current State (verified 2026-11-28)

- P1 implemented: M1-M3 (`20261111000000`-`20261111000002`), `tenant.ts`/`tenantSlug.ts`/`tenantDb.ts`, proxy slug rewrite, tenant-scoped menu read, `toggleCategoryActive`, tenant gate, A-vs-B suite. Commits `5b58072..7f509df`; targeted P1 tests 122/122; `verify:static` passes.
- P2 implemented and committed: M4 (`20261122000000_order_graph_tenancy.sql`) puts `restaurant_id NOT NULL` on 11 order-graph tables, with composite FKs, per-tenant idempotency + customer-phone uniques, and `create_order_with_items(p_restaurant_id, ...)`. `orderActions`, `adminActions`, `trackActions`, `ratingActions`, `offerActions`, `refundExecution`, `otpIssuer` and the admin order pages go through `tenantDb`; P2 entries are gone from the gate allowlist. Commits `b087a3f` (code/migration/gates) + `5b2dd36` (tests) + `79b24b6` (from-zero replay fix). A-vs-B: `tenancy/` 22/22 (`order-isolation` 11, `order-actions-isolation` 2, `refund-isolation` 2 + P1). Tier-3 re-run 2026-11-23: lint 0 errors, typecheck clean, `verify:static` PASS, build exit 0, unit **2818/2818** (325/325 files) with `LD_LIBRARY_PATH=/tmp/opencode/pg-libs`, including the from-zero migration replay. `bootstrapReplay` needs that env for libpq5/libicu60/libssl1.1 on this box; without it that file is the only red. Plan: `docs/plans/2026-11-22-multi-tenant-saas-P2-PLAN.md`. **VC-9 is MET for every runnable integration file** (Session 5).
- P3 implemented and committed: M5 (`20261123000000_rider_membership.sql`, `20261123000001_rider_tenant_rpcs.sql`) adds `rider_memberships` (one active per rider), `rider_join_codes` (HMAC-only, 10-min TTL, one live per tenant), tenant-keyed `rider_settlements`, `rider_locations.restaurant_id`, and tenant-aware `deliver_order`/`record_rider_location`/`settle_rider_week`/`join_batch`/`join_batch_held_pair`/redeem/disconnect/epoch RPCs. The rider JWT carries `sub/restaurant_id/tv/mtv` (one-time rider re-login on deploy). `riderActions.server`, `riderManagementActions`, `settlementActions`, `returnOtpActions`, the rider/order surfaces of `ownerActions`, `orderRoute`, `riderLocationWrite`, `riderPush`, `pushSubscriptionActions` and the apex location route go through `tenantDb`; P3 entries are gone from the gate allowlist and R3 is receiver-aware. Commits `9331ed1..ae6e7b5`; A-vs-B `tenancy/rider-isolation` 15/15 (membership exclusivity, join-code lifecycle, order actions/offers, location stamping, A+B batch refusal, independent settlements, disconnect/revocation, push filtering, identity-only rejection). Plan: `docs/plans/2026-11-23-multi-tenant-saas-P3-PLAN.md`. Rider pages remain at apex `/rider/*` until P6; join-code redemption requires the tenant path (`/<slug>/rider/*`).
- Integration sweep (P2, 2026-11-23): full suite exits 0 — **31/31 files, 97 passed / 0 failed / 37 skipped**; before remediation 18/31 files, 59 passed / 48 failed / 27 skipped. The 13 red files were root-caused, not excused: 7 Google-Routes-dependent suites stub `distanceActions` at the module boundary (DB/payment/lifecycle behavior is what they test); the live DB was reconciled non-destructively to repo canon (anon catalog SELECT + public read policies, deny side kept; 3-arg `deliver_order` and the 14-arg batch RPCs applied; anon EXECUTE revoked). Residual skips: 35 live-license tests (owner must supply `NEXT_PUBLIC_LICENSE_URL`, `NEXT_PUBLIC_LICENSE_ANON_KEY`, `CENTRAL_SUPABASE_SERVICE_ROLE_KEY`), 1 by-design RPC probe, 1 machine-gated Vertex test. Google Routes billing is still broken for **real checkout** (403 on `computeRoutes`); tests no longer depend on it. Do not describe the run as "134/134 green".
- Integration sweep (P3, 2026-11-28): full suite exits 0 — **26/26 runnable files (32 total, 6 env-gated skipped), 112 passed / 0 failed / 37 skipped**, including `tenancy/rider-isolation` 15/15. Task 16's baseline was 5 failed files / 8 failed tests, all P3 fixture drift, not product bugs. Residual skips unchanged: 35 live-license tests, 1 by-design RPC probe, 1 machine-gated Vertex test.
- Not started: P4 accounts/auth (M6-M7), P4.5 Petpooja POS (M12), P5 lockdown (M8-M9), P6 finish (M11/branding/E2E cutover).
- `docs/plans/2026-11-11-petpooja-pos-integration-PLAN.md` is **blocked** until P1-P4; do not start it earlier.
- P1 plan checkboxes are historical; P1 is proven by commits `5b58072..7f509df`, the 122 targeted P1 tests, and `verify:static`.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Dev server |
| `npm run build` | Prod build (includes typecheck) |
| `npm run lint` | ESLint only (does not typecheck) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test` | Vitest unit (~2,800 tests / ~9 min on 2 cores) |
| `npm run test:integration` | DB integration (test Supabase; nightly) |
| `npm run test:e2e:smoke` | Critical E2E (6 specs / 15 tests, ~5 min) |
| `npx playwright test` | Full E2E (97 tests / 33 files; nightly/pre-deploy) |
| `npm run verify:static` | Template + tenant-isolation static gates (R1-R3, R9; R4-R10 pending) |
| `npm run verify:build-secrets` | Build-secret scan (required in CI) |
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

## Tenant Rules (hard)

- Tenant identity comes only from the URL path (proxy-set `x-go4bite-tenant`) or the session. Never request body, query, or client-supplied header.
- All tenant-table reads/writes go through `tenantDb(tenantId)`. Raw `supabaseAdmin` is allowed only for files listed in `DEBT_ALLOWLIST`; each entry carries a REPORT §9 phase label and must be removed in the same change that converts the file.
- Never add a table to `TENANT_TABLES` until its migration and every call site are converted; otherwise gate R1/R2 fails.
- Do not add `NEXT_PUBLIC_RESTO_*` reads for tenant identity or tenant data. Target allowlist (REPORT §R5): the tenant module (`src/lib/tenant.ts` bridge, removed in P6) and `src/lib/razorpayCredentials.ts` (P4 removes the env resolver). Known legacy reads remain in `license.ts` (env-keyed license), `validation.ts` (coordinates), `manifest.ts`/`terms`/`privacy` (branding), and `paymentSettingsActions`/`restaurantProfileActions` (`getDeploymentTenantId`) — they are P4/P5/P6 debt: do not extend them, do not "fix" them outside their phase. R5 is not enforced yet (the gate covers R1-R3, R9). Per-tenant data lives in the `restaurants` row / `restaurant_settings_v2`, provisioned via `provision_tenant`.
- Migrations are restaurant-neutral. Per-tenant data goes through `provision_tenant`/onboarding, never `docs/archive/clone-config.sql` (legacy).
- Tenant-scoped cache/rate-limit/storage keys: `<key>:t:<tenant-id>`, storage paths `<tenant-id>/...`.
- `TEMPLATE-DRIFT` (unit test) still guards brand literals; tenant branding is DB-driven, not env-driven. `manifest.ts`, `terms` and `privacy` still read `NEXT_PUBLIC_RESTO_NAME/PHONE` until P6 — do not add new branding env reads.
- `provisionRestaurant` in `onboardingActions.ts` is legacy and must not be extended; onboarding is platform-operator-only (REPORT decision 7).
- Never claim RLS protects server actions: `supabaseAdmin` bypasses RLS. Isolation = `tenantDb` + static gate + A-vs-B tests.

## Safety Rules

- `.planning/` read-only (historical; current plans live in `docs/plans/`)
- `supabase/migrations/` — no destructive change without confirmation
- Approval required: `src/lib/razorpay.ts`, `src/lib/razorpayCredentials.ts`, `src/app/api/webhook/razorpay/**`, `src/app/actions/paymentSettingsActions.ts`, auth/session files (`src/lib/auth.ts`, `src/app/actions/authActions.ts`), `src/lib/supabaseAdmin.ts`, and tenant/auth logic in `src/proxy.ts`.
- No "fixed" claim without verification
- Never delete/move any file/dir without explicit user confirmation
- New billable external API call: first grep for existing call to same endpoint (+ recent commits) — reuse, widen field mask, or cache. Unavoidable? justify why reuse impossible.

## Verification (MANDATORY — tiered)

Proof, not claims. Run smallest tier that proves the change.

| Tier | When | Run This | Cost |
|------|------|----------|------|
| 1 — Targeted | Any code change | `npm run lint` + `npm run typecheck` + `npx vitest run <touched test files>` | seconds–1 min |
| 2 — Component | Logic/behavior change | Tier 1 + `npm run build` | ~3 min |
| 3 — Milestone | Batch pre-commit, post-merge, session end | `npm run lint && npm run typecheck && npm run verify:static && npm run test && npm run build` | ~7 min |
| 4 — Pre-deploy | Release / push main | `npm run verify:static && npm run verify:predeploy` (+ `npm run test:integration` if test DB configured) or `python .opencode/scripts/checklist.py` | ~30 min |

E2E: `npm run test:e2e:smoke` = 6 critical specs / 15 tests (~5 min) — cart, COD happy+cancel, blocked-order, owner-rider, Razorpay CSP — PR gate. Full `npx playwright test` = 97 tests / 33 files, nightly/pre-deploy; needs `e2e-serial-global` (shared DB state). Flake? Rerun single spec `--workers=1`.

Tier 3 deliberately excludes `npm run test:integration`. The last full run (2026-11-28, P3) exited 0 with **26/26 runnable files (32 total, 6 env-gated), 112 passed / 0 failed / 37 skipped**, including `tenancy/rider-isolation` 15/15. The 37 skips are 35 live-license tests (owner-supplied central-license env absent), 1 by-design RPC probe and 1 machine-gated Vertex test. P3 tier-3 (2026-11-28): lint 0 errors (9 pre-existing warnings), typecheck clean, `verify:static` PASS, unit **2874/2874 in 326/326 files** with `LD_LIBRARY_PATH=/tmp/opencode/pg-libs`, build exit 0.

**"Done" = tier above passed, no regressions. Skipping tiers silently = only sin; full suite not needed for a 5-line change.

## Fact Discipline (hard rule)

Any checkable claim — versions, CLIs, APIs, repos, prices, benchmarks, doc contents — verify with tool (Tavily, `gh`, `--version`, file read) BEFORE stating. Tag `[verified: <source/command>]`. Unverified → write `[unverified]`; never state as fact. Long sessions, compressed context, "I remember" = highest risk. GitHub/local → `gh`/file reads; open web → Tavily. Tool contradicts prior claim → correct explicitly next message.

## CI Gates

`.github/workflows/ci.yml` = enforcement:

- `quality` every PR/push — `npm ci`, lint, `verify:static`, `verify:build-secrets`, unit, build (placeholder env). Configure as a required check in branch protection; verify manually (`gh` returns 403 on this private repo).
- `smoke` PR when `vars.E2E_ENABLED=true` — dedicated test Supabase only, never prod. Also runs nightly/workflow_dispatch.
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
- No new env-based tenant resolution, unscoped `supabaseAdmin` tenant-table access, or singleton settings writes

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
