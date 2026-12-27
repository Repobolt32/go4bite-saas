# go4bite → Multi-Tenant SaaS: Final Report & Build Plan

**Date:** 2026-10-30  
**Status:** Exploration complete. No production code modified. This doc is the handoff artifact for the implementation session.  
**Repo snapshot analyzed:** `E:\desktop\go4bite\go4bite-code` (Next 16.3.8, React 19.2.4, supabase-js 2.101.1, ~120 migrations). Line numbers reflect the working tree at analysis time.  
**This is a NEW fork.** Existing clone deployments stay frozen on the current codebase. No compatibility mode, no data migration.

**Last updated:** 2026-12-26 — refreshed Current phase (P1–P4 merged as S1–S4; adoption tranche #135/#136–#151 in flight; P4.5/P5/P6 remain). Earlier 2026-11-11 — added §0.2 locked decisions (DB reset, Petpooja compatibility) and §G (Petpooja POS integration), M12, P4.5, plus §0.1 pre-flight corrections from the imported fork + live DB audit.

**How to use:** §0.1–§0.2 = pre-flight corrections and locked decisions (read first). §1–§3 = decisions and verified facts. §A–§F = the plan (file map, schema/migrations, tenant resolution, auth, tests, risks). §G = Petpooja POS integration addendum. Implementation starts at §9 build order. Do not reopen decisions in §1 without a strong reason.

---

## Current phase (updated 2026-12-26)

**P1–P4 are complete and merged.** P1 Foundation (M1–M3) landed with the common import through `85e9e30`; P2 Order graph, P3 Riders, and P4 Accounts & auth were built as slices **S1** (order path + cancellation, merged), **S2** (rider dispatch + cancellation stages 2/3, #45–#56 merged), and **S4** (accounts, tenant auth, platform provisioning, #100–#110 merged; S4 close-out 2026-12-13). The intervening **S3** WhatsApp order recovery is merged too; #81's real-phone staging recheck stays open until Meta credentials arrive. S4's live two-tenant suite passed 31/31 against the env-configured DB (`bgwzvaprkorvfzxdigpj`; see `docs/agents/s4-verification.md`).

**In flight — go4bite-code adoption tranche (spec #135):** 16 tickets #136–#151 adopt post-Dec-19 upstream updates in four workstreams — **D** GST invoice serial + bill/KOT print layout, **C** tenant-keyed address book, checkout, payment actions, and cancellation copy, **A** order-card header, unified owner cancellation, and Rapido Drop + QR panel, **B** rider base/return/peak pay frozen at placement and settlement snapshots. Baseline **#136** is PR #152 (`feat/port-2026-12-19-batch`, open, waiting on human merge); after it merges, work the frontier from #137 (D1). Note **B** overturns the S2-02 "customer fee = rider pay" coupling (ADR-0005) and must land before any P5/P6 work that touches payouts.

**Next frontier after adoption:** write the S5 slice spec — **P4.5 Petpooja POS** (local draft in `.scratch/petpooja-pos/spec.md` + `plan.md`, untracked; no GitHub tickets; out of scope of #135) or **P5 Lockdown** (M8–M9 RLS revokes, NOT NULL enforcement, env fallback removal, `usageActions`/reports/print scoping), owner's call. P4.5 before P5 is the cleaner order if POS is built; **P6 Finish** (M11 audit events, per-tenant manifest/SW/branding, gates R4–R10, E2E slug cutover, approval-gated M10 cleanup) comes last. S5–S6 have no tickets yet; `docs/agents/current-work.md` is the live tracker.

P1 evidence (history): P1 commits `5b58072..7f509df` (`20261111000000`-`20261111000002`); Wave 1+2 import commits `b0fbd99`, `b5b7dce`, `3043cbb` (`128` migrations replaying cleanly in embedded Postgres); `npm run db:types`, `npm run typecheck`, `npm run lint`, `npm run verify:static`, `npm run verify:scheduler`, `npm run build`, `npm run verify:build-secrets`, and `375/375` Vitest unit files (`3301/3301` tests) pass locally. (At P1 time live DB migrations, integration, and Playwright E2E were pending a throwaway Supabase instance; S4 later established the env-DB verification policy — see `docs/agents/s4-verification.md`.)

References in this document to `AGENTS.md`, `GOAL.md`, `todo.md`, and `docs/plans|specs|archive` are historical — those files were retired on 2026-11-30 and are recoverable from git history only. Current operating rules live in `CLAUDE.md`; open work lives in `.scratch/<feature>/issues/`.

## Traps

- `vercel.json` is now present (5 scheduled crons) and `npm run verify:scheduler` passes; keep B's and imported crons in sync when editing `vercel.json`.
- WhatsApp credentials/templates (`WHATSAPP_*`) remain deployment-level for now (outbox rows and `claim_whatsapp_outbox` are tenant-scoped); per-tenant WhatsApp credentials are P4+ debt.
- Pre-existing owner dashboard queries (`getOrdersForOwner`, `getConfirmedOrders`, `getWeeklyRiderPayouts`), `rider_settlements` (`(rider_id, week_start)` key), and `verifyAdminSession()` without a `restaurant_id` claim remain P2/P3/P4 scope (not yet tenant-keyed).
- `docs/central-license-plan-fields.sql` is still referenced by `scripts/check-clone-license.mjs`; the central license DB is being dropped (§10 Q1).
- `redirect-app/` is a legacy domain bridge; only tests and the clone skip-list reference it.
- `config/restaurant.ts` is still env-driven branding (a sanctioned `NEXT_PUBLIC_RESTO_*` consumer); DB branding lands in P6.
- Pre-SaaS root docs were deleted on 2026-11-30; do not recreate them (git history retains).
- Source-import runbooks were deleted on 2026-12-04; do not recreate them (git history retains).
- Petpooja POS is blocked until P1-P4; see `.scratch/petpooja-pos/spec.md` and `.scratch/petpooja-pos/plan.md`.

### Source import (retired)

- **Kept source remote:** `source` → `E:\desktop\go4bite\go4bite-code` (common work imported through `main` at `85e9e30`).
- **History linkage:** `git replace --graft 5342114 8cf7d80` was used only to stage Wave 1 and has been removed (`git for-each-ref refs/replace` is empty). Merge commits `b0fbd99` (parent2 `1f8bf31`) and `b5b7dce` (parent2 `85e9e30`) link the histories permanently.
- **Status:** the source-import automation, runbooks, and exclusions manifest were retired on 2026-12-04; do not recreate them (git history retains). Any future re-import from source A needs a fresh plan.

## 0. Situation

- Current product: clone-per-restaurant. One Next deployment + one Supabase project per restaurant; tenant identity = `NEXT_PUBLIC_RESTO_ID` env var.
- Goal: one single fork becomes a multi-tenant SaaS — one codebase, one deployment, one shared database. Each restaurant lives at `https://<domain>/<slug>`. Customer storefront, owner dashboard, and a universal rider app are all served from the same domain.
- The existing code is single-tenant by assumption, not just by configuration. Only 3 modules are tenant-correct; ~200 server-action queries and 14 tables are unscoped.

### 0.1 Pre-flight corrections (2026-11-10)

Implementation-reality corrections — they do not reopen the locked decisions:

1. **Repo snapshot drift.** The imported fork (`master` ddd6d9c) has 110 migrations. The analysis snapshot (`go4bite-code`) had 3 later single-tenant migrations (`20261101000001`, `20261101000002`, `20261106000000`). Line numbers may drift; verify while editing.
2. **The live DB is already SaaS-shaped, but its migrations are missing from the repo.** Project `bgwzvaprkorvfzxdigpj` has M1-M9/M11 broadly applied (30 `restaurant_id` columns, `restaurant_settings_v2`, tenant RPC signatures, anon zero grants) plus 44 test restaurants and 958 `@example.test` accounts. No tenant migration exists in `supabase/migrations/`. **Decision (2026-11-11): reset and rebuild.** Take a schema-only dump for reference, drop the test data, replay the repo migrations, then apply M1-M12. Do not use the live DB as the baseline; otherwise M1-M11 will collide with objects that already exist.
3. **Slug-aware navigation is missing from the plan.** §A1 says in-app links are relative; verified they are root-relative (`/checkout`, `/track`, `/admin/...`) and 13 `redirect()`/`router.push()` calls drop the slug under the rewrite model. Add a `tenantPath()` helper / tenant-aware `<Link>` before P1; E5 must cover client-side navigation, not just page loads.
4. **Live DB deviations to reconcile before starting M1-M12:** missing one-active `rider_memberships` partial index; `rider_join_codes` lacks `revoked_at`; no `orders.razorpay_payment_id` index; legacy 0-arg cron wrappers, global `increment_rider_settlement`, and a global rider active cap remain; `audit_events` uses simplified columns; `provision_tenant` signature differs from §D6. Fix the DB to the plan or amend the plan to the DB.

### 0.2 Decisions locked (2026-11-11)

1. **DB:** reset Supabase project `bgwzvaprkorvfzxdigpj` and rebuild from migrations; the live rows are disposable test data. Take a schema-only dump before the reset for design reference.
2. **Petpooja compatibility is required:** a custom website must work with Petpooja through the Online Ordering API V2.1.0. Each outlet supplies the four issued values (App Key, App Secret, Access Token, `restID`); the site implements menu mirroring, `save_order`, status/stock/store handling, mapping, and tenant isolation. This is a required integration path, not optional.
3. **Still open (not decided):** dual-mode vs Petpooja-only (Q6); payment owner (Q7); delivery owner (Q8); menu write-back (Q9); callback availability/enum (Q10); M10 timing.

## 1. Locked decisions

1. **Shared database.** `restaurant_id` on every restaurant-owned record. Not database-per-restaurant.
2. **Dashboard = the existing `/admin`.** Not a walk-in POS.
3. **Merchant-direct payments.** Each restaurant owns its Razorpay account; the platform never holds restaurant money. Industry check: the aggregator alternative (Razorpay Route, platform-held funds with split settlement — the Zomato/Swiggy model) was evaluated and rejected by this decision. Consequence: in SaaS mode the platform env-key fallbacks (`RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET`, `NEXT_PUBLIC_RAZORPAY_KEY_ID`) are DISABLED — a restaurant without configured keys cannot accept payments.
4. **Riders.** One global rider account + a membership record per restaurant (`rider_memberships`). One active restaurant per rider now (shared pool later). Restaurant generates a short-lived 6-digit join code; rider redeems it. Either side can disconnect. Removal blocked mid-delivery unless the delivery is reassigned. Settlements stay per restaurant.
5. **Path-based URLs (not subdomains).** Restaurant site at `https://<domain>/<slug>`; dashboard at `/<slug>/admin`; rider surface at `/<slug>/rider`. Pattern verified against Zomato (`zomato.com/hyderabad/faasos-gachibowli` → `/order`, `/menu`) and Swiggy (`swiggy.com/city/bangalore/tasty-home-food-koramangala-rest1373174`). One domain; no wildcard DNS/TLS. Slug is a new, separate `slug` column — distinct from the legacy license key `restaurants.restaurant_id`. Static Next.js segments (`/admin`, `/checkout`, …) always beat the dynamic slug segment, so routing collisions are impossible; a reserved-name list is kept as defense-in-depth.
6. **Tenant identity comes only from the URL path or the session** — never from request body, query, or a client-supplied header. The proxy strips any inbound `x-go4bite-tenant*` headers before reading anything.
7. **Onboarding is platform-operator-only.** Creates restaurant + owner login + settings + starter menu. Public self-signup stays closed. This REPLACES the existing `provisionRestaurant` action, which opens a Supabase client with caller-supplied `supabaseUrl`/`supabaseSecretKey` (arbitrary-DB-write primitive gated only by a dev setup token) — it must not survive into the SaaS fork.
8. **Isolation = one server-side gatekeeper + A-vs-B tests.** RLS stays deny-by-default for anon. Never claim RLS protects server actions: `src/lib/supabaseAdmin.ts` uses the service/master key, which bypasses RLS entirely (verified against Supabase community guidance; see §2).
9. **Customers are per-restaurant rows.** The same phone ordering at Restaurant A and Restaurant B creates two separate `customers` rows. Replace global `customers.phone UNIQUE` with `UNIQUE (restaurant_id, phone)` and fix the `upsert_customer_from_order` trigger accordingly. No cross-restaurant order history is shown anywhere.
10. **One owner login, many restaurants.** Account-based auth (`accounts`), token carries `restaurant_id`, UI has a restaurant switcher. Owner password change bumps both account- and membership-level epochs.
11. **Universal rider app.** One APK/Electron origin `https://<domain>` (`capacitor.config.ts` `server.url` = apex domain). Rider logs in at `/<slug>/rider/login`; the token scopes to that tenant; the rider works for one restaurant at a time. Background location POSTs move to the apex `/api/rider/location` (tenant comes from the rider JWT, not the URL).
12. **Webhooks.** Each restaurant's Razorpay dashboard points to `https://<domain>/<slug>/api/webhook/razorpay`. Tenant = path slug (after proxy resolution), verified against that tenant's webhook secret, then `order.restaurant_id` is asserted. A single shared webhook URL is NOT acceptable (tenant would have to be derived from the payload body — decision 6 forbids that). The Stripe-Connect style (one endpoint + per-event account id) applies only to aggregator platforms; Razorpay non-Route accounts do not expose per-event account ids, so per-restaurant webhook endpoints are the standard for the merchant-direct model.
13. **Secrets at rest.** Per-restaurant Razorpay `key_secret` and `webhook_secret` are encrypted at rest (AES-256-GCM; master key from `APP_ENCRYPTION_KEY` env), decrypted only on read.
14. **Audit log.** `audit_events` records every money/state-changing admin action (actor, tenant, entity, before/after). Safe admin workflows are a standard multi-tenant pillar.
15. **Cache keys are tenant-namespaced.** Every cache/rate-limit/localStorage/storage key carries the tenant id (`<key>:t:<slug>`, storage paths `<tenant-id>/…`). Enforced by a static gate, not just convention.
16. **Fresh fork.** No legacy mode, no `TENANCY_MODE` switch, no backported fixes to existing clones.
17. **POS integration is an adapter, not a schema (added 2026-11-10).** Petpooja (and any future POS) connects per tenant: for POS-backed tenants Petpooja is the menu/stock master, the website mirrors its menu with external IDs, orders push to the POS, and status returns by callback. Core tables stay vendor-neutral; credentials are per tenant and encrypted; all payload translation lives in `src/lib/pos/**`. See §G.

## 2. Industry verification summary

Verified by live web research on 2026-10-30 (Tavily). Sources: workos.com "A developer's guide to SaaS multi-tenant architecture"; pushulink.com slug-vs-subdomain multi-tenant article; docs.stripe.com/connect/webhooks; razorpay.com/route; dev.to "Row-Level Security in Supabase multi-tenant SaaS from day one"; qapractices.com multi-tenant architecture testing checklist; frugaltesting.com.

| Our call | Industry position | Verdict |
|---|---|---|
| Shared DB + `restaurant_id` | Pooled multi-tenancy is the default SaaS data architecture | Standard |
| Path-based URLs `/<slug>` | Both subdomain and explicit path are recognized tenant-context sources (WorkOS lists: subdomain, custom domain, explicit path, session claim). Subdomains are the more common B2B pattern; path is the aggregator-like UX pattern. "Do not make subdomains the default just because other SaaS use them" | Recognized variant |
| URL style creates isolation | It does not. Isolation = correct DB scoping, tenant-aware authorization, cache separation, safe admin workflows, audit logs | Our gatekeeper design is the correct boundary |
| Merchant-direct payments | Toast/Square/ChowNow model; Razorpay Route = aggregator (platform holds funds) | Standard for this business model |
| `supabaseAdmin` bypasses RLS → app-layer gatekeeper | "The service_role key bypasses RLS entirely" is a known footgun; app-layer scoping + RLS + direct SQL verification is the recommended stack | Standard; matches decision 8 |
| A-vs-B isolation test matrix | THE standard technique: replay the same object ID / cache key / storage path with two tenant identities and verify denial; test SQL, jobs, exports, queue, admin tools | Standard; matches §8 |
| Join codes, one-active rider rule | No industry counter-evidence found; product/business rules | Design assumption (acceptable) |
| RLS postgreSQL hardening (optional) | Strongest Postgres pattern: app DB role with `NOBYPASSRLS` + `current_setting('app.tenant_id')` policies, verified via `SET LOCAL role='authenticated'` SQL checks | Optional v2 hardening, not a v1 blocker |

## 3. What already exists (build on this, don't redo)

- **P1 tenant core:** `src/proxy.ts` (slug path extraction + header spoofing strip + `/<slug>/admin/login` redirect), `src/lib/tenant.ts` (`requireTenant`, `resolveTenantBySlug`, `resolveBridgeTenant`), `src/lib/tenantDb.ts` (`tenantDb(tenantId)` gatekeeper), `src/lib/tenantSlug.ts`, `scripts/check-tenant-scoping.mjs`, `20261111000000_tenant_registry.sql` (`restaurants` slug/status/timezone/currency + `provision_tenant` RPC), `20261111000001_restaurant_settings_v2.sql` (`restaurant_settings_v2`), `20261111000002_catalog_tenancy.sql`, `homeMenu.ts` (`loadHomeMenuForTenant` + per-tenant cache), and the A-vs-B tenancy integration suite (`src/tests/integration/tenancy/`).
- **Merged Wave 1 + Wave 2 schema & tenant adaptations (through `85e9e30` + `3043cbb`):**
  - `orders.restaurant_id` (nullable FK + index) stamped server-side in `create_order_with_items` via path-resolved `requireTenant()` with apex bridge fallback (`src/app/actions/orderActions.ts`, never from client payload), plus `order_items` post-placement `UPDATE`/direct `DELETE` immutability trigger (`guard_order_items_immutable` in `20261128000001_tenant_batch_and_item_guards.sql`).
  - `batches.restaurant_id` + cross-tenant combining guards in `ownerActions.ts` (`getBatchRecommendations`, `combineAndDispatch`, `getLostBatchAlerts`, `combineHeldPair`) and `join_batch` / `join_batch_held_pair` (`20261128000001_tenant_batch_and_item_guards.sql`).
  - Per-tenant `restaurant_settings_v2` reads/writes for `auto_reject_minutes`, `cancellation_fee`, and `min_order_amount` (`ownerActions.ts`, `src/lib/orderSettings.ts`, `20261111000006`, `20261111000100`, `20261122000000`).
  - Pickup-code replacement (`order_pickup_codes`, `dispatch_pickup_order`, `verify_pickup_code`, `record_pickup_code_failure`, `PickupCodePanel`; legacy `PickupOtpPanel` / `awaiting_pickup_otp` removed) with tenant-ownership checks in `ownerActions.ts`.
  - Delivery handover proof (`20261127000001_delivery_handover_proof.sql`, `src/lib/deliveryCode.ts`, `src/lib/sealedSecret.ts`) preserving `restaurant_id`.
  - Signed tracking links (`src/lib/trackingToken.ts`, `src/app/t/[token]/route.ts`) constructing request-host `/<slug>/t/<token>` links with `restaurant_id` claim + order validation.
  - Tenant-keyed owner TOTP & recovery codes + `auth_throttle` (`20261127000002_auth_hardening.sql`, `src/lib/authTenant.ts`, `src/lib/authThrottle.ts`, `src/lib/totpChallenge.ts`, `src/app/actions/authActions.ts`, `src/app/actions/totpActions.ts`).
  - WhatsApp confirmation outbox (`20261127000003_whatsapp_outbox.sql`, `src/lib/whatsappOutbox.ts`, `src/app/api/cron/whatsapp-outbox/route.ts`) with `whatsapp_outbox.restaurant_id` and `claim_whatsapp_outbox(..., p_restaurant_id)` filtering (credentials remain deployment-level).
  - Webhook event lifecycle & tenant-guarded replay (`20261101000001`, `20261122000001`, `src/lib/webhookReplay.ts`, `src/lib/webhookHandlers.ts`) and 5-cron `vercel.json` validated by `npm run verify:scheduler`.
- **Tenant-keyed billing & profile:** `restaurant_payment_settings` (`20261004010000`), `restaurant_profile` (`20261004020000`), `resolveRazorpayCredentials` mismatch rejection (`src/lib/razorpayCredentials.ts`), `paymentSettingsActions.ts`, and `restaurantProfileActions.ts`.
- **Generated DB types:** `src/types/database.types.ts` is regenerated from all 128 repo migrations via `npm run db:types` (`scripts/gen-db-types.mjs`); central-license plan columns (`plan_id`, `included_orders`, `overage_rate`) are no longer declared locally on `restaurants`.

---

## §A — File-by-file map of single-restaurant assumptions

### A1. Tenant identity is a build-time environment variable

| File:line | Assumption |
|---|---|
| `config/restaurant.ts:6-14` | Entire brand (`name/tagline/city/phone/hero`) from `NEXT_PUBLIC_RESTO_*`; imported by **client** components, so baked into the browser bundle. |
| `src/app/layout.tsx:12-18` | `<title>`/description from the singleton brand. |
| `src/app/manifest.ts:3,13` | PWA name/short_name from env; one manifest per build. |
| `src/app/terms/page.tsx:8-9`, `src/app/privacy/page.tsx:8-9` | Brand read at module scope. |
| `src/lib/validation.ts:29-48` | `getRestoCoordinates()` throws if `NEXT_PUBLIC_RESTO_LAT/LNG` missing. |
| `src/lib/restoLocation.ts:5-24` | Reads `app_settings` row `id='1'`, env fallback. |
| `src/lib/razorpayCredentials.ts:27-54` | `NEXT_PUBLIC_RESTO_ID` is THE tenant resolver. |
| `src/lib/razorpayCredentials.ts:88-93` | Hard-rejects any tenant that is not the deployment tenant — this line alone prevents a second restaurant. |
| `src/lib/razorpayCredentials.ts:107-126` | Platform env-key fallback — must be disabled in SaaS (decision 3). |
| `src/lib/homeMenu.ts:11,15,64-68` | Anon-client catalog reads (unscoped); `unstable_cache` keyed by one env ID. |
| `src/lib/license.ts:141-143` | Central license fetch keyed by env slug. |
| `next.config.ts:13-18,75-91,144-166` | Allowed origins, server-action origins, CSP/CORS from one deployment; `:32` `allowedDevOrigins` hardcodes a LAN IP (pre-existing template violation). |
| `capacitor.config.ts:5,8`; `electron/main.js:70,128,256` | Native shell app name + one server URL baked at build. |
| `src/app/actions/orderActions.ts:154,398,431,556` | Order tenant resolved from env; stamped into RPC payload. |
| `src/app/actions/paymentSettingsActions.ts:206-207,219` | Env key + env tenant. | 
| `src/app/actions/restaurantProfileActions.ts:164,363` | Profile tenant from env; also writes global `app_settings.id='1'` coords. |

No `sitemap.ts`, `robots.ts`, `not-found.tsx`, `error.tsx` exist; no `metadataBase`; all in-app links are relative (good for path-based).

### A2. Routing / proxy

| File:line | Assumption |
|---|---|
| `src/proxy.ts:44,64-83` | Only `/admin` inspected; no host/path tenant logic. |
| `src/proxy.ts:89-98` | Matcher `['/admin/:path*']` only. |
| `src/proxy.ts:50-60` | E2E bypass returns `next()` before any tenant logic. E2E mode may skip **auth** but must still resolve the tenant. |
| `src/lib/clientIp.ts` | Vercel/`TRUST_PROXY` trust rule — no longer relevant to tenant resolution (path-based needs no host trust), but kept for IP rate limiting. |

### A3. Server actions — every action that touches tenant data

Legend: **U** = unscoped query, **S** = singleton, **I** = mutation keyed only by id (cross-tenant IDOR once a second tenant exists).

| File | Auth | Queries (scoped) | Critical refs |
|---|---|---|---|
| `adminActions.ts` | `verifyAdminSession` on all exports (`:106,312,368,409,430,464,517,599,615,673,711,751,796,817,837,859,924,939`) | 25 (1) | U/I: `61,78,87,112,213,248,317,345,374,384,414,439,581,638,733,801,821,842,928,945`; S: `602,679,695,720,756,781`. Only `restaurant_profile` read at `184` scoped. |
| `orderActions.ts` | customer session + IP/phone rate limits; tenant via env | 18 (2) | U: `174,175,176,177,452,585,649,742,829,898,1068,1199,1224`; S: `176` (`restaurant_settings.id=1`), `177` (`app_settings.id='global'`). Outlet profile reads `164,1141` scoped. |
| `ownerActions.ts` | `verifyAdminSession` all exports (`:44,62,84,159,201,383,436,475,561,708,929,1048,1076,1272,1287`) | 41 (0) | U/I: `133,177,210,224,259,276,300,316,411,458,495,572,584,604,728,844,868,939,959,1053,1094,1212,1301,1334`; S: `50,70,107,1640,1659`. |
| `riderActions.server.ts` | `verifyRiderToken` all exports (`:38,72,91,144,170,208,234,257,333,509,545,629,744,849,879,915,946,1046,1090,1115`) | 21 (0) | U/I: `48,81,95,114,174,267,287,328,344,483,518,554,590,647,659,714,753,825,893,1030,1100,1145,1167`. `483` = FCFS cross-tenant order theft; `825` = `deliver_order` credits earnings with no tenant check. |
| `trackActions.ts` | customer session (orderIds capability) | 7 (1) | U: `152,186,225,267,342,396,406,462,485`. `267` enumerates any phone globally. |
| `settlementActions.ts` | admin + rider | 3 (0) | U: `78,96,112,150,159,198,213,232,251,268`; global in-flight map `${riderId}:${weekStart}`. |
| `offerActions.ts` | admin except `getActiveOffers` (public) | 9 (0) | U: `14,39,70,86,135,175,233,265`. `offers` has no tenant column. |
| `authActions.ts` | login entry | 4 (0) | S: `59` (`owner_credentials.id='owner'`); `129,169` global epoch bump; `178` global upsert. |
| `onboardingActions.ts` | `setupEnvAllowed()` + `SETUP_TOKEN` (dev only) — NOT an admin session | 10 (0) | `53,63,67,71,75,85,95,103,123`; caller-supplied `supabaseUrl`/`supabaseSecretKey` — must be replaced, not adapted. |
| `restaurantProfileActions.ts` | admin + public config | 6 (5) | `363` writes global `app_settings.id='1'`. Otherwise tenant-correct. |
| `paymentSettingsActions.ts` | admin + public config | 4 (3) | `206-207` env fallback; `219` env tenant. Otherwise correct. |
| `riderManagementActions.ts` | admin | 6 (0) | `15` global rider list; `62,79` global uniqueness; `95` insert without tenant; `144,179` IDOR. Riders are global identity → these become membership actions. |
| `ratingActions.ts` | customer/admin | 7 (0) | `59,107,138,144,168,174,213,223`. |
| `reportActions.ts` | admin | 2 (0) | `43,55` — revenue/payout aggregates over ALL tenants. |
| `printActions.ts` | admin | 2 (1) | `36` can print any tenant's order (PII). |
| `pushSubscriptionActions.ts` | rider | 3 (0 tenant) | `30,43,73` keyed by device token/rider only. Push delivery filters by active membership instead. |
| `distanceActions.ts` | none (public, billable) | 0 DB | `88,98` global Maps quota — one tenant can exhaust the budget; `168,257` single-resto origin. |
| `menuActions.ts` | none (public menu) | 2 (0) | `17,22` read the entire catalog. |
| `settingsActions.ts` | public read; admin write | 2 (0) | `25,63` `app_settings.id='global'` — one admin changes every tenant. |
| `usageActions.ts` | admin | 1 (0) | `51` counts all tenants' delivered orders against one plan. |
| `returnOtpActions.ts` | admin/rider | 5 (0) | `29,71,80,97,104` keyed by `order_id` only. |
| `menuImportActions.ts` | setup token | 0 DB | `23` global rate limit. |
| `licenseActions.ts` | none | 0 DB | `8` central license, env-scoped. SaaS: drop the central-license dependency (see §10 Q3). |

Only action files that are tenant-correct today: `paymentSettingsActions.ts`, most of `restaurantProfileActions.ts`, and the `restaurant_profile` reads listed above.

### A4. `src/lib` — shared infrastructure

| File:line | Assumption / leak |
|---|---|
| `src/lib/supabaseAdmin.ts:23-47` | One cached master-key client for the whole deployment; bypasses RLS. |
| `src/lib/supabase.ts:25-40` | One cached anon client; no tenant context. The anon client must NOT be used for tenant data after M8. |
| `src/lib/customerCache.ts:1` | `localStorage['resto_customer_v1']` — needs tenant prefix. |
| `src/lib/riderDashCache.ts:1` | `sessionStorage['rider_dash_cache']` — needs tenant prefix. |
| `src/lib/rateLimit.ts:2` | One in-memory `Map`; keys have no tenant prefix. |
| `src/lib/otpIssuer.ts:16,33,41` | OTP rows keyed by order; gains tenant via order FK — no change needed beyond tenant column on OTP tables. |
| `src/lib/riderPush.ts:67` | `push_subscriptions.select('*')` broadcasts to ALL riders; delivery must filter by tenant membership. |
| `src/lib/tripRouteCache.ts:7,34,53` | Coordinate-keyed caches; no tenant. |
| `src/lib/batchMatrix.ts:58` | `snapshotCache` keys `owner:recommendations`, `rider:<id>`; no tenant. |
| `src/lib/riderLocationWrite.ts:41,79,116` | Rider + orders by id only; `record_rider_location` unguarded. |
| `src/lib/refundExecution.ts:41,59,124,145` | Refund state machine keyed by order id only — add tenant predicate INSIDE this module, not just at the action layer. |
| `src/lib/webhookEventLedger.ts:22` | Ledger keyed by `event_id` alone → composite PK per tenant. |
| `src/lib/cronAuth.ts`, `cronHeartbeat.ts` | Global secret OK; heartbeat becomes `(name, restaurant_id)`. |
| `src/lib/plans.ts` | Static plan catalog; not tenant-aware (v2 concern). |

### A5. API routes and scheduled jobs

| Route | Auth | Tenant behavior today |
|---|---|---|
| `src/app/api/webhook/razorpay/route.ts:27` | HMAC `:49`, replay ledger `:73` | Resolves THE deployment tenant from env; cannot serve two restaurants. |
| `src/app/api/cron/recover-refunds/route.ts:12` | `CRON_SECRET` | Global scan of `requires_refund`; must become an active-tenant loop. |
| `src/app/api/cron/reconcile-payments/route.ts:52-56,86` | `CRON_SECRET` | Global 24h scan; per-row tenant client — partially ready. |
| `src/app/api/cron/complete-stuck-orders/route.ts:24` | `CRON_SECRET` | Global RPC; NOT scheduled in `vercel.json:6-15`. |
| `src/app/api/rider/location/route.ts:33-57` | rider Bearer JWT | Global rider id; no membership check; POSTs to a fixed native origin. |
| `src/app/api/health/route.ts`, `api/version/route.ts` | none | Correctly global. |

### A6. Database and RPCs — headline gaps

14+ tables have no `restaurant_id`; 4 singleton tables (`app_settings`, `restaurant_settings`, `owner_credentials`, `admin_session_state`); unique constraints that collide across tenants: `customers.phone`, `orders.idempotency_key`, `offers(type) WHERE active` (one active offer per type in the ENTIRE DB), `rider_settlements(rider_id,week_start)`, `riders.username/phone`, `push_subscriptions.token`, `webhook_events.event_id`, `dish_ratings(order_id,…)`; FK families needing tenant composites (`orders.rider_id→riders`, `orders.batch_id→batches`, `order_items`, `batches.rider_id`, `rider_settlements.rider_id`, `rider_offer_rejections`, `dish_ratings`, `order_pickup_otps`, `order_returns.restaurant_id` exists without FK, `payments`, `delivery_assignments`). RPCs needing explicit `p_restaurant_id` + tenant assertions: `create_order_with_items`, `join_batch`, `join_batch_held_pair` (read `app_settings.id=1` coords), `auto_reject_expired_orders` (reads `restaurant_settings.id=1`), `deliver_order`, `increment_rider_settlement`, `settle_rider_week`, `record_rider_location`, `enforce_rider_active_cap` trigger (counts orders globally), `upsert_customer_from_order`, `claim_webhook_event`, `force_close_stale_returns`, `auto_complete_stuck_orders`, `bump_admin_session_version`. Full target schema in §B1.

RLS today: anon-readable `USING(true)` on categories, menu_items, addon_groups, addon_items, items, variations, attributes, taxes, restaurants, app_settings, restaurant_settings, offers(active) — `20260909000000_consolidated_rls_lockdown.sql:70-154`. `homeMenu.ts` depends on the anon client — move server-side BEFORE revoking (M8 ordering).

### A7. UI, PWA, native

| File:line | Assumption |
|---|---|
| `src/components/Header.tsx:23`, `Hero.tsx:83-96`, `CheckoutForm.tsx:28-29,166,764`, `InstallPrompt.tsx:121`, `LicenseLock.tsx:9-52`, `OrderTracker.tsx:553-563` | Brand from the singleton config imported into client components → replaced by a server-rendered `TenantProvider`. |
| `src/app/admin/layout.tsx:409,448` | Hardcoded `Goodrest` logo / `Resto Administrator` (template violation, fix while rewiring). Sidebar `:357-367` has no tenant switcher. |
| `capacitor.config.ts:5,8`; `src/hooks/useBackgroundLocation.ts:297-314` | One native origin per build; universal app keeps ONE origin (apex) — location route unchanged. |

### A8. Tooling/tests

`scripts/check-static-gates.mjs` (134 lines): line-walk + `stripComments` + regex gates; no AST. `TEMPLATE-DRIFT` lives in `src/tests/unit/template-drift.test.ts:79`, not in the static gate. Unit: ~340 files; 70 action tests mock `@/lib/supabaseAdmin` with `vi.hoisted` + `vi.mock` (e.g. `src/tests/unit/actions/orderActions.test.ts:4-41`); only `orderActions.test.ts:167` asserts a tenant filter. E2E: `playwright.config.ts:101-108` E2E_MODE/E2E_ALLOWED flags; smoke config 6 specs workers:1; serial-global specs mutate shared settings (`failure-path-sweep.spec.ts:171,198`, `discount-offer.spec.ts:11`); riders created via service-role inserts; no Host/header tricks used today. Integration: 26 files, `describe.skipIf(isDBConfigured)`, `fileParallelism:false`; coords `24.79/85.01` hardcoded in `src/tests/setup.ts:25` and many files; inline seed helpers (`seedOrder`/`baseOrder`/`makeOrder`), no shared `createTestOrder`. E2E seed: `src/tests/e2e/e2eMenuSeed.ts:8`.

---

## §B — Target schema & migration order

### B0. Two rules that shape every migration

1. The SaaS database is NEW — no data migration. But every migration stays replay-safe on an existing clone: `ADD COLUMN IF NOT EXISTS`, guarded backfills, `NOT NULL` flips only inside `DO $$ … count(*) = 0 … $$` guards. Never bake a tenant id/name/coordinate/slug into a migration (AGENTS.md template rules).
2. Tables with singleton PKs (`restaurant_settings`, `admin_session_state`, `owner_credentials`) are not ALTERed in place. Create the target table, switch code, drop legacy later — behind explicit approval.

### B1. Target schema

**Tenant registry — `restaurants`**

| Change | Detail |
|---|---|
| Add `slug TEXT` | Public URL label; lowercase `^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$`; validated against the reserved list in code. |
| Add `status TEXT NOT NULL DEFAULT 'active'` | `CHECK (status IN ('active','suspended','closed'))` — platform kill switch. |
| Add `timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata'` | Order hours, reports, cron windows. |
| Add `currency TEXT NOT NULL DEFAULT 'INR'` | Payment/amount display. |
| Add `custom_domain TEXT` (nullable, unique when non-null) | Future door only — NOT used in v1. Keeps AGENTS.md's "keep doors open" rule. |
| Unique index | `CREATE UNIQUE INDEX restaurants_slug_key ON restaurants (lower(slug));` |
| Use `latitude/longitude` | Already on the table (`00000000000000_baseline.sql:22-23`) — becomes the per-tenant origin; `app_settings.id='1'` coords die. |

**Settings — new `restaurant_settings_v2`** (rename later or adopt name directly in fresh fork): `restaurant_id UUID PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE`; `delivery_enabled BOOL NOT NULL DEFAULT true`; `max_delivery_radius NUMERIC NOT NULL DEFAULT 7`; `prep_time_minutes INT NOT NULL DEFAULT 20`; `auto_reject_minutes INT NOT NULL DEFAULT 5`; `min_order_amount NUMERIC NOT NULL DEFAULT 0`; `open_time TIME`; `close_time TIME`; `rating_display_threshold INT NOT NULL DEFAULT 3`. `app_settings` becomes platform defaults only; its `id='global'`/`id='1'` rows die after cutover.

**Catalog:** add `restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE` to `categories`, `menu_items`, `items`, `variations`, `addon_items`, `attributes`; index `(restaurant_id, display_order)` / `(restaurant_id, is_available)`; `addon_items` composite FK → `addon_groups(restaurant_id,id)`; `addon_groups`/`taxes` already have nullable `restaurant_id` → add indexes + NOT NULL at M9. `offers`: add `restaurant_id`; REPLACE `offers_one_active_per_type_key ON (type) WHERE active` (`20260917030000:11`) with `(restaurant_id, type) WHERE active`.

**Order graph (M4):** `order_items`, `payments`, `delivery_assignments`, `batches` (add `UNIQUE (id, restaurant_id)` so `orders (batch_id, restaurant_id)` can be a composite FK), `order_returns` (FK for the existing bare `restaurant_id`), `order_pickup_otps`, `order_return_otps`, `dish_ratings`, `rider_offer_rejections` — all gain `restaurant_id` + FK + index; composite FK via orders. `orders`: make existing `restaurant_id` NOT NULL with `ON DELETE RESTRICT`; indexes `(restaurant_id, created_at DESC)`, `(restaurant_id, order_status)`, `(restaurant_id, rider_id)`, plus `(razorpay_payment_id)` for webhook lookup. Idempotency: drop `orders_idempotency_key_key`; add `CREATE UNIQUE INDEX orders_restaurant_idempotency ON orders (restaurant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;`. `customers`: add `restaurant_id`; drop global phone unique; `UNIQUE (restaurant_id, phone)`; update `upsert_customer_from_order` trigger to `(restaurant_id, phone)` (decision 9).

**Riders (M5):** `riders` stays GLOBAL identity — no `restaurant_id`, keeps `phone UNIQUE`/`username UNIQUE`/`token_version`. New `rider_memberships`: `id UUID PK`; `rider_id` FK cascade; `restaurant_id` FK cascade; `status CHECK ('active','disconnected')`; `token_version INT DEFAULT 0` (membership epoch); `joined_at`; `ended_at`; `UNIQUE (rider_id, restaurant_id)`; partial unique `CREATE UNIQUE INDEX rider_one_active_membership ON rider_memberships (rider_id) WHERE status='active';`. New `rider_join_codes`: `id UUID PK`; `restaurant_id` FK; `code_hash TEXT NOT NULL` (HMAC, not plaintext); `expires_at`; `consumed_at`; `revoked_at`; `created_by`; unique `(restaurant_id, code_hash)`; partial unique `(restaurant_id) WHERE consumed_at IS NULL AND revoked_at IS NULL` (one live code per tenant). `rider_settlements`: add `restaurant_id`; DROP `UNIQUE (rider_id,week_start)`; add `UNIQUE (restaurant_id, rider_id, week_start)`. `rider_locations`: add `restaurant_id` + index. `push_subscriptions`: stays token-keyed; delivery filters by membership.

**Auth & platform (M6):** `accounts` (`id UUID PK`, `email TEXT NOT NULL`, unique `lower(email)`, `password_hash`, `token_version INT DEFAULT 0`, `status CHECK ('active','disabled')`); `restaurant_members` (PK `(restaurant_id, account_id)`, `role CHECK ('owner','staff')`, `status CHECK ('active','disabled')`, `token_version INT DEFAULT 0`); `platform_admins` (`account_id PK`, `token_version INT DEFAULT 0`). `owner_credentials` + `admin_session_state` become legacy (kept until M10, never read in SaaS mode). `owner_credentials` also loses its env-password fallback path in SaaS mode.

**Ledgers:** `webhook_events`: PK `(restaurant_id, event_id)` (replace `event_id TEXT PK`), index `(restaurant_id, received_at)`. `cron_heartbeats`: PK `(name, restaurant_id)` with `restaurant_id` nullable for global jobs. `restaurant_payment_settings`: unchanged shape, but `key_secret`/`webhook_secret` are stored ENCRYPTED (decision 13 — app-layer, no schema change).

**Audit (M11):** `audit_events` — `id UUID PK DEFAULT gen_random_uuid()`; `restaurant_id UUID NULL REFERENCES restaurants(id)` (NULL = platform-level); `actor_account_id UUID REFERENCES accounts(id)` NULL for system; `actor_role TEXT`; `action TEXT NOT NULL`; `entity TEXT NOT NULL`; `entity_id UUID`; `before_state JSONB`; `after_state JSONB`; `at TIMESTAMPTZ NOT NULL DEFAULT now()`; indexes `(restaurant_id, at DESC)`, `(actor_account_id, at DESC)`; purge > 180 d optional. RLS deny-all + service_role only.

**POS integration (M12, added 2026-11-10):** new tables `pos_integrations`, `pos_menu_map`, `pos_order_map`, `pos_events` — full shapes in §G3. No core tenant table gains vendor columns. Credentials are encrypted with `APP_ENCRYPTION_KEY`; all four tables are tenant-scoped (RLS deny-all + service_role only).

### B2. Migration sequence (small, reversible)

| # | Migration | Content | Reversible? | Acceptance |
|---|---|---|---|---|
| M1 | `*_tenant_registry.sql` | `restaurants.slug/status/timezone/currency` + `custom_domain` (future door) + unique slug index; `provision_tenant(...)` SECURITY DEFINER RPC (service_role only). | Yes (drop cols/index) | Empty DB provisions two tenants by slug; zero restaurant-neutral violations. |
| M2 | `*_restaurant_settings_v2.sql` | Create settings table per B1; `app_settings` untouched. | Yes (drop table) | Two tenants have independent settings rows; old table untouched. |
| M3 | `*_catalog_tenancy.sql` | Tenant columns + indexes on catalog tables; offers tenant column + unique-index swap. | Yes (columns nullable) | Two hosts serve two menus from one DB; second tenant can enable an active offer. |
| M4 | `*_order_graph_tenancy.sql` | Order-graph tenant columns + composite FK supports + `customers` tenant-unique + idempotency index swap. | Partly (index swap recreates old index if needed) | Same idempotency key in A and B creates two orders; batches cannot mix tenants. |
| M5 | `*_rider_membership.sql` | `rider_memberships`, `rider_join_codes`; settlement tenant re-key; `rider_locations.restaurant_id`. | Yes | Partial unique enforces one active restaurant; join-code redeem/expire/reuse tests pass. |
| M6 | `*_accounts_memberships.sql` | `accounts`, `restaurant_members`, `platform_admins`; `provision_tenant` extended to create owner account + membership + settings + starter menu in ONE transaction. | Yes | Platform operator provisions tenant + owner login in one call; no caller-supplied DB credentials anywhere. |
| M7 | `*_tenant_rpcs.sql` | Rewrite every RPC in A6 with explicit `p_restaurant_id`, ownership asserts, coords from `restaurants.latitude/longitude`; explicit `DROP FUNCTION` of old overloads. | Hard (bodies); keep old signatures until code cutover | RPCs reject cross-tenant ids; no singleton reads remain. |
| M8 | `*_rls_lockdown.sql` | Revoke anon SELECT on catalog/restaurants/app_settings/restaurant_settings/offers; deny-all + service_role for new tables; storage policies tenant-prefixed. Prereq: `homeMenu.ts` already moved server-side. | Yes (re-grant) | Anon key returns 0 rows on every tenant table. |
| M9 | `*_enforce_tenant_not_null.sql` | Guarded SET NOT NULL on all tenant columns; drop old global uniques; add composite FKs; `orders.razorpay_payment_id` index; `addon_groups`/`taxes` NOT NULL. | Hard — backup first | Constraint violations = 0 on fresh DB; A-vs-B suite green. |
| M10 | `*_drop_legacy_singletons.sql` | Drop `app_settings.id='1'`, `restaurant_settings.id` singleton, `owner_credentials`, `admin_session_state` — APPROVAL-GATED. | No | Code no longer references them; SaaS running clean. |
| M11 | `*_audit_events.sql` | `audit_events` per B1. | Yes | Money/state-changing admin actions write rows. |
| M12 | `*_pos_integration.sql` | `pos_integrations`, `pos_menu_map`, `pos_order_map`, `pos_events` per §G3; RLS deny-all + service_role only; per-tenant encrypted credentials. | Yes (drop tables) | Two tenants connect distinct restIDs; menu sync/mapping works; order push is idempotent; callback replay is safe. |

Sequencing rule: M1–M6 are additive and safe. M7–M9 are the cutover. **Do not onboard tenant #2 until M9 + the static gate + the A-vs-B suite are green.** A POS-backed tenant additionally needs its pilot (§G) callback/reconciliation green before onboarding more POS restaurants.

---

## §C — Tenant resolution design (path-based)

### C0. URL map

| URL | Surface |
|---|---|
| `https://<domain>/<slug>` | Customer storefront (menu) |
| `/<slug>/checkout`, `/<slug>/checkout/success` | Customer checkout |
| `/<slug>/track/[phone]`, `/<slug>/track/order/[id]` | Customer tracking |
| `/<slug>/admin/*` | Owner dashboard (login at `/<slug>/admin/login`) |
| `/<slug>/rider`, `/<slug>/rider/login`, `/<slug>/rider/dashboard` | Rider (web/PWA) |
| `/<slug>/manifest.webmanifest` | Per-tenant PWA manifest |
| `/api/webhook/razorpay` (reached via `/<slug>/api/…`) | Per-tenant Razorpay webhook |
| `/<slug>/api/pos/petpooja/{menu,order-status,stock,store}` | Petpooja partner callbacks (tenant = path slug; `restID` asserted) |
| `/api/rider/location` (apex) | Native rider background location (tenant from JWT) |
| `/api/cron/*`, `/api/health`, `/api/version` (apex) | Global |
| `/` | Platform landing (placeholder in v1) |

### C1. Tenant source of truth per surface

| Surface | Tenant source | Failure |
|---|---|---|
| Customer pages / RSC | Path slug → proxy resolve + DB lookup | 404 |
| Client components | Tenant config passed from server layout | Build-time env forbidden |
| Server actions | `requireTenant()` + JWT `restaurant_id` assert | Reject |
| Admin pages | `requireTenantAdmin()` | Redirect `/<slug>/admin/login` |
| `/api/rider/location` | Rider JWT `restaurant_id` + active `rider_memberships` | 401 |
| Razorpay webhook | Path slug (via proxy) + per-tenant secret + `order.restaurant_id` assert | 400/503 |
| Petpooja callbacks | Path slug → tenant + `pos_integrations` lookup + `restID`/order-mapping assert; every event ledgered | 400/404, no state change |
| Cron | Loop over `restaurants WHERE status='active'` | Per-tenant heartbeat |
| Health/version | None | — |

### C2. `src/proxy.ts` algorithm (pinned)

```ts
const TENANT_HEADER = 'x-go4bite-tenant'
export const RESERVED_SLUGS = new Set([
  'admin','checkout','track','rider','api','setup',
  'privacy','terms','manifest.webmanifest','favicon.ico',
  '_next','assets','static','cdn','status','docs',
])
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/
```

1. Clone headers; DELETE any inbound `x-go4bite-tenant`, `x-go4bite-tenant-id`, `x-restaurant-id` before reading anything.
2. Read the FIRST path segment of `request.nextUrl.pathname`. No host parsing, no `x-forwarded-host` trust, no wildcard DNS.
3. Segment missing or in `RESERVED_SLUGS` → passthrough (apex routes; cron/health/version unaffected). Forged tenant headers are still stripped.
4. Else validate `SLUG_RE`; canonicalize; set `x-go4bite-tenant` = slug.
5. `NextResponse.rewrite(url, { request: { headers } })` where `url` = pathname with the slug segment stripped, query preserved. Static route directories keep working unchanged; new Next.js routing precedence means a request to `/checkout` (static) can never be shadowed by `[slug]='checkout'` — the reserved list remains defense-in-depth for redirects/analytics/asset paths.
6. Admin auth logic (existing `src/proxy.ts:44-83`, `__Host-admin_session` verify) runs AFTER tenant resolution; redirects preserve the slug: `new URL('/<slug>/admin/login', request.url)`.
7. Matcher: `['/((?!_next/static|_next/image|favicon.ico|assets/).*)']` — only true static assets excluded. (`/api/cron/*`, `/api/health`, `/api/version` are apex: first segment `api` is reserved → passthrough.)
8. E2E bypass (`src/proxy.ts:50-60`): may skip JWT verification, but MUST still resolve and set the tenant header.
9. Dev path-fallback: allow the apex host with `ALLOW_PATH_TENANCY=true` + a dev header selector? NO — decision: local dev uses real slugs in the URL too (`http://localhost:3000/resto-a`). No alternate mechanism; one code path everywhere.

### C3. `src/lib/tenant.ts` (new server-only module)

```ts
export interface Tenant { id: string; slug: string; name: string; status: 'active'|'suspended'|'closed'; timezone: string; currency: string; }
export function getTenantSlugFromHeaders(): string | null
export async function resolveTenantBySlug(slug: string): Promise<Tenant | null>   // 60 s cache, tag `tenant:<slug>`
export const requireTenant: () => Promise<Tenant>          // React cache() per request; throws TenantResolutionError
export const requireTenantId: () => Promise<string>
export async function assertTenantMatchesSession(tenantId: string, sessionTenantId: unknown): Promise<void>
```

- Pages convert `TenantResolutionError` → `notFound()`; actions → `{ success:false, error:'Unknown restaurant' }`. Suspended tenants behave like unknown ones at the storefront.
- `requireTenant` is THE entry for every tenant-scoped surface; `getDeploymentTenantId()` / `NEXT_PUBLIC_RESTO_ID` resolvers are deleted (fresh fork).

### C4. The gatekeeper: `src/lib/tenantDb.ts`

A scoped Supabase wrapper so the safe path is the easy path:

```ts
export interface TenantDb { ... }
export function tenantDb(tenantId: string): TenantDb
```

| Method | Behavior |
|---|---|
| `select(table, cols)` | `.from(t).select(cols).eq('restaurant_id', tenantId)` |
| `selectById(table, id, cols)` | above + `.eq('id', id)` |
| `insert(table, rows)` | injects `restaurant_id: tenantId` into every row; throws if a row already carries a different `restaurant_id` |
| `update(table, patch)` | `.update(patch).eq('restaurant_id', tenantId)` — caller pins `.eq('id', …)` additionally |
| `delete(table)` | `.delete().eq('restaurant_id', tenantId)` |
| `rpc(name, args)` | injects `p_restaurant_id` for every tenant RPC; throws if the RPC is not in the tenant set or the explicit allowlist |

`TENANT_TABLES` (enforced): orders, order_items, payments, delivery_assignments, batches, categories, menu_items, items, variations, addon_items, addon_groups, attributes, taxes, offers, dish_ratings, order_returns, order_pickup_otps, order_return_otps, rider_settlements, rider_locations, rider_offer_rejections, customers, restaurant_profile, restaurant_settings(v2), rider_memberships, rider_join_codes, audit_events. NOT tenant-scoped (global identity/platform): `accounts`, `riders`, `platform_admins`, `restaurants` (registry reads), `webhook_events` (via composite RPC), `cron_heartbeats`, `push_subscriptions` (filtered by membership at delivery time).

Cross-tenant reads use plain `supabaseAdmin` ONLY from the static-gate allowlist: platform admin surface, cron fan-out, webhook order lookup by `razorpay_order_id`, license/plan reads if retained, provider credentials decryption. Everything else caught by the gate (§8 E4).

### C5. Per-surface rules

- **Server components:** root layout calls `requireTenant()` → renders `TenantProvider` (`name, tagline, phone, city, heroImage, logo, themeColor`) → replaces `config/restaurant.ts` imports in client components. `generateMetadata` + `src/app/manifest.ts` (made dynamic via `headers()`; set `dynamic = 'force-dynamic'`) use the tenant. All `NEXT_PUBLIC_RESTO_*` brand reads at module scope (`terms/privacy`, admin layout branding) are replaced.
- **Server actions:** first statement `const { tenantId } = await requireTenant()` (+ admin verify + `assertTenantMatchesSession(tenantId, token.restaurant_id)`); all queries via `tenantDb(tenantId)`; `revalidatePath('/')`/`'/admin/menu'` calls become `revalidateTag('tenant:' + tenantId)` (path-global revalidation would purge every tenant).
- **Caches & storage (decision 15):** every key carries the tenant — `rateLimit('<action>:t:' + slug + …)`, `snapshotCache('t:' + slug)`, `tripCache/legCache('t:' + slug)`, `homeMenu` unstable_cache key, `customerCache`/`riderDashCache` key prefixes, storage paths `dish-images/<tenant-id>/...` + storage RLS policies.
- **Payments:** `resolveRazorpayCredentials` drops the env fallback and the deployment-tenant gate; loads + DECRYPTS the tenant's `restaurant_payment_settings` row (decision 13); `getPublicPaymentConfig` publishes only the tenant's own key id.
- **Razorpay webhook:** Razorpay posts to `https://<domain>/<slug>/api/webhook/razorpay` → proxy strips slug → existing route handler reads `x-go4bite-tenant`, loads that tenant's webhook secret (decrypt), verifies HMAC, then asserts `order.restaurant_id === tenant.id` before any state change. Ledger replay claim uses the composite key. Onboarding writes the webhook URL to the tenant's Razorpay dashboard as a provisioning step.
- **POS integration (Petpooja, §G):** POS-backed tenants mirror the Petpooja menu (external IDs mapped), push orders via `save_order`, and receive status through `/<slug>/api/pos/petpooja/*` callbacks. Menu edits are disabled for those tenants; checkout is blocked when a cart line has no POS mapping; a reconciliation poll covers missed callbacks. All vendor payloads stay inside `src/lib/pos/**`.
- **Cron:** keep 3 endpoint URLs; each iterates active tenants (bounded page size, concurrency cap). `reconcile-payments` per-row tenant client already exists — keep; wrap the loop; per-tenant heartbeat rows. Schedule `complete-stuck-orders` in `vercel.json` while touching it.
- **Native rider app:** `capacitor.config.ts` `server.url = https://<domain>`; electron window title from the logged-in rider's tenant; `/api/rider/location` unchanged as apex + JWT tenant + membership check + velocity caps.
- **PWA:** SW scope `/<slug>/`; manifest per slug (see C5 server components); install prompt scoped per tenant.

---

## §D — Auth design

### D1. Identity model

```
accounts(id, email UNIQUE (lower), password_hash, token_version, status)
restaurant_members(restaurant_id, account_id, role owner|staff, status, token_version)  PK(restaurant_id, account_id)
platform_admins(account_id PK, token_version)
riders(id, phone UNIQUE, username UNIQUE, password_hash, token_version, is_active)        -- global
rider_memberships(rider_id, restaurant_id, status, token_version)                          -- one active per rider
```

Staff are additive (`role='staff'` today; permissions column later). This matches the prior analysis doc and keeps the established `token_version` revocation pattern.

### D2. JWT claims & cookies

| Role | Claims | Audience | Secret | Cookie | TTL |
|---|---|---|---|---|---|
| Owner/staff | `role:'admin', sub:account_id, restaurant_id, tv:membership.token_version` | `go4bite:admin` | `JWT_ADMIN_SECRET` / HKDF | `__Host-admin_session` (Secure, Strict, HttpOnly) | 24 h |
| Platform | `role:'platform', sub:account_id, tv:platform_admins.token_version` | `go4bite:platform` (new) | `JWT_PLATFORM_SECRET` | `__Host-platform_session` (location TBD, Q2) | 12 h |
| Rider | `role:'rider', sub:rider_id, restaurant_id, tv:rider.token_version, mtv:membership.token_version` | `go4bite:rider` | `JWT_RIDER_SECRET` | `rider_session` (Lax, HttpOnly, 7 d sliding) | 7 d |
| Customer | `role:'customer', restaurant_id, orderIds[], phone, phone_verified` | `go4bite:customer` | `JWT_CUSTOMER_SECRET` | `customer_session` (Lax, HttpOnly, 7 d) | 7 d |

`__Host-` prefixes are KEPT (they work fine on a single host and prevent subdomain cookie injection). Extend `src/lib/jwtSecrets.ts` with `platform`; keep `verifyRoleToken` (`src/lib/auth.ts:12-30`) as the shared verifier. All cookies stay host-only (no `Domain` attribute). Because all tenants share one origin, the `restaurant_id` claim + the path assertion below is the isolation boundary — NOT the cookie itself.

### D3. Verification flows

- **Owner/staff:** `requireTenant()` → verify token → `assertTenantMatchesSession(pathTenant, token.restaurant_id)` → load `restaurant_members(rid, sub)` → reject on missing / `status != 'active'` / `tv` mismatch → return `{ tenantId, accountId, role }`.
- **Platform:** verify with platform secret/audience; enforce its host/path home (Q2); never accept platform tokens on tenant surfaces.
- **Rider:** verify token → load `riders(is_active, token_version)` as today (`src/lib/auth.ts:129-137`) → load `rider_memberships(token.restaurant_id, rider_id)` → reject unless active + `mtv` match → return `{ riderId, tenantId }`.
- **Customer:** verify + assert path tenant == claim; keep the orderIds capability gate (`src/lib/customerSession.ts:8-15`) — orders from another tenant can simply never appear in `orderIds` because sessions are minted per tenant.
- Rule: a token minted on `/resto-a` cannot act on `/resto-b`, even though the cookies are technically visible domain-wide.

### D4. Revocation matrix

| Event | Effect |
|---|---|
| Owner logout | bump membership `token_version`; clear `__Host-admin_session` (mirrors `authActions.ts:125-135`) |
| Owner password change | bump membership AND account `token_version`; then update hash |
| Staff disabled | `status='disabled'` + membership epoch bump |
| Tenant suspended | `restaurants.status='suspended'` → resolver rejects; all sessions fail on next request |
| Rider logout / disconnect from tenant | bump `rider_memberships.token_version` only — NOT the global rider epoch (today's global bump at `riderActions.server.ts:174-177` would evict the rider from every tenant in the future) |
| Rider password reset | bump `riders.token_version` (all tenants) |
| Rider deactivated | `riders.is_active=false` (existing check already covers) |
| Platform logout | bump `platform_admins.token_version` |

### D5. Rider join-code flow (decision 4)

1. Owner `createRiderJoinCode()`: `crypto.randomInt(0, 1_000_000)`; HMAC-hash with a server secret; `expires_at = now() + 10 min`; revoke any previous live code; rate-limit per tenant. Code shown in the dashboard.
2. Rider `redeemRiderJoinCode(code)`: requires rider session; rate-limit 5 attempts / 10 min per rider and per tenant/IP; must be the current tenant's code; marks consumed; upserts `rider_memberships` active. The partial unique index enforces one active restaurant.
3. Disconnect (either side): reject while the rider holds any of that tenant's orders in `accepted/confirmed/preparing/ready/out_for_delivery` (reuse the status list from `riderActions.server.ts:344`) unless reassignment happens first; then `status='disconnected'`, `ended_at`, membership epoch bump.
4. Settlements continue per `(restaurant_id, rider_id, week)`.

### D6. Onboarding (decision 7)

Replace `provisionRestaurant` with a platform-operator-only server action calling `provision_tenant(p_slug, p_name, p_owner_email, p_owner_password_hash, p_settings, p_menu)`:
- single transaction: `restaurants` row + `restaurant_settings` row + `restaurant_profile` + owner `account` (if new) + `restaurant_members(role='owner')` + starter categories/menu_items + `restaurant_payment_settings` placeholder row;
- writes the tenant's Razorpay webhook URL (`https://<domain>/<slug>/api/webhook/razorpay`) into the provisioning checklist — the merchant pastes it into their Razorpay dashboard;
- NO `supabaseUrl`/`supabaseSecretKey` parameters of any kind.

### D7. POS callbacks and status reconciliation (Petpooja)

Callbacks are machine-to-machine, not user sessions. Resolve the tenant from the path (proxy), load `pos_integrations`, and assert the payload's `restID` plus the order mapping belong to that tenant before any write. Ledger every event in `pos_events` before processing (replay-safe), then translate the POS status into the local order state. The public V2.1.0 docs do not specify a callback signature — if Petpooja provides a shared token/header, store it per tenant and verify it; otherwise rely on path tenant + `restID` + order-mapping checks and rate-limit the endpoints. **Callback availability is unconfirmed** (Menuthere reports no status sync; Zopping uses crons): when callbacks are disabled, the order-status route is unused and §G5's poll/manual-status path is the source of truth. Credentials are decrypted only inside the adapter; never logged.

---

## Testing Decisions

Decisions apply to every ticket unless the ticket overrides them explicitly. §E below is the S1/S2 fixture matrix; this section is the standing contract.

### What makes a good test

- **Behaviour through public seams only.** A test drives a server action, a `tenantDb(tenantId)` read/write, an HTTP route, or a rendered component. It asserts returned values and persisted rows/payloads. Mock-call assertions (`toHaveBeenCalled`) are not proof on money, auth, refunds, order state, or tenant data.
- **Independent expectation.** Expected values come from the spec or a worked literal, never recomputed with the same helper the code under test uses.
- **Tenant identity is visible.** Every tenant-scoped integration test names its tenant through the proxy-set `x-go4bite-tenant` header (mocked `next/headers`) and, where isolation is the risk, includes a second tenant B that must not see or mutate tenant A's row.
- **Deterministic and self-cleaning.** Fake timers where time matters; unique TAG/phone/IP per fixture; cleanup in dependency order with a zero-rows assertion.
- **Lowest tier that catches the failure.** Push regression coverage to the cheapest tier capable of reproducing it.

### Standing seams and tiers

| Tier | Seam | How |
| --- | --- | --- |
| Unit | Pure modules (pricing, validation, rate limit, JWT, tenant resolution) and read modules | Vitest node project; no DB, no network |
| Unit (RTL) | Components, hooks | Vitest jsdom project, Testing Library |
| Server actions | `src/app/actions/**` | Unit: mock `tenantDb`/`supabaseAdmin` and `next/headers`; integration: real action + throwaway Supabase |
| Integration (DB/RLS) | `tenantDb`, RLS policies, RPC lockdown | `vitest.integration.config.ts` against env-configured throwaway Supabase; support helpers in `src/tests/integration/support/` (`env.ts`, `requestContext.ts`, `baseline.ts`); prior art: `rls/anon.test.ts`, `rls/rpc-lockdown.test.ts`, `tenancy/*.live.test.ts` |
| Migration replay | Schema, constraints, triggers, SQL invariants | Embedded Postgres via `src/tests/unit/migrations/support/embeddedPg.ts`, run by `npm run test:db`; new migration invariants must use this, not `readFileSync` + regex |
| E2E | App Router journeys jsdom cannot run | Playwright projects in `playwright.config.ts`; cleanup via `src/tests/e2e/support/fixtures.ts` (`resources` fixture + settings snapshot/restore); smoke list lives in `playwright.smoke.config.ts` |

### Rules

- **No silent skips.** Integration config asserts real env at load (`assertIntegrationEnv`) — a missing or placeholder env fails the run, it does not skip. DB-gated `describe.skipIf` is only allowed when the spec's ticket explicitly records the skip reason.
- **No new source-text migration tests.** `scripts/check-static-gates.mjs` enforces this with a grandfathered allowlist of pre-existing files.
- **No test-only production modules.** Test helpers live under `src/tests/` (or `src/tests/integration/support/`, `src/tests/e2e/support/`).
- **Every ticket names its tests.** The ticket's acceptance criteria list which tier(s) it adds or updates; money/auth/refund/order-state/orientation-sensitive tickets require integration coverage, not unit-only mocks.
- **Settings mutation is snapshotted per tenant.** Use `snapshotTenantSettings(tenantId)` / restore in `finally`; never assume global single-tenant rows as in the legacy suite.

---

## §E — Test plan

### E1. Two-tenant fixture

New `src/tests/fixtures/tenants.ts`:

```ts
export async function createTenantFixture(opts: { slug: string; name: string }): Promise<TenantFixture>
```

Creates: `restaurants` row (+ settings row), owner `account` + `restaurant_members`, one rider + active `rider_memberships`, two menu items with distinct prices. Returns `{ tenantId, slug, ownerAccountId, riderId, membershipId, categoryIds, menuItemIds }`. Cleanup deletes by `restaurant_id` in FK-safe order (`rider_offer_rejections → dish_ratings → order_returns → order_items → orders → batches → rider_settlements → rider_locations → rider_memberships → rider_join_codes → menu_items → categories → restaurant_settings → restaurant_profile → restaurant_payment_settings → restaurant_members → accounts → restaurants`) — never a bare `delete()`. Keep the existing TAG-prefix pattern for extra isolation.

### E2. A-vs-B isolation matrix (integration)

| # | Test | Assertion |
|---|---|---|
| 1 | Menu isolation | Host A returns only A items; B items absent |
| 2 | Admin order read | A admin `getAdminOrderById(B.order)` → null/forbidden |
| 3 | Admin order write | `updateOrderStatus(B.order)` from A → 0 rows changed |
| 4 | Refund/payment | A cannot flip B's `payment_status` or initiate a refund |
| 5 | Rider accept | A rider cannot accept a B order no matter the FCFS race |
| 6 | Batch join | `join_batch` rejects an A+B pair; batches never mix tenants |
| 7 | Settlement | A settlement excludes B orders; unique key per tenant |
| 8 | Webhook | B's secret rejects an A event; A event on B's path rejects; ledger per tenant |
| 9 | Idempotency | Same key in A and B → two orders |
| 10 | Offers | Both tenants can hold an active `discount_percent` simultaneously |
| 11 | Customers | Same phone at A and B → two rows; A cannot see B's history |
| 12 | Anon RLS | anon SELECT on menu_items/orders → 0 rows |
| 13 | Header spoof | forged `x-go4bite-tenant: B` sent to A's path still resolves A |
| 14 | Unknown/reserved slug | 404; no default tenant |
| 15 | Suspended tenant | 404/403 for customer and admin |
| 16 | Cookie/token replay | `/resto-a` admin token used on `/resto-b` action → rejected |
| 17 | Join code | expired / reused / wrong tenant rejected; one-active rule; mid-delivery disconnect blocked |
| 18 | Cron fan-out | only active tenants processed; per-tenant heartbeats |
| 19 | Cache replay (decision 15) | same cache/storage key replayed under A and B identities → no cross-tenant hit |
| 20 | Audit | money/state-changing admin actions write `audit_events` rows with correct tenant |
| 21 | POS credentials | Tenant A's `pos_integrations` row can never be used for B; restID/path mismatch rejected |
| 22 | POS menu mirror | Push Menu upserts only the tenant's mirror + mappings; unmapped items are hidden |
| 23 | POS order push | `save_order` uses A's credentials/restID only; idempotency by local order id; retry does not duplicate |
| 24 | POS callback | Status callback for B on A's path rejected; cross-tenant order update impossible |
| 25 | POS replay | Duplicate menu/status/stock events are ledgered once and do not double-apply |
| 26 | POS reconciliation | A missed callback is recovered by the poller and tracking catches up |
| 27 | POS checkout gate | A cart containing an unmapped item/add-on is blocked before order creation |
| 28 | POS stock/store | Stock toggle and store offline propagate to the storefront; other tenant unaffected |
| 29 | POS no-callback mode | Restaurant admin can set accepted/ready/delivered; customer tracking reflects it; tenant isolation holds |

### E3. Existing fixtures that must change

- Every `orders` insert: `src/tests/integration/db_integration.test.ts:70`, `billing_integration.test.ts:45`, `order-total-guard.test.ts:20`, all 5 `cod/*` files, `lifecycle-business-rules.test.ts:25,71`, `rls/anon.test.ts:69,91,103,125`, `tracking-pipeline-rpc.test.ts:25,30`, `vc1-reader-atomic.test.ts:32,51`, `bug064-dbclock.test.ts:22`, `join-offline-guard.test.ts:40`, `batch_held_pair_rpc.test.ts:40`, `delivery-proof-invariant.test.ts:50`, `settlement-atomic.test.ts:28`, `license/trial-lifecycle.drill.test.ts:101`.
- Rider inserts need matching `rider_memberships`: `settlement-atomic.test.ts:28`, `tracking-pipeline-rpc.test.ts:25`, `vc1-reader-atomic.test.ts:32`, `full-lifecycle.test.ts:89`, E2E `cod-happy-path.spec.ts:26`, `batch-posthoc-merge.spec.ts:96`.
- Singleton seeds/settings: `src/tests/setup.ts:25` (coords), E2E seed `e2eMenuSeed.ts:8`, `docs/clone-config.sql:8,24,31,39` (obsolete in the fork), serial-E2E settings mutations (`failure-path-sweep.spec.ts:171,198`, `discount-offer.spec.ts:11`).
- Unit mocks: ~70 `src/tests/unit/actions/*.test.ts` mock `@/lib/supabaseAdmin`; add `vi.mock('@/lib/tenant')` returning tenant A; update query-shape assertions to expect `.eq('restaurant_id', 'tenant-a')` chains. Do NOT add new regex-on-migration source tests (AGENTS.md forbids); put schema invariants in the static gate.
- E2E: admin session auth-bypass still allowed but tenant must resolve; add slug to every URL.

### E4. Static gate — new `scripts/check-tenant-scoping.mjs` (wire into `npm run verify:static`; reuse the existing walk/strip/check harness; 10-line window after each match)

| Rule | Forbids / requires |
|---|---|
| R1 | `supabaseAdmin.from('<tenant table>')` must be followed by `.eq('restaurant_id'`, `.in('restaurant_id'`, `.match({ restaurant_id:` or hit the allowlist |
| R2 | insert/upsert into a tenant table must include `restaurant_id` |
| R3 | tenant RPC calls must pass `p_restaurant_id` |
| R4 | `app_settings` `id='global'`/`id='1'` and `restaurant_settings` `id=1` forbidden (fresh fork: only settings-v2) |
| R5 | `NEXT_PUBLIC_RESTO_*` brand/product reads forbidden outside the tenant module + tests |
| R6 | cache/rate-limit/localStorage key constructions must embed the tenant id (`:t:` namespace rule) |
| R7 | `x-go4bite-tenant` may only be WRITTEN in `src/proxy.ts` and READ in `src/lib/tenant.ts` |
| R8 | storage paths must include the tenant id |
| R9 | `RESERVED_SLUGS` has exactly one definition (`src/lib/tenant.ts`); no second hardcoded list |
| R10 | POS payload field names/endpoints only inside `src/lib/pos/**`; core tables/actions use neutral names; `pos_*` access only via the adapter/tenant gatekeeper |

Allowlist: `src/lib/tenant.ts`, `src/lib/tenantDb.ts`, `src/lib/razorpayCredentials.ts`, `platform admin surface`, `src/app/api/cron/**`, webhook order lookup, license/plan reads. Keep the gate as the primary mechanism (fast, deterministic); an AST lint rule is an optional later upgrade.

### E5. E2E (path-based)

- All specs use real slug URLs `/resto-a/admin/orders` etc.
- Reserved-slug test: creating a restaurant named `admin`/`checkout`/… → rejected.
- Manifest test: `/resto-a/manifest.webmanifest` vs `/resto-b/` → different names.
- SW scope test: SW registered at `/resto-a/` never controls `/resto-b/` pages.
- PWA/cookie flows on one origin across two tenants.

### E6. CI

- `quality` gate unchanged (lint, `verify:static`, unit, build) + new tenant gate inside `verify:static`.
- `tenancy` integration job must FAIL if the DB is not configured (never silently skip) and run the A-vs-B matrix before tenant #2 goes live.
- Verification tiers per AGENTS.md: Tier 1 lint + touched vitest; Tier 2 + build; Tier 3 milestone `lint && verify:static && test && build`; release Tier 4 (`verify:static && verify:predeploy`, smoke E2E as PR gate).

---

## §F — Risks, resolved conflicts, open questions

### F1. Resolved decision conflicts (from exploration + review)

| # | Was a conflict | Resolution |
|---|---|---|
| 1 | Webhook vs "tenant only from path/session" | Per-restaurant webhook path (decision 12); Stripe-Connect shared-endpoint style applies only to aggregators. |
| 2 | Native rider app vs per-tenant deployment | Path model → ONE universal origin (decision 11). |
| 3 | "RLS deny-by-default" not currently true | M8 revokes anon reads after `homeMenu` moves server-side; decision 8 wording preserved. |
| 4 | `provisionRestaurant` arbitrary-DB-write | Replaced by platform-only RPC (D6). |
| 5 | Env Razorpay fallback would let platform hold money | Disabled in SaaS (decision 3). |
| 6 | Build-time branding vs one deployment | `TenantProvider` + dynamic manifest (C5). |
| 7 | Rider logout bumps global epoch | Membership-level epoch (D4). |

### F2. Live risks (ranked)

1. **A missed tenant filter is silent** — `supabaseAdmin` bypasses RLS; only the gatekeeper + static gate + A-vs-B suite protect ~200 call sites. Gate green before tenant #2.
2. **Cookie visibility domain-wide** — all tenants share one origin; the `restaurant_id` claim + path assertion is the true boundary. Any future surface that skips the assertion is a cross-tenant leak.
3. **Refund correctness** — `refundExecution.ts` state machine keyed by order id; tenant predicate goes INSIDE the module.
4. **Cron fan-out cost/blast radius** — bounded iterations, per-tenant clients, concurrency caps; schedule `complete-stuck-orders`.
5. **Rate limiting is per-process** — tenant-namespaced keys prevent one tenant starving another, but process-local scope remains (consider shared store later).
6. **SW/manifest scope across slugs** — tested explicitly (E5).
7. **Storage** — `dish-images` stays shared; paths tenant-prefixed + policies.
8. **Realtime** — tracking views were deliberately revoked; polling fallback stays; no anon realtime re-enable without tenant-filtered channels.
9. **Schema drift** — `database.types.ts` declares plan columns no migration creates (§3); regenerate after M1.
10. **Test volume** — ~2,650 unit tests, 70 action files, 26 integration files, 29 E2E specs; fixture updates alone are multi-day work. Budget it; never let isolation coverage become E2E-only.
11. **Razorpay webhook misconfiguration** — a wrong webhook URL in a tenant's dashboard silently stalls payment confirmation; provisioning checklist + per-tenant `payment.status` monitoring in cron covers it.
12. **POS status sync** — callbacks may be unavailable or missed (Menuthere reports no status sync; Zopping uses crons), so tracking can stall; reconciliation plus a manual status path is mandatory.
13. **POS feature parity** — add-on/tax/combo/discount coverage varies by Petpooja version and integration guide; confirm on staging and gate the website UI rather than silently dropping data.
14. **Menu master asymmetry** — Petpooja is the menu source; the website cannot offer its usual menu editor for POS tenants. Make that explicit in the admin UX or support tickets will follow.
15. **Vendor drift and access** — Petpooja API access is partner-issued and commercially gated (pricing/onboarding via Petpooja), and the API changes (V2.1.0 changelog is active). The adapter isolates the blast radius, but credentials/onboarding remain a business dependency.

### F3. Open questions (not blockers)

- **Q1 slug vs license key:** RESOLVED — separate `slug` column; `restaurants.restaurant_id` stays the legacy license key concept but the central license DB is expected to be dropped from the fork (decision 16 consequence; replace with local plan columns + tenant-scoped `usageActions`).
- **Q2 Where does the platform operator UI live?** Options: reserved path `/admin`-like surface (simplest, reuses the admin shell) vs separate domain later. Not a v1 blocker: platform onboarding can be a plain server action under the reserved surface first.
- **Q3 Plan/billing model** — manual for v1 (usage counts per tenant, `plan_expiry` local); aggregator-style metering is v2.
- **Q4 City segment`/<city>/<slug>`** like Zomato/Swiggy? Not now; slug-only fits one-city v1. `restaurants.timezone/city` fields keep the door open.
- **Q5 Optional RLS hardening (NOBYPASSRLS app role + `current_setting('app.tenant_id')`) + SQL-level RLS test suite** — v2.
- **Q6 POS mode:** dual-mode (native-menu tenants + Petpooja-backed tenants) or Petpooja-only? Dual-mode is recommended for the SaaS product; it changes only the admin menu UX.
- **Q7 Payment owner per POS tenant:** website collects (Razorpay) and marks the POS order paid, or the POS collects? Pick one per tenant; never both.
- **Q8 Delivery owner per POS tenant:** website riders (send rider data in `save_order`) or the POS/delivery partner owns delivery? Disable local assignment when the POS owns it.
- **Q9 Menu write-back:** the public V2.1.0 material documents Petpooja→integrator menu push/fetch, not website→POS menu upload. Confirm with Petpooja before promising menu editing for POS tenants.
- **Q10 POS order-status sync:** does the merchant's Petpooja plan/API expose the order-status callback? If not, who updates local status (restaurant admin vs website team), and what does the customer see while waiting?

---

## §G — POS integration (Petpooja) — added 2026-11-10

**Why this section:** the target market mostly runs Petpooja POS. The customer website must work with the restaurant's existing POS, not replace it. This is an **integration layer**, not a change to the multi-tenant core schema. Executable spec and verification criteria: `.scratch/petpooja-pos/spec.md`.

### G1. Research basis (verified 2026-11-10)

- **Official API docs — Petpooja Online Ordering APIs V2.1.0:** every call is `POST`; staging/production developer account is at `developerapi.petpooja.com`; credentials are issued by the Petpooja team. Surfaces: menu push/fetch, order push (`save_order`), order-status callback, item stock toggles, store status. Access to the API is gated (merchant account with API access enabled; treat pricing/onboarding as a commercial step). https://onlineorderingapisv210.docs.apiary.io/
- **Auth placement (from the API review; verify on staging):** menu/status calls send `app_key`/`app_secret`/`access_token` as headers; `save_order` sends them in the request body. No WebSocket surface — async updates are ordinary HTTP callbacks.
- **Official product page:** Petpooja also sells a hosted restaurant website + online-ordering widget; the menu is managed in the POS and orders land in the POS. https://www.petpooja.com/poss/restaurant-website
- **Third-party integration guides (practical flow):** the website platform asks for four values issued by Petpooja — App Key, App Secret, Access Token, Restaurant ID (`restID`) — then syncs menu, pushes orders, and receives status. Endpoint lists include menu sync, store status, and stock update; Deonde's guide additionally describes an authorization header/token generated on the website side and copied into Petpooja (confirm whether that is platform-specific). Sources: Deonde (`help.deonde.co/articles/how-to-connect-petpooja-pos-in-deonde`), Yelo (`help.jungleworks.com/yelo/faqs-yelo/petpooja-integration-2/`), Zopping (`zopping.com/developers/guides/integration-petpooja`), Menuthere (`menuthere.com/en/solutions/petpooja`).
- **Menu direction:** Petpooja pushes menu changes to an integrator-hosted endpoint, and integrators can fetch the mapped menu. The public V2.1.0 material does **not** document uploading a website menu into the POS. Treat Petpooja as the menu master for connected tenants.
- **Status-direction discrepancy (verified on vendor pages, 2026-11-10):** the Save Order schema includes `callback_url` and the API review describes status callbacks, but Menuthere's current FAQ says order status does **not** sync back from Petpooja, Zopping says status updates return via crons, and Yelo's 2022 FAQ says Petpooja updates do reflect back. Treat POS→website kitchen status as plan/integrator-dependent; make reconciliation + manual status the baseline and confirm callback availability on staging.
- **Not settled by public docs — confirm on staging with Petpooja:** whether order-status callbacks are enabled at all, exact callback status enum, callback auth/signature (if any), retry policy, rate limits, and current add-on/tax/combo/discount coverage. Older guides report add-on/tax gaps; current public descriptions list them as part of the menu payload. The changelog is active, so verify rather than assume.

### G2. Locked behavior

1. **POS-backed tenants are additive.** Petpooja tenants are POS-backed; whether native-menu tenants remain in the same product is Q6 (recommended: yes, dual-mode). Core tables are shared; only the menu source and order sink change.
2. **Menu master = Petpooja** for POS-backed tenants. The website mirrors the menu with external IDs. Admin menu editing is disabled (show sync status + mapping health instead).
3. **Orders:** the website creates the local order, then pushes to Petpooja. `save_order` carries `restID` and a `callback_url`. Petpooja holds the order Pending until the restaurant accepts/rejects; the website only sees that state if callbacks are enabled. The local order stores the Petpooja order id via `pos_order_map`.
4. **Status = reconciliation first, callback if available.** Do not assume Petpooja pushes kitchen status back: Menuthere reports no status sync, Zopping reconciles via crons, and the official Save Order schema only gives a `callback_url`. If callbacks are enabled, use them; otherwise poll for acceptance/order existence and let the restaurant set accepted/ready/delivered in the website admin. Tracking must never depend on a callback alone.
5. **Payments:** one owner per tenant. Either the website collects (Razorpay) and marks the POS order paid, or the POS collects. Never both. Confirm the accepted `collect_cash`/payment-mode semantics with Petpooja.
6. **Delivery:** the website may keep its own riders and send `rider_data` in `save_order`; if the POS/delivery partner owns delivery, disable local rider assignment for that tenant.
7. **Credentials:** per tenant, encrypted with `APP_ENCRYPTION_KEY`; no global env fallback; never logged.
8. **Adapter isolation:** all Petpooja field names and payloads live in `src/lib/pos/**`; core tables/actions use neutral names.

### G3. Schema (M12)

| Table | Purpose / key columns |
|---|---|
| `pos_integrations` | one row per tenant+provider: `restaurant_id`, `provider` (`petpooja`), `external_restaurant_id` (restID), encrypted `app_key`/`app_secret`/`access_token`, `status` (`connected/error/disabled`), `last_menu_sync_at`, `last_error`, timestamps. PK `(restaurant_id, provider)`; unique `(provider, external_restaurant_id)`. |
| `pos_menu_map` | external↔local IDs: `restaurant_id`, `provider`, `entity_type` (`category/item/variation/addon_group/addon_item`), `local_id` (nullable for POS-only rows), `external_id`, `raw JSONB`, `synced_at`. Unique `(restaurant_id, provider, entity_type, external_id)` and `(restaurant_id, provider, entity_type, local_id)` when `local_id` is not null. |
| `pos_order_map` | `restaurant_id`, `order_id`, `provider`, `external_order_id`, `client_order_id`, `push_status` (`pending/pushed/failed/cancelled`), `attempts`, `last_error`, timestamps. PK/unique `(restaurant_id, order_id)`. |
| `pos_events` | callback + Push Menu ledger: `restaurant_id`, `provider`, `event_type` (`push_menu/order_status/stock/store_status`), `external_event_id`, `payload JSONB`, `status`, `received_at`, `processed_at`. Unique `(restaurant_id, provider, event_type, external_event_id)` where the external id is not null; replay-safe. |

All four: `restaurant_id` NOT NULL FK, RLS deny-all + service_role only, tenant-gatekeeper access, cleanup by `restaurant_id` in fixtures. No changes to existing tenant tables.

### G4. Surfaces

| Path | Purpose |
|---|---|
| `/<slug>/api/pos/petpooja/menu` | Push Menu endpoint Petpooja calls on menu changes; tenant from path; assert `restID` matches; upsert mirror + mappings. |
| `/<slug>/api/pos/petpooja/order-status` | Optional: only if Petpooja enables status callbacks (verify on staging); assert tenant + client order id; update local status; ledger dedupe. |
| `/<slug>/api/pos/petpooja/stock` | Item/add-on in-stock toggles. |
| `/<slug>/api/pos/petpooja/store` | Store online/offline status and turn-on time where supplied. |

The proxy resolves the slug first. Each route rejects when `pos_integrations` is missing/disabled or `restID` does not match the tenant. If Petpooja supports a shared callback token/header, store it per tenant and verify it; otherwise rely on path tenant + `restID` + order-mapping checks and a replay ledger.

### G5. Flows

1. **Connect:** admin saves the 4 credentials → verify with a menu fetch → store encrypted → trigger a full menu sync → show mapping health. Never accept credentials whose `restID` is already bound to another tenant.
2. **Menu sync:** fetch / Push Menu payload → upsert POS entities into mirror tables → build `pos_menu_map` → expose only mapped + available items on the storefront. For POS tenants, unmapped local items are hidden.
3. **Checkout:** resolve every cart line to Petpooja IDs → create local order + items → push `save_order` (COD immediately; online-paid after payment confirmation — confirm policy) → store `pos_order_map` → show "sent to restaurant".
4. **Status:** if a callback exists, translate POS state → local state; otherwise poll for acceptance/order existence and let the restaurant set accepted/ready/delivered in the admin. Never regress a terminal state.
5. **Cancel/refund:** website cancellation calls the documented status endpoint (V2.1.0 supports sending cancel `-1`); refunds stay in the website's payment flow. If the POS rejects after payment, refund + notify.
6. **Reconcile:** cron loops POS-backed tenants, polls recent pending/unmapped orders and stale accepted orders, retries failed pushes with backoff, and alerts on repeated failures.

### G6. Website compatibility constraints (what actually changes)

1. Menu rows need external IDs — items, variations, add-on groups and add-ons, categories.
2. Cart validation must block checkout for any line without a POS mapping; revalidate price/availability before push.
3. Hide website features the POS payload cannot represent (confirm add-ons/taxes/combos/offers on staging first).
4. Order payload must express order type, customer, address, payment mode, charges/taxes, prep time, OTP, rider data, `callback_url`, `restID` (per the Save Order schema).
5. Keep one status-translation table (POS state → local state); do not scatter string comparisons through actions.
6. Admin UI for POS tenants: connection form, sync health, mapping errors, "menu managed in Petpooja" notice, no menu editing.
7. Totals: decide whether the website computes and asserts totals or accepts the POS result; store both if they can differ.

### G7. Tests

Add to E2: POS credential isolation; restID/path mismatch rejected; menu push idempotency; mapping completeness; `save_order` uses only tenant A credentials; callback replay; missed-callback reconciliation; no-callback mode (manual accepted/ready/delivered); unmapped item blocks checkout; cancel status; stock/store toggles; cross-tenant callback update impossible. Mock Petpooja with a local test server/fixtures — never call production from tests.

### G8. Open questions (confirm before build)

- Dual-mode vs Petpooja-only (affects the admin menu UI, not the core schema).
- Payment owner per POS tenant (website vs POS).
- Delivery/rider owner per POS tenant.
- Whether status callbacks are available at all; exact status enum, auth header/signature, retries, rate limits.
- Whether Petpooja supports website→POS menu/stock writes (public docs only show POS→integrator).

### G9. Sources

- Petpooja Online Ordering API V2.1.0 — https://onlineorderingapisv210.docs.apiary.io/
- Petpooja restaurant website product — https://www.petpooja.com/poss/restaurant-website
- Deonde Petpooja connection guide — https://help.deonde.co/articles/how-to-connect-petpooja-pos-in-deonde
- Yelo Petpooja integration guide — https://help.jungleworks.com/yelo/faqs-yelo/petpooja-integration-2/
- Zopping Petpooja connector — https://zopping.com/developers/guides/integration-petpooja
- Menuthere Petpooja online ordering — https://menuthere.com/en/solutions/petpooja
- Petpooja API review (auth placement, callbacks, no WebSocket) — https://github.com/api-evangelist/petpooja/blob/main/review.yml

## §9. Build order

| Phase | Content |
|---|---|
| **P1 Foundation** | M1–M3; `src/lib/tenant.ts` + `tenantDb.ts`; move `homeMenu` server-side; route the storefront (menu) and one admin menu mutation through the gate; static gate R1–R3; A-vs-B menu/offer tests. |
| **P2 Order graph** | M4 + tenant-scoped order actions (checkout, tracking, idempotency index swap, RPC rewrites for order creation); order A-vs-B tests. |
| **P3 Riders** | M5; rider flows scoped by membership (`acceptOrder`, `deliver_order`, locations, settlements join-code flow); settlement A-vs-B. |
| **P4 Accounts & auth** | M6–M7; owner/staff/platform auth rewrite (D2–D4, epochs, switcher), onboarding RPC (D6), webhook path cutover (C6), per-tenant payment credentials + encryption. |
| **P4.5 POS integration** | M12 + §G; Petpooja connection UI, menu mirror/mapping, `save_order`, callbacks + reconciliation, POS A-vs-B tests, pilot restaurant. |
| **P5 Lockdown** | M8–M9; RLS revokes; NOT NULL enforcement; env fallback removal; `usageActions`/reports/print/scoped. |
| **P6 Finish** | M11 audit events; per-tenant manifest/SW/branding; gates R4–R10 complete; E2E slug cutover; approval-gated M10 cleanup. |

First actions (do these, in order; §0.1 pre-flight comes first):
1. Build `src/lib/tenant.ts` + `src/lib/tenantDb.ts` and route ONE vertical slice (customer menu read + one admin menu mutation) through the gatekeeper. Prove the shape before touching 200 queries.
2. Write M1–M3 and the menu/offer portion of the A-vs-B suite — smallest slice that proves "two hosts, two menus, no leak".
3. Then M4–M7 (orders/riders/RPCs), then M8–M9, then onboarding/branding/rider app polish — strictly downstream.

Naming: new migrations follow `YYYYMMDDHHMMSS_<name>.sql` with the repo's existing prefix discipline; keep every migration restaurant-neutral.

---

## Appendix A — env surface changes

| Legacy env | Replacement in SaaS |
|---|---|
| `NEXT_PUBLIC_RESTO_NAME/TAGLINE/PHONE/CITY/HERITAGE/HERO_IMAGE/HERO_ALT` | Tenant `restaurant_profile` / tenant settings via `TenantProvider` |
| `NEXT_PUBLIC_RESTO_LAT/LNG` | `restaurants.latitude/longitude` (read from DB) |
| `NEXT_PUBLIC_RESTO_ID` | deleted; slug lookup via `restaurants.slug` |
| `NEXT_PUBLIC_ALLOWED_ORIGINS` | one deployment's own origin (keep for CSP); rider/electron origin = apex |
| `NEXT_PUBLIC_CAPACITOR_SERVER_URL` | one universal origin (decision 11) |
| `RAZORPAY_KEY_ID/SECRET` + `NEXT_PUBLIC_RAZORPAY_KEY_ID` | removed as fallbacks (decision 3); per-tenant rows instead |
| (new) `APP_ENCRYPTION_KEY` | AES-256-GCM master key for payment secrets |
| `SETUP_TOKEN` + `/setup` page | removed; platform operator surface instead (Q2) |
| `NEXT_PUBLIC_LICENSE_URL/ANON_KEY` | removed from SaaS fork; local plan fields (Q1) |
| Petpooja credentials (`app_key`, `app_secret`, `access_token`, `restID`) | NOT env: per-tenant `pos_integrations` rows, encrypted with `APP_ENCRYPTION_KEY`; no global fallback |

Storage unchanged: `dish-images` shared bucket + tenant-prefixed paths. Crons unchanged in URL shape; per-tenant loops inside.

## Appendix B — citations

workos.com — developers guide to SaaS multi-tenant architecture (tenant-context sources, pooled DB).
pushulink.com — slug vs subdomain for multi-tenant SaaS (isolation never comes from URL style).
docs.stripe.com/connect/webhooks — single endpoint + per-event account identification (aggregator pattern).
razorpay.com/route — Route = platform-held funds, settlement splitting (rejected aggregator model).
dev.to issuecapture — RLS in Supabase multi-tenant SaaS (service_role bypasses RLS; app-layer scoping; SQL-level verification pattern).
qapractices.com — multi-tenant architecture testing checklist (cross-tenant access testing, cache/storage/export/job scope, retention).
frugaltesting.com — default-deny ORM layer + RLS + audit logging.

POS research (2026-11-10): Petpooja Online Ordering API V2.1.0 official docs; petpooja.com restaurant-website product page; Deonde, Yelo, Zopping, and Menuthere integration guides. Full source list in §G9. Public docs are V2.1.0; production credentials/feature coverage must be confirmed with Petpooja staging.

Local prior art (not present in this fork): `docs/plans/2026-10-23-multi-tenant-saas-ANALYSIS.md` (convergent 5-phase plan), `docs/superpowers/specs/2026-09-30-tenant-scoped-razorpay-design.md`, `docs/superpowers/plans/2026-09-12-multi-restaurant-template.md`.
