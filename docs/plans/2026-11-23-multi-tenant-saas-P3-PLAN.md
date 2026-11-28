# Multi-Tenant SaaS — P3 Rider Memberships Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move rider identity, membership, join-code onboarding, rider order actions, location writes, settlements and rider push onto tenant-scoped membership, so one rider account can work for exactly one restaurant at a time and no rider action, settlement row, location ping or push can cross a tenant boundary.

**Architecture:** `riders` stays the global identity (phone/username/password/global epoch). `rider_memberships` is the tenant link and the per-tenant revocation epoch. A rider JWT carries `sub`, `restaurant_id`, `tv` (global rider epoch) and `mtv` (membership epoch); every verify checks both epochs and the active membership. Web actions assert the proxy-set `x-go4bite-tenant` against the JWT claim; the apex `/api/rider/location` endpoint trusts only the JWT. Every tenant-table access goes through `tenantDb(tenantId)`.

**Tech Stack:** Next.js 16 App Router, Supabase Postgres (P1/P2 migrations + M5), supabase-js 2.x, Vitest (unit = jsdom `vitest.config.ts`; integration = node `vitest.integration.config.ts`), Node static-gate scripts.

**Source spec:** `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md` — §9 Build order **P3 Riders** row, §B1 **Riders (M5)** row, §B2 **M5** row, §C1 rider tenant source, §C4 `TENANT_TABLES`, §D1–D5 identity/auth/join-code design, §E2 rows #5, #6, #7, #17. Read §9, §B1 M5, §B2 M5 and §D1–D5 first; this plan implements **P3 only**.

**Status (2026-11-28):** implemented and accepted. Commits `9331ed1..ae6e7b5` (+ docs commits). P3 tier-3 green: lint 0 errors (9 pre-existing warnings), typecheck exit 0, `verify:static` PASS (R1/R2/R3/R9 + HUNT), unit **2874/2874 in 326/326 files**, build exit 0. Full integration run exits 0 with **26/26 runnable files, 112 passed / 0 failed / 37 skipped** (unchanged external skips: 35 live-license env, 1 by-design RPC probe, 1 machine-gated Vertex). A-vs-B `tenancy/rider-isolation` 15/15. History: HEAD at authoring was `efb2cdb`; P2 accepted 97 passed / 0 failed / 37 skipped with tier-3 unit 2818/2818.

## Goal session contract

Paste into `goal_set` (fields match the goal tools exactly):

```text
objective: Execute docs/plans/2026-11-23-multi-tenant-saas-P3-PLAN.md task-by-task in order, finishing the M5 rider-membership slice: migration, tenantDb/static-gate coverage, rider JWT tenant + membership epoch, join-code create/redeem/disconnect, tenant-scoped rider actions/locations/returns/push, settlement re-key, A-vs-B rider and settlement tests, tier-3 verification, and GOAL.md/AGENTS.md update — all committed and green.
successCriteria: VC-1..VC-10 in this plan's "P3 Verification Criteria" table are each proven by their named behavioral assertion (negative assertions included — command + observed outcome, not a bare exit code); `npm run lint`, `npm run typecheck`, `npm run verify:static`, `npm run test`, and `npm run build` pass; the tenancy integration suite passes (skips only when the DB env is absent, recorded explicitly); no P4+ file is converted and no P4+ scope is started; goal exit criteria E1–E5 below each hold at completion.
constraints: P3 only — do not start accounts/auth (M6–M7/P4), POS (M12/P4.5), lockdown (M8–M9/P5), or finish work (P6). Never edit docs/plans/2026-10-30-multi-tenant-saas-REPORT.md. Tenant identity only from the proxy header or session; rider tenant authority is the verified JWT `restaurant_id`; all tenant-table access via tenantDb; no any; no new abstraction/file unless the task names it. No destructive migration without explicit approval. Do not delete or move files. One commit per task group; stop and report on any red verification instead of skipping a tier.
maxTurns: 60
maxTokens: 400000
maxDurationMs: 14400000
```

**Long-run protocol (goal mode):**

1. Execute Tasks 0→17 in order. A task whose checkboxes are already `[x]` gets its check re-run once before moving on; do not re-do completed work.
2. After each task: run that task's `Expected:` check, then emit one checkpoint line: `Task N: PASS|FAIL — evidence, next`.
3. On red: fix inside the same task; if still red, stop and report the exact command + output. Never advance past an unproven task.
4. If a subagent is used, give it exactly one task section and its file list, not the full plan. Max 3 concurrent; drop to ≤2 once the work is wrapping up.
5. Read only the task section being executed (plus the files it names) — never re-read the whole plan per task.

**Goal exit criteria (E1–E5):** the session is complete only when all five hold; submit each row as one `goal_complete` criterion with its evidence.

| # | Must be true at session exit | Evidence |
|---|---|---|
| E1 | The plan is fully worked: every task checkbox is `[x]`, and each already-complete task's `Expected:` check was re-run green this session | Task 0→17 checkpoint lines |
| E2 | No red unit suite remains: full `npm run test` green with head count recorded | Task 14 Step 4 output |
| E3 | The integration sweep shows zero tenant-related failures; each named residual (live-license env, Google Routes, machine-gated) recorded verbatim — never presented as P3-caused or P3-fixed | Task 16 Step 3 output |
| E4 | §E2 rows #5, #6, #7 and #17 are decided and proven, not silently dropped: `rider-isolation.test.ts` implemented (default) or the skip stated in the completion report | Task 15 output |
| E5 | P3 is committed and documented: tier-3 green before each commit; `GOAL.md`/`AGENTS.md` updated with evidence; no red tree committed | Task 17 Steps 1–5 output + `git log --oneline -5` |

## P3 Verification Criteria (behavior-first)

**What a VC is here:** each VC names an *observable behavior of the finished system* and the exact assertion that proves it. A green linter/build is never sufficient evidence for a behavior VC — tool-green is collected once, in VC-10. Isolation bugs are absence-of-behavior bugs, so every isolation VC requires the **negative assertion** (the attempted violation leaves the other tenant's rows unchanged, creates no row, or returns the mapped refusal), not just the happy path. Evidence submitted to `goal_complete` is the command **plus the observed assertion outcome** (e.g. `B order unchanged: rider_id=null, order_status='preparing'`), never a bare exit code.

| VC | Ideal behavior — what must be observably true | Proof — exact assertions that verify it | REPORT anchor |
|---|---|---|---|
| VC-1 | **Membership exclusivity.** One rider account works for at most one restaurant at a time, no matter who writes it (owner UI, redeem RPC, raw SQL). Rejoining a previously disconnected restaurant reactivates the same membership row with a fresh epoch — never a duplicate. | `rider-isolation.test.ts`: (a) direct second active-membership insert fails `23505` and the rider still has exactly one active row; (b) redeem while active elsewhere returns the mapped refusal AND both membership rows are byte-identical to before (status/ended_at/token_version unchanged); (c) disconnect → re-redeem the same tenant reuses the existing row id (no new row). | §B1 M5, §D1, §E2 #17 |
| VC-2 | **Join-code lifecycle.** A code proves nothing after first use or 10 minutes; only the issuing tenant's code redeems at that tenant; codes exist only as HMAC hashes — never plaintext in a row or a log; a failed redeem consumes nothing. | Unit `riderJoinCode.test.ts` (6-digit format, hash-only output, TTL, timing-safe compare) + integration: expired/consumed/revoked/wrong-tenant redeems each return `success:false`, create **no membership row**, and leave the code row unchanged (consumed_at still null); the one valid redeem sets `consumed_at` and creates the membership; `select code_hash from rider_join_codes` shows no reversible value. | §D5, §E2 #17 |
| VC-3 | **Rider tenant authority.** The rider's tenant comes only from the verified JWT (asserted against the proxy path when a tenant slug is present). An identity-only token, a B-tenant token on A's path, a forged tenant header, or a tenant field in the request body can never make a rider action read or write either tenant's data. | Unit: `verifyRiderToken` returns a tenant only with an active membership; a representative tenant action rejects `restaurantId: null`; `resolveRiderTenantId` throws on path≠claim; `rg "p?_?restaurant(_id)?\s*[:=]" src/app/actions/riderActions.server.ts` shows no client-supplied tenant parameter (tenant never an action argument). Integration: identity-only rider cannot accept A's order. | §C1, §D2–D3 |
| VC-4 | **Order lifecycle isolation.** A rider's accept / start / arrived / pickup-OTP / deliver / handback / reject / offers touch only their tenant's orders. Every rejected cross-tenant attempt leaves B's order row unchanged, and A's FCFS accept still succeeds afterwards (no collateral lock). | `rider-isolation.test.ts`: fetch B's order row before and after A-rider attempts on each action — `rider_id`, `order_status`, `rider_earning`, OTP fields all unchanged; then A-rider accepts A's own unassigned order successfully in the same test run. Unit suites assert the leading `restaurant_id` filter on every converted query. | §E2 #5 |
| VC-5 | **Tenant-correct payout math.** A rider's distance/earning/batch-delay estimates are computed from *their* restaurant's `restaurants.latitude/longitude`. B's coordinates can never inflate or deflate A's rider payout. | Unit (`riderAcceptOrder`/offers with two tenant fixtures at distant coordinates): the estimate equals the A-coords calculation, and swapping which tenant the membership belongs to changes the estimate accordingly — proving the code reads coords per tenant, not a cached/env global. | §C5, §E2 #5 |
| VC-6 | **Location pipeline stamps the tenant.** Every ping records which restaurant the rider was working for; the apex API is unusable without an active membership; the spoof/velocity cap still rejects impossible jumps; the anon SELECT policy is not widened. | Unit `riderLocationWrite`/`riderLocationRoute`: RPC payload carries `p_restaurant_id`; identity-only token → 401; velocity-spoof ping still `rejected:true`; integration: A-rider ping writes a `rider_locations` row with A's `restaurant_id`, and the same rider's B-tenant RPC call is refused. | §C1 (apex), §B1 M5 |
| VC-7 | **Settlement integrity per tenant.** A settlement's totals are computed only from that tenant's deliveries/cancelled-after-pickup/returns; the same rider+week settles independently in A and B; the ledger delta applies exactly once even under concurrency. | `rider-isolation.test.ts` settlement cases: settle rider R week W in A and in B → two rows; A's `total_amount` counts only A's delivered order (B's delivered order contributes 0); `settlement-atomic.test.ts`: concurrent 9-arg RPCs converge on one delta. Unit: two tenants' settles for the same rider+week do not dedupe via the in-flight map. | §B1 M5, §D5.4, §E2 #7 |
| VC-8 | **Push boundary.** An order notification reaches only riders actively working for that order's tenant; a rider who disconnected (or never joined) gets nothing; dead-token cleanup is unchanged. | Unit `riderPush`: memberships A1 active, B1 active, A2 disconnected; subscriptions exist for all three → `notifyRidersOfOrder(A-order)` selects exactly `[A1]`, B's order selects `[B1]`; the 404/410 deletion path still runs. | §C4 |
| VC-9 | **Revocation semantics.** Logout/disconnect kills only that membership's sessions immediately (membership epoch), never the global rider epoch; password reset kills all sessions (global epoch); disconnect is impossible while the rider holds that tenant's order in flight; a revoked token cannot be refreshed back to life. | Unit `riderTokenEpoch`/`riderRefreshSession`: after `bump_rider_membership_version`, `verifyRiderToken` fails for the old `mtv` while `riders.token_version` is unchanged; after `bump_rider_token_version`, all tokens fail; `refreshRiderToken` returns `null` for a revoked token. Integration: mid-delivery disconnect returns the mapped refusal and the membership stays `active`; after the order is delivered, disconnect succeeds and the old JWT stops verifying. | §D4, §E2 #17 |
| VC-10 | **No bypass, no drift, no regressions.** The enforcement is structural (gate passes with zero P3 allowlist entries and *fails* on an injected unscoped access — proof it still bites); no `Date.now()` epoch writes remain; the repo migration chain reproduces the live rider schema with no unknown RPC overloads; the whole suite, build and runnable integration files are green. | `npm run verify:static` green + negative injection red-then-green; `rg "token_version: Date.now" src` empty; Task 0 findings == Task 2 `pg_proc` re-check (exact overload list); `npm run lint && npm run typecheck && npm run verify:static && npm run test && npm run build` all green with unit head count recorded; full `test:integration` green for every runnable file with skips itemized. | §8 E4, §B2 M5 |

## Non-goals (P4+, do not do here)

Accounts/owner auth/JWT rewrite/onboarding RPC/webhook path cutover/payment-credential encryption (M6–M7/P4), POS (M12/P4.5), RLS revokes + NOT NULL enforcement + env-fallback removal + reports/print scoping (M8–M9/P5), audit events/branding/E2E slug cutover (P6). Also out of scope: moving rider pages off apex `/rider/*`, rewriting the native app, changing `riders` to a tenant table, and regenerating `database.types.ts` wholesale from the remote DB.

## Current State (verified 2026-11-23, before any P3 change)

| Area | Fact | Consequence |
|---|---|---|
| `src/lib/tenantDb.ts` | `TENANT_TABLES` has 21 entries; `rider_memberships`, `rider_join_codes`, `rider_settlements`, `rider_locations` are absent. `TENANT_RPCS` contains only `create_order_with_items`. `rpc()` returns `{ data: string \| null }`. | Task 4 must add tables/RPCs and widen the RPC return type. |
| `src/lib/auth.ts` | `RiderSession` is `{ id, name, phone }`; `signRiderSession` emits `id/name/phone/role/token_version`; `verifyRiderToken` checks only `riders.token_version` + `is_active`; `refreshRiderToken` re-signs without a DB check. | Task 5 replaces the claim set and adds membership verification. |
| `src/app/actions/riderActions.server.ts` | 29 exported functions, all raw `supabaseAdmin`; `acceptOrder` and `getOffersForRider` use `getRestoCoordinates()` (env/singleton); `markOrderAsDeliveredRider` calls the 3-arg `deliver_order`; `logoutRider` writes `token_version: Date.now()` into an `INTEGER`. | Task 7 is the main conversion; Task 2 fixes the RPC and epoch writes. |
| `src/app/actions/riderManagementActions.ts` | Global rider CRUD; `createRider` inserts only `riders`; `toggleRiderStatus`/`resetRiderPassword` write `token_version: Date.now()`; `getAllRiders` lists every rider in the database. | Task 6 converts to identity + membership and atomic epoch bumps. |
| `src/app/actions/settlementActions.ts` | In-flight key `${riderId}:${weekStart}`; overlap/orders/returns/settlements reads are global; 8-arg `settle_rider_week`; rider status read uses `verifyRiderSession` only. | Task 11 re-keys by tenant and calls the 9-arg RPC. |
| `src/lib/riderLocationWrite.ts` | Reads `riders` and `orders` raw; calls 4-arg `record_rider_location`; no tenant parameter. | Task 8 adds tenant and stamps history. |
| `src/lib/riderPush.ts` | `push_subscriptions.select('*')` broadcasts to every rider. | Task 10 filters by active membership. |
| `src/lib/orderRoute.ts` | Reads/updates `orders` raw; uses `getRestoCoordinates()`. | Task 9 makes it tenant-first. |
| `src/app/actions/returnOtpActions.ts` | Reads/writes `order_return_otps` and `order_returns` raw; rider path checks ownership but not tenant. | Task 9 converts to tenantDb. |
| `src/app/actions/ownerActions.ts` | 29 exports and ~55 tenant-table references (orders, returns, settlements, batches); refund recovery legitimately fans out across tenants. | Task 10 converts rider/order surfaces and extracts refund recovery to a P5-labelled file so the gate can bite. |
| `scripts/check-tenant-scoping.mjs` | `DEBT_ALLOWLIST` has seven P3 entries: `ownerActions.ts`, `returnOtpActions.ts`, `riderActions.server.ts`, `settlementActions.ts`, `orderRoute.ts`, `riderLocationWrite.ts`, `riderPush.ts`. | Task 13 removes them. |
| Live DB drift (recorded in P2 Session 3, re-verify in Task 0) | Live has `rider_locations.restaurant_id NOT NULL` absent from repo migrations; live has a 4-arg `deliver_order` overload while the repo/app use 3-arg. | Task 0 records exact signatures; Task 1/2 make the repo chain reproduce live and drop only the named legacy overloads. |

## File map (planned P3 surface)

| Action | Path | Responsibility |
|---|---|---|
| Create | `supabase/migrations/20261123000000_rider_membership.sql` | M5 schema: memberships, join codes, settlement re-key, `rider_locations.restaurant_id`, indexes/RLS |
| Create | `supabase/migrations/20261123000001_rider_tenant_rpcs.sql` | Tenant-aware `deliver_order`, `record_rider_location`, `settle_rider_week`, `join_batch`, `join_batch_held_pair`, join-code redeem/disconnect, atomic epoch bumps |
| Modify | `src/types/database.types.ts` | Hand-add the new tables/columns/function args |
| Modify | `src/lib/tenantDb.ts` | Register 4 rider tables + 8 tenant RPCs; generic RPC return |
| Modify | `src/lib/auth.ts` | Rider JWT `sub/restaurant_id/tv/mtv`; membership verification; refresh re-check |
| Modify | `src/lib/tenant.ts` | `resolveRiderTenantId(sessionTenantId)` path/JWT assertion helper |
| Modify | `src/lib/jwtSecrets.ts` | `getRiderJoinCodeSecret()` (HKDF default, optional env override) |
| Create | `src/lib/riderJoinCode.ts` | 6-digit code, HMAC hash, expiry, constant-time compare |
| Modify | `src/lib/rateLimit.ts` | Optional `windowMs` third argument (backward compatible) |
| Modify | `src/lib/riderLocationWrite.ts` | `(tenantId, riderId, lat, lng)`; tenant-scoped order reads and RPC |
| Modify | `src/lib/riderPush.ts` | `(tenantId, orderId)`; filter by active membership |
| Modify | `src/lib/orderRoute.ts` | `(tenantId, orderId)`; tenant coords and tenant-scoped order writes |
| Create | `src/lib/refundRecovery.ts` | Extracted cross-tenant refund-recovery cron fan-out (allowlisted P5) |
| Modify | `src/app/actions/riderActions.server.ts` | All rider actions tenant-scoped; tenant coords; tenant RPCs |
| Modify | `src/app/actions/riderManagementActions.ts` | Membership CRUD, join-code create/redeem, disconnect, atomic epochs |
| Modify | `src/app/actions/settlementActions.ts` | Tenant-scoped settlements and 9-arg RPC |
| Modify | `src/app/actions/returnOtpActions.ts` | Tenant-scoped handback OTP reads/writes |
| Modify | `src/app/actions/ownerActions.ts` | Rider/order dispatch and payout surfaces through `tenantDb`; refund recovery re-export |
| Modify | `src/app/actions/adminActions.ts` | `notifyRidersOfOrder(tenantId, …)` call-site ripple |
| Modify | `src/app/actions/pushSubscriptionActions.ts` | Require an active membership to register |
| Modify | `src/app/api/rider/location/route.ts` | JWT tenant, tenant rate-limit key, tenant write |
| Modify | `src/app/admin/riders/page.tsx`, `src/components/admin/RiderManagementClient.tsx` | Join-code modal, membership status, disconnect |
| Modify | `src/app/rider/login/page.tsx`, `src/app/rider/dashboard/page.tsx` | No-membership join prompt; re-mint after redeem |
| Modify | `scripts/check-tenant-scoping.mjs` | Add rider tables/RPCs; remove P3 allowlist entries; add `refundRecovery.ts` P5 |
| Create | `src/tests/integration/tenancy/rider-isolation.test.ts` | A-vs-B rider, join-code, batch, settlement, location and push matrix |
| Modify | `src/tests/integration/tenancy/tenant-helpers.ts` | Rider/membership/join-code fixtures |
| Modify | ~12 unit suites + ~10 integration suites | Membership mocks, JWT claims, RPC args, tenant fixtures |
| Modify | `GOAL.md`, `AGENTS.md` | P3 evidence, commit hashes, "Current State" |

---

### Task 0: DB pre-flight and approval gate

**Files:** none modified. Record findings in the completion report and in Task 17's docs update.

- [x] **Step 1: Introspect the target DB**

```bash
psql "$SUPABASE_DB_URL" -Atc "select column_name || ':' || is_nullable || ':' || coalesce(column_default,'-') from information_schema.columns where table_schema='public' and table_name='rider_locations' and column_name='restaurant_id';"
psql "$SUPABASE_DB_URL" -Atc "select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('deliver_order','record_rider_location','settle_rider_week','join_batch','join_batch_held_pair') order by 1;"
psql "$SUPABASE_DB_URL" -Atc "select indexname, indexdef from pg_indexes where schemaname='public' and tablename in ('rider_settlements','rider_locations','rider_memberships','rider_join_codes') order by 1;"
psql "$SUPABASE_DB_URL" -Atc "select (select count(*) from rider_settlements) as settlements, (select count(*) from rider_locations) as locations, (select count(*) from riders) as riders;"
```

If `psql` is unavailable, use `node -e` with the repo's `pg` dependency and the same SQL; record the command used. Do not run `supabase db reset` against a non-test DB.

- [x] **Step 2: Record the drift table**

Write these four lines into the completion report (fill in actual values):

```text
rider_locations.restaurant_id: <absent|nullable|NOT NULL> default=<...>
deliver_order overloads: <exact regprocedure list>
record_rider_location overloads: <exact regprocedure list>
settle_rider_week / join_batch overloads: <exact regprocedure list>
row counts: settlements=<n> locations=<n> riders=<n>
```

The repo migration chain must be correct on a **fresh** DB regardless of live drift. On an existing clone, the migration is additive except for the settlement unique-index swap and the legacy RPC drops.

- [x] **Step 3: Approval gate — STOP and ask before any of these**

1. Applying DDL to a shared/production DB (test DB is fine).
2. Dropping the legacy unique index `idx_rider_settlements_rider_week`.
3. Dropping any legacy RPC overload whose exact signature was not listed in Task 0 Step 2.
4. Any live column that is `NOT NULL` with no safe backfill path in the repo chain.

Expected: explicit approval recorded, or the task stops with the exact DDL list. Never "fix" live drift by weakening a repo constraint.

> **Task 0 findings (2026-11-28, test project):** `rider_locations.restaurant_id` already `NOT NULL` default `-`; `deliver_order` had `(uuid,uuid,numeric)` plus `(uuid,uuid,uuid,numeric)`; `record_rider_location` had only the 5-arg tenant signature; `settle_rider_week` had only the 9-arg tenant signature; `join_batch` and `join_batch_held_pair` each had 11-, 14- and 15-arg overloads (the 15-arg was already tenant-aware out of band). Rows: settlements=0, locations=0, riders=6. Approval: test DB only. The canonical delay-gate signature is 14 pre-tenant args, so the tenant replacement is 15 args (plan Expected said 14; recorded as a text deviation).

---

### Task 1: M5 schema migration — memberships, join codes, settlement re-key, location tenant

**Files:**
- Create: `supabase/migrations/20261123000000_rider_membership.sql`

- [x] **Step 1: Author the migration**

`rider_memberships`:

```sql
CREATE TABLE IF NOT EXISTS public.rider_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disconnected')),
  token_version INTEGER NOT NULL DEFAULT 0,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS rider_memberships_rider_restaurant_key
  ON public.rider_memberships (rider_id, restaurant_id);
CREATE UNIQUE INDEX IF NOT EXISTS rider_one_active_membership
  ON public.rider_memberships (rider_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS rider_memberships_restaurant_status_idx
  ON public.rider_memberships (restaurant_id, status);
```

`rider_join_codes`:

```sql
CREATE TABLE IF NOT EXISTS public.rider_join_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS rider_join_codes_restaurant_hash_key
  ON public.rider_join_codes (restaurant_id, code_hash);
CREATE UNIQUE INDEX IF NOT EXISTS rider_join_codes_one_live
  ON public.rider_join_codes (restaurant_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS rider_join_codes_restaurant_expiry_idx
  ON public.rider_join_codes (restaurant_id, expires_at DESC);
```

`rider_settlements` re-key (backfill is deterministic; guarded NOT NULL so a clone with unmapped legacy rows does not fail):

```sql
ALTER TABLE public.rider_settlements ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

UPDATE public.rider_settlements rs
SET restaurant_id = m.restaurant_id
FROM (
  SELECT rider_id, MIN(restaurant_id::text)::uuid AS restaurant_id
  FROM public.rider_memberships
  GROUP BY rider_id
  HAVING COUNT(DISTINCT restaurant_id) = 1
) m
WHERE rs.restaurant_id IS NULL AND rs.rider_id = m.rider_id;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rider_settlements WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.rider_settlements ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
END $$;

DROP INDEX IF EXISTS public.idx_rider_settlements_rider_week;
CREATE UNIQUE INDEX IF NOT EXISTS rider_settlements_restaurant_rider_week_key
  ON public.rider_settlements (restaurant_id, rider_id, week_start);
CREATE INDEX IF NOT EXISTS rider_settlements_restaurant_week_idx
  ON public.rider_settlements (restaurant_id, week_start DESC);
```

`rider_locations` tenant column:

```sql
ALTER TABLE public.rider_locations ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

UPDATE public.rider_locations rl
SET restaurant_id = rm.restaurant_id
FROM public.rider_memberships rm
WHERE rl.restaurant_id IS NULL AND rm.rider_id = rl.rider_id AND rm.status = 'active';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rider_locations WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.rider_locations ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS rider_locations_restaurant_rider_created_idx
  ON public.rider_locations (restaurant_id, rider_id, created_at DESC);
```

RLS: enable RLS on `rider_memberships` and `rider_join_codes`, add **no** anon/authenticated policies (deny-all; `service_role` bypasses). Do not change the existing `rider_locations` anon SELECT policy or the `rider_settlements` policies — P5 owns the lockdown.

Migration must stay restaurant-neutral: no slug/name/coordinate/tenant id literals.

- [x] **Step 2: Apply and prove replay**

```bash
node scripts/apply_migrations.mjs
node scripts/replay-migrations.js
```

Expected: apply reports the migration applied; replay ends `REPLAY-OK`.

- [x] **Step 3: Prove the invariants**

```bash
psql "$SUPABASE_DB_URL" -Atc "select indexname from pg_indexes where schemaname='public' and indexname in ('rider_one_active_membership','rider_join_codes_one_live','rider_settlements_restaurant_rider_week_key');"
```

Expected: three rows. Then insert two active memberships for one rider in a scratch transaction and confirm the second fails with `23505`; roll back. Record the exact error.

---

### Task 2: Tenant-aware rider RPCs and atomic epochs

**Files:**
- Create: `supabase/migrations/20261123000001_rider_tenant_rpcs.sql`

- [x] **Step 1: Add atomic epoch bump RPCs**

```sql
CREATE OR REPLACE FUNCTION public.bump_rider_token_version(p_rider_id UUID)
RETURNS INTEGER LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.riders SET token_version = COALESCE(token_version, 0) + 1
  WHERE id = p_rider_id RETURNING token_version;
$$;

CREATE OR REPLACE FUNCTION public.bump_rider_membership_version(p_restaurant_id UUID, p_rider_id UUID)
RETURNS INTEGER LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.rider_memberships
  SET token_version = token_version + 1
  WHERE restaurant_id = p_restaurant_id AND rider_id = p_rider_id
  RETURNING token_version;
$$;
```

Both `REVOKE ALL … FROM PUBLIC, anon, authenticated` and `GRANT EXECUTE … TO service_role`.

- [x] **Step 2: Rewrite `deliver_order` with `p_restaurant_id`**

`deliver_order(p_restaurant_id UUID, p_order_id UUID, p_rider_id UUID, p_rider_earning NUMERIC)` must:

1. Update only `orders` where `id = p_order_id AND restaurant_id = p_restaurant_id AND rider_id = p_rider_id AND order_status = 'out_for_delivery'`; raise if not found.
2. Assert an active `rider_memberships` row for `(p_restaurant_id, p_rider_id)`; raise `42501` otherwise.
3. Credit `riders.total_deliveries`/`total_earnings` exactly as the 3-arg body does.
4. Explicitly `DROP FUNCTION IF EXISTS public.deliver_order(UUID, UUID, NUMERIC);` and drop the exact legacy 4-arg overload recorded in Task 0 (never a guessed signature).

- [x] **Step 3: Rewrite `record_rider_location` with `p_restaurant_id`**

`record_rider_location(p_restaurant_id UUID, p_rider_id UUID, p_lat DOUBLE PRECISION, p_lng DOUBLE PRECISION, p_order_stamps JSONB DEFAULT '[]')` must:

1. Assert an active membership for `(p_restaurant_id, p_rider_id)`; raise `42501` otherwise.
2. Update `riders.current_location` (global presence) only after the membership assert.
3. Insert `rider_locations (restaurant_id, rider_id, lat, lng, location)` with `p_restaurant_id`.
4. Update order stamps only where `orders.restaurant_id = p_restaurant_id AND orders.rider_id = p_rider_id AND order_status = 'out_for_delivery'`.
5. Drop the old 4-arg signature after the new one is created.

- [x] **Step 4: Rewrite `settle_rider_week` with `p_restaurant_id`**

`settle_rider_week(p_restaurant_id, p_rider_id, p_week_start, p_week_end, p_total_deliveries, p_total_earnings, p_total_bonus, p_total_amount, p_notes)` must:

1. Assert a `rider_memberships` row exists for `(p_restaurant_id, p_rider_id)` (any status — historical settlements survive disconnect).
2. Advisory-lock on `p_restaurant_id || '|' || p_rider_id || '|' || p_week_start`.
3. Read the previous `total_amount` `FOR UPDATE` scoped by all three keys.
4. Upsert `ON CONFLICT (restaurant_id, rider_id, week_start)` and apply the delta to `riders.total_settled`.
5. Drop the old 8-arg signature.

- [x] **Step 5: Rewrite batch RPCs with `p_restaurant_id`**

Add `p_restaurant_id UUID` as the first argument to `join_batch` and `join_batch_held_pair`. Assert every referenced order and the rider's active membership belong to `p_restaurant_id`; stamp `batches.restaurant_id` and every `orders.restaurant_id` write. Drop the old 13-arg signatures. Preserve the parent-first insert order from `20260922000002_fix_batch_rpc_order.sql`.

- [x] **Step 6: Add join-code redeem and disconnect RPCs**

`redeem_rider_join_code(p_restaurant_id UUID, p_rider_id UUID, p_code_hash TEXT)` returns `JSONB`:

1. `SELECT … FROM rider_join_codes WHERE restaurant_id = p_restaurant_id AND code_hash = p_code_hash AND consumed_at IS NULL AND revoked_at IS NULL FOR UPDATE`.
2. Reject missing/expired rows with `P0001` and a stable message.
3. Mark `consumed_at = now()`.
4. Upsert `rider_memberships` `(rider_id, restaurant_id)` with `status='active'`, `ended_at=null`; on conflict reactivate and increment `token_version`.
5. Return `{ "membership_id": …, "token_version": … }`.

`disconnect_rider_membership(p_restaurant_id UUID, p_rider_id UUID)` returns `INTEGER` (new epoch):

1. Lock the active membership row.
2. Reject with `P0001` if the rider holds any order in that tenant with `order_status NOT IN ('delivered','cancelled')` and `deleted_at IS NULL` (the same predicate the existing rider accept/return gate uses).
3. Set `status='disconnected'`, `ended_at=now()`, `token_version=token_version+1`.
4. Set `riders.is_online=false`.
5. Return the new epoch.

Both are `SECURITY DEFINER`, `SET search_path = public`, service_role only.

- [x] **Step 7: Apply, replay, and prove signatures**

```bash
node scripts/apply_migrations.mjs
node scripts/replay-migrations.js
psql "$SUPABASE_DB_URL" -Atc "select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('deliver_order','record_rider_location','settle_rider_week','join_batch','join_batch_held_pair','redeem_rider_join_code','disconnect_rider_membership','bump_rider_token_version','bump_rider_membership_version') order by 1;"
```

Expected: replay `REPLAY-OK`; exactly one `deliver_order` (4 args), one `record_rider_location` (5 args), one `settle_rider_week` (9 args), one `join_batch` (14 args), one `join_batch_held_pair` (14 args), plus the three new helpers. No legacy overloads remain.

---

### Task 3: `database.types.ts` — hand-add M5 objects

**Files:**
- Modify: `src/types/database.types.ts`

- [x] **Step 1: Add `rider_memberships` and `rider_join_codes` table blocks**

Include Row/Insert/Update and the two FK relationships for each table. Match the existing generated style; do not regenerate the whole file from the remote DB (the remote contains P4 objects).

- [x] **Step 2: Add `restaurant_id` to `rider_locations` and `rider_settlements`**

Row/Insert/Update; keep the existing `riders` relationships.

- [x] **Step 3: Update the Functions block**

Add `p_restaurant_id` to `deliver_order`, `record_rider_location`, `settle_rider_week`, `join_batch`, `join_batch_held_pair`; add `redeem_rider_join_code`, `disconnect_rider_membership`, `bump_rider_token_version`, `bump_rider_membership_version`.

> Execution note: deferred until Tasks 7/8/10 convert the four raw `supabaseAdmin.rpc` call sites. Adding the required `p_restaurant_id` here makes `tsc` red at `ownerActions.ts` (3 sites), `riderActions.server.ts` (1) and `riderLocationWrite.ts` (1), contradicting Step 4. The table/column types landed first (`e528ae2`); the Functions block is added in the same change as those conversions.
> Completed 2026-11-28: Functions block now matches `20261123000001_rider_tenant_rpcs.sql` (all `p_restaurant_id` args, 15-arg batch RPCs, `settle_rider_week`, `redeem_rider_join_code`, `disconnect_rider_membership`, `bump_*`); `npx tsc --noEmit` exit 0.

- [x] **Step 4: Typecheck**

```bash
npx tsc --noEmit
```

Expected: exit 0. Verified exit 0 with the table/column changes in `e528ae2`.

---

### Task 4: `tenantDb` — register rider tables and RPCs

**Files:**
- Modify: `src/lib/tenantDb.ts`
- Test: `src/tests/unit/lib/tenantDb.test.ts`

- [x] **Step 1: Add the four rider tables to `TenantTable` and `TENANT_TABLES`**

`rider_memberships`, `rider_join_codes`, `rider_settlements`, `rider_locations`. Only after Task 1's migration exists and every call site is converted in the same change; otherwise gate R1/R2 goes red. The static gate's own table list is updated in Task 9, so R1/R2 stay green here (`bb1d22a`).

- [x] **Step 2: Add the tenant RPCs**

`deliver_order`, `record_rider_location`, `settle_rider_week`, `join_batch`, `join_batch_held_pair`, `redeem_rider_join_code`, `disconnect_rider_membership`. Keep `create_order_with_items`.

- [x] **Step 3: Widen the RPC return type without `any`**

```ts
async rpc<T = string>(name: string, args: Record<string, unknown> = {}): Promise<{ data: T | null; error: PostgrestError | null }>
```

The wrapper overwrites any caller-supplied `p_restaurant_id` with the resolved tenant. Existing `create_order_with_items` callers keep `string`; numeric/void callers use the generic explicitly.

- [x] **Step 4: Prove the gatekeeper**

```bash
npx vitest run src/tests/unit/lib/tenantDb.test.ts
```

Expected: existing cases pass plus new cases for the four tables and the eight RPCs.

---

### Task 5: Rider JWT — tenant claim and membership epoch

**Files:**
- Modify: `src/lib/auth.ts`
- Modify: `src/lib/tenant.ts`
- Modify: `src/lib/jwtSecrets.ts`
- Test: `src/tests/unit/lib/riderTokenEpoch.test.ts`, `src/tests/unit/actions/riderRefreshSession.test.ts`

- [x] **Step 1: Extend `RiderSession` and the claim set**

```ts
export interface RiderSession {
  id: string;
  name: string;
  phone: string;
  restaurantId: string | null;
}
```

`signRiderSession(session, riderTokenVersion = 0, membershipTokenVersion: number | null = null)` emits:

```text
role: 'rider', sub: session.id, name, phone,
restaurant_id: session.restaurantId,
tv: riderTokenVersion,
mtv: membershipTokenVersion
```

Use `sub`/`tv`/`mtv` per REPORT §D2. Legacy tokens without these claims fail verification; every rider re-logs in once after deploy. State this in the release note.

- [x] **Step 2: Make `verifyRiderToken` membership-aware**

Order of checks:

1. Verify signature/issuer/audience/role (`verifyRoleToken`).
2. `sub` must be a string; load `riders(token_version, is_active)`.
3. Reject `is_active === false`; reject `tv !== rider.token_version`.
4. If `restaurant_id` is a string: load `rider_memberships(id, status, token_version)` for `(sub, restaurant_id)`; reject missing, `status !== 'active'`, or `mtv !== membership.token_version`. Return `restaurantId`.
5. If `restaurant_id` is absent: return `restaurantId: null` only when `mtv` is also absent. This identity-only token is valid for join-code redeem and profile reads; every tenant action must reject it.
6. Any inconsistent combination (`restaurant_id` without `mtv`, or `mtv` without `restaurant_id`) is rejected.

- [x] **Step 3: Make `refreshRiderToken` re-verify before re-signing**

Call `verifyRiderToken(token)` first; if it fails, return `null`. Re-sign with the verified rider epoch and membership epoch. This closes the current hole where a signature-valid but revoked token can be refreshed.

- [x] **Step 4: Add `resolveRiderTenantId` to `tenant.ts`**

```ts
export async function resolveRiderTenantId(sessionTenantId: string | null): Promise<string> {
  const headerSlug = await getTenantSlugFromHeaders();
  if (!headerSlug) {
    if (!sessionTenantId) throw new TenantResolutionError('No active restaurant membership');
    return sessionTenantId;
  }
  const tenant = await requireTenant();
  await assertTenantMatchesSession(tenant.id, sessionTenantId);
  return tenant.id;
}
```

Web actions call this after `verifyRiderToken`; apex/native actions use `session.restaurantId` directly and reject null.

- [x] **Step 5: Add `getRiderJoinCodeSecret` to `jwtSecrets.ts`**

Return `process.env.RIDER_JOIN_CODE_SECRET` when set, otherwise HKDF-derive from `getJwtSecret()` with info `'rider-join-code'`. Do not reuse the rider JWT secret directly.

- [x] **Step 6: Targeted tests**

```bash
npx vitest run src/tests/unit/lib/riderTokenEpoch.test.ts src/tests/unit/actions/riderRefreshSession.test.ts
```

Expected: all PASS, including new cases: missing `sub`, inactive membership, `mtv` mismatch, path tenant mismatch, identity-only token cannot call a tenant action, refresh rejects a revoked token.

---

### Task 6: Join codes, membership management, disconnect

**Files:**
- Create: `src/lib/riderJoinCode.ts`
- Modify: `src/lib/rateLimit.ts`
- Modify: `src/app/actions/riderManagementActions.ts`
- Modify: `src/app/actions/riderActions.server.ts` (login/logout only in this task)
- Test: `src/tests/unit/lib/riderJoinCode.test.ts`, `src/tests/unit/actions/riderManagementActions.test.ts`, `src/tests/unit/actions/riderActions.test.ts`

- [x] **Step 1: Add the join-code helper**

`generateRiderJoinCode()` uses `crypto.randomInt(0, 1_000_000)` and zero-pads to six digits. `hashRiderJoinCode(restaurantId, code)` returns `HMAC-SHA256(secret, `${restaurantId}:${code}`)` hex. `riderJoinCodeMatches` uses `crypto.timingSafeEqual` on equal-length buffers. Export `JOIN_CODE_TTL_MS = 10 * 60_000`.

- [x] **Step 2: Add a windowed rate limiter**

Extend `rateLimit(key, max, windowMs = 60_000)`; the existing one-argument window behavior is unchanged. Use `10 * 60_000` for join-code redeem.

- [x] **Step 3: Rewrite `loginRider` for membership**

After password verification:

1. Load the rider's active membership (`rider_memberships` where `status='active'`).
2. If the request has a path tenant (`getTenantSlugFromHeaders()`), resolve it and require the active membership to be that tenant; otherwise return `{ success: false, error: 'You are not a member of this restaurant' }`.
3. If the rider has an active membership and no path tenant, use it.
4. If there is no active membership, issue an identity-only token (`restaurantId: null`) and return `requiresMembership: true`; the dashboard shows the join-code form.
5. Sign with `rider.token_version` and `membership.token_version`.

Keep the existing login rate-limit key global by phone (brute-force protection is identity-level).

- [x] **Step 4: Rewrite `logoutRider` to bump the membership epoch only**

Verify the token, call `bump_rider_membership_version` when a membership claim exists, set `riders.is_online=false`, clear the cookie. Do **not** bump `riders.token_version` on logout — that would evict the rider from every tenant (REPORT §D4). If the token is identity-only, just clear the cookie.

- [x] **Step 5: Rewrite `riderManagementActions.ts`**

- `getAllRiders`: read `rider_memberships` through `tenantDb(tenantId)` (embed `riders(...)` or fetch identities by id); return only the current tenant's members with `membership_status`, `joined_at`, and `membership_id`.
- `createRider`: create the global `riders` row **and** an active `rider_memberships` row in one flow. If the phone/username already exists globally, do not silently attach the existing identity; return `Phone already registered — ask the rider to join with a code`.
- `toggleRiderStatus`: toggle the **membership** (`active`/`disconnected`) for the current tenant; on disconnect, call the disconnect RPC so in-flight orders are checked. Do not set `riders.is_active=false` from a tenant admin.
- `resetRiderPassword`: require an existing membership in the current tenant; update the hash and call `bump_rider_token_version` atomically. No `Date.now()`.
- `createRiderJoinCode`: admin auth + `requireTenantId()`; revoke the previous live code (`revoked_at=now()`); insert the new hash with `expires_at=now()+10min`; retry generation up to 3 times on a `(restaurant_id, code_hash)` unique collision; rate-limit `rider_join_code_create:t:${tenantId}` at 5/hour; return the plaintext code once.
- `redeemRiderJoinCode(code)`: require a rider token (identity-only or already a member of the path tenant); resolve the path tenant; rate-limit `rider_join_redeem:t:${tenantId}:${riderId}` and `rider_join_redeem_tenant:t:${tenantId}` at 5/10 min each; hash with the tenant; call `redeem_rider_join_code`; on `23505` return `You are already active with another restaurant — disconnect there first`; on success re-mint the JWT with the new `mtv` and write the cookie.
- `disconnectRiderFromRestaurant`: admin or rider; resolve tenant; call `disconnect_rider_membership`; map the in-flight-order `P0001` to a readable error; clear the rider cookie on self-disconnect.

- [x] **Step 6: Targeted tests**

```bash
npx vitest run src/tests/unit/lib/riderJoinCode.test.ts src/tests/unit/actions/riderManagementActions.test.ts src/tests/unit/actions/riderActions.test.ts
```

Expected: all PASS, including expiry, reuse, revoked code, wrong tenant, one-active conflict, mid-delivery disconnect refusal, and no `Date.now()` epoch write.

Deviation: `redeemRiderJoinCode` rejects a token already scoped to a tenant before the RPC (same `disconnect there first` error as the `23505` mapping). With global one-active-membership, only identity-only tokens can redeem.

---

### Task 7: Rider actions — tenant-scoped order lifecycle

**Files:**
- Modify: `src/app/actions/riderActions.server.ts`
- Modify: `src/lib/restoLocation.ts`
- Test: `src/tests/unit/actions/riderActions.test.ts`, `riderAcceptOrder.test.ts`, `riderDashboardActions.test.ts`, `riderReturnGate.test.ts`, `riderTokenEpoch.test.ts`

- [x] **Step 1: Add `getTenantCoordinates(tenantId)` to `restoLocation.ts`**

Read `restaurants.latitude/longitude` by id; return `{ lat, lng }` when valid and non-zero, otherwise fall back to `getRestoCoordinatesFromDb()` only for the legacy apex bridge. Every rider action passes its resolved tenant. Do not read `app_settings` for a tenant request.

- [x] **Step 2: Add a per-action scope helper**

Inside `riderActions.server.ts`:

```ts
async function riderScope(sessionToken: string): Promise<{ riderId: string; tenantId: string; db: ReturnType<typeof tenantDb> }> {
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || !session.session) throw new Error(session.error ?? 'Unauthorized');
  const tenantId = await resolveRiderTenantId(session.session.restaurantId);
  return { riderId: session.session.id, tenantId, db: tenantDb(tenantId) };
}
```

Actions that must return an `ActionResult` map the thrown `TenantResolutionError`/`Unauthorized` to `{ success:false, error }`.

- [x] **Step 3: Convert every order/return/OTP/offer read and write**

Use `tenantDb(tenantId)` for `orders`, `order_returns`, `order_pickup_otps`, `order_return_otps`, `rider_offer_rejections`. Keep raw `supabaseAdmin` only for the global `riders` identity and `push_subscriptions` (not tenant tables). Functions to convert:

`verifyRiderExists` (identity check stays global; callers already verified membership), `getRiderPendingReturns`/`fetchPendingReturns`, `getRiderByPhone` (global riders, own phone only), `acceptOrder`, `startRiding`, `markArrivedAtRestaurant`, `verifyPickupCodeForOrder`, `verifyPickupOtp`, `verifyPickupOtpByOwner` (admin path resolves tenant), `getRiderPickupOtp`, `markOrderAsDeliveredRider`, `updateLocation`, `setRiderOnline` (global rider update + membership assert), `getRiderStats`/`computeRiderStats`, `fetchActiveOrders`, `getRiderActiveOrders`, `getRiderDashboardData`, `getRiderActiveOrder`, `getOffersForRider`, `getUnassignedOrders`, `rejectOffer`, `getRiderEarningHistory`, `getRider24HHistory`.

- [x] **Step 4: Fix `acceptOrder`'s tenant-sensitive math**

Use `getTenantCoordinates(tenantId)` for both the payout estimate and the batch-delay estimate. The final FCFS update must include `.eq('restaurant_id', tenantId)` (tenantDb does this) in addition to `rider_id IS NULL`, `rapido_booked_at IS NULL`, and `order_status IN ('preparing','ready')`. In `getOffersForRider`, change the batch-gate cache key from `rider:${riderId}` to `rider:t:${tenantId}:${riderId}` so a membership change cannot reuse another tenant's verdicts.

- [x] **Step 5: Route `deliver_order` through `tenantDb`**

`markOrderAsDeliveredRider` calls `db.rpc<null>('deliver_order', { p_order_id, p_rider_id, p_rider_earning })`; the wrapper injects `p_restaurant_id`. Preserve the retry-safe `delivered` early return and the pickup-OTP/arrival guards.

- [x] **Step 6: Keep revalidation behavior unchanged**

Leave `revalidatePath('/admin/orders')` etc. as-is. Tenant-scoped cache tags are P5/P6; changing them here would expand scope without improving isolation.

- [x] **Step 7: Targeted tests**

```bash
npx vitest run src/tests/unit/actions/riderActions.test.ts src/tests/unit/actions/riderAcceptOrder.test.ts src/tests/unit/actions/riderDashboardActions.test.ts src/tests/unit/actions/riderReturnGate.test.ts src/tests/unit/lib/riderTokenEpoch.test.ts
```

Expected: all PASS. Mock pattern: `verifyRiderToken` returns `{ session: { id, restaurantId: 'tenant-a' } }`; `tenantDb` is either the real module with a fake Supabase client or a mock whose `.select/.update/.insert` chains expose the leading `restaurant_id` filter.

---

### Task 8: Location write path and apex API

**Files:**
- Modify: `src/lib/riderLocationWrite.ts`
- Modify: `src/app/api/rider/location/route.ts`
- Test: `src/tests/unit/lib/riderLocationWrite.test.ts`, `src/tests/unit/api/riderLocationRoute.test.ts`

- [x] **Step 1: Change the writer signature to `(tenantId, riderId, lat, lng)`**

Read the rider's trusted previous location from global `riders`. Read active orders through `tenantDb(tenantId)` (`order_status='out_for_delivery'`). Call `tenantDb(tenantId).rpc('record_rider_location', { p_rider_id, p_lat, p_lng, p_order_stamps })`; the wrapper injects `p_restaurant_id`. Keep the velocity cap and ETA stamping logic unchanged.

- [x] **Step 2: Update the API route**

`POST /api/rider/location`:

1. Verify the Bearer token; reject when `session.restaurantId` is null.
2. If `x-go4bite-tenant` is present (slug rewrite), resolve it and assert it equals the claim; the apex request normally has no header.
3. Rate-limit `rider_location:t:${tenantId}:${riderId}` at 12/min.
4. Call `recordRiderLocation(tenantId, riderId, lat, lng)`.
5. Never accept a tenant from the body or a client header.

- [x] **Step 3: Targeted tests**

```bash
npx vitest run src/tests/unit/lib/riderLocationWrite.test.ts src/tests/unit/api/riderLocationRoute.test.ts
```

Expected: all PASS, including: history row carries `restaurant_id`; a tenant mismatch returns 401/403; the rate-limit key contains the tenant; the anon SELECT policy is untouched (code review, no policy edit).

---

### Task 9: Handback OTP and route-polyline helpers

**Files:**
- Modify: `src/app/actions/returnOtpActions.ts`
- Modify: `src/lib/orderRoute.ts`
- Test: `src/tests/unit/actions/returnOtpActions.test.ts`, `src/tests/unit/lib/orderRoute.test.ts` (create if absent)

- [x] **Step 1: Convert `returnOtpActions.ts`**

Admin path: `requireTenantId()` then `tenantDb(tenantId)` for `order_return_otps` and `order_returns`. Rider path: `verifyRiderToken` + `resolveRiderTenantId(session.restaurantId)` then tenantDb. Keep the ownership check (`ret.rider_id === session.session.id`) and the attempt/lockout logic unchanged. Rate-limit keys stay order-id based (UUIDs are globally unique).

- [x] **Step 2: Convert `orderRoute.ts`**

`ensureOrderRoutePolyline(tenantId, orderId)`: read the order through `tenantDb(tenantId)`, use `getTenantCoordinates(tenantId)` as the origin, and write the polyline through `tenantDb(tenantId).update('orders', …)`. Update call sites in `riderActions.server.ts` and `ownerActions.ts`.

- [x] **Step 3: Targeted tests**

```bash
npx vitest run src/tests/unit/actions/returnOtpActions.test.ts src/tests/unit/lib/orderRoute.test.ts
```

Expected: all PASS, including a rider from B cannot read or stamp A's return OTP.

---

### Task 10: Owner dispatch, batch RPCs and rider push

**Files:**
- Modify: `src/app/actions/ownerActions.ts`
- Create: `src/lib/refundRecovery.ts`
- Modify: `src/lib/riderPush.ts`
- Modify: `src/app/actions/adminActions.ts` (call site)
- Modify: `src/app/actions/pushSubscriptionActions.ts`
- Test: `src/tests/unit/actions/ownerDispatch*.test.ts`, `riderPush.test.ts`, `pushTriggers.test.ts`, `batchSurvivor.test.ts`

- [x] **Step 1: Extract refund recovery to its own P5-labelled file**

Move `runRefundRecovery` and its private helpers from `ownerActions.ts` to `src/lib/refundRecovery.ts`. Keep `recoverStuckRefunds` and `runRefundRecovery` as thin re-exports in `ownerActions.ts` so the cron route and tests keep working. The new file is the only owner-side cross-tenant fan-out; allowlist it as `P5 (cron fan-out)` in Task 13.

- [x] **Step 2: Convert owner rider/order surfaces**

Use `requireTenantId()` at the top of each exported action and `tenantDb(tenantId)` for `orders`, `order_returns`, `order_pickup_otps`, `batches`, `rider_settlements`. Functions: `acceptOrder`, `markFoodReady`, `dispatchOrder`, `markDeliveredByOwner`, `ownerConfirmDelivery`, `bookForRapido`, `unbookRapido`, `getBatchRecommendations`, `combineAndDispatch`, `getLostBatchAlerts`, `getAutoCompletedOrders`, `combineHeldPair`, `getWeeklyRiderPayouts` (Task 11 may finish the settlement part). Keep `riders` reads raw (global identity), but assert the rider has an active membership in the current tenant before dispatching.

- [x] **Step 3: Update the batch RPC calls**

`combineAndDispatch` and `combineHeldPair` call `tenantDb(tenantId).rpc('join_batch' | 'join_batch_held_pair', { ... })`; the wrapper injects `p_restaurant_id`. Remove the `as any` cast around the RPC name.

- [x] **Step 4: Filter rider push by membership**

`notifyRidersOfOrder(tenantId, orderId)`:

1. Read the order through `tenantDb(tenantId)`.
2. Read active memberships through `tenantDb(tenantId).select('rider_memberships', 'rider_id')` where `status='active'`.
3. Read `push_subscriptions` raw `.in('rider_id', riderIds)`; return early when the list is empty.
4. Deliver as today; dead-token cleanup unchanged.

Update both call sites (`ownerActions`, `adminActions`) to pass the tenant.

- [x] **Step 5: Require membership for push registration**

`savePushSubscription` / `deletePushSubscription` use `getRiderSession()`; reject when `session.rider.restaurantId` is null. Registration remains token-keyed; delivery is membership-filtered.

- [x] **Step 6: Targeted tests**

```bash
npx vitest run src/tests/unit/actions/ownerDispatchOtp.test.ts src/tests/unit/actions/ownerSearchDispatch.test.ts src/tests/unit/lib/riderPush.test.ts src/tests/unit/actions/pushTriggers.test.ts src/tests/unit/actions/batchSurvivor.test.ts
```

Expected: all PASS, including: only A members receive A's push; B's subscription is never selected; a cross-tenant batch pair is rejected by the RPC.

> **Task 10 deviations (2026-11-28):** `recoverStuckRefunds`/`runRefundRecovery` are thin wrapper functions rather than literal re-exports so the `'use server'` boundary keeps a valid action signature; `refundRecovery.ts` was added to `DEBT_ALLOWLIST` as `P5 (cron fan-out)` in this task because R1 cannot pass otherwise (Task 13 keeps that entry and removes the P3 ones). Additional owner actions that touch tenant tables (`getOrdersForOwner`, `getConfirmedOrders`, `getOrderPickupOtp`, `getPendingReturnOrderIds`, `confirmFoodReturn`, `forceCloseReturn`) were converted too, so Task 13 can drop the file from the allowlist. Unit tests prove A-only push delivery and B subscription exclusion; the cross-tenant batch-pair rejection is proved against the live RPC in the Task 14 tenancy suite.

---

### Task 11: Settlements — tenant re-key and rider status

**Files:**
- Modify: `src/app/actions/settlementActions.ts`
- Modify: `src/app/actions/ownerActions.ts` (`getWeeklyRiderPayouts`)
- Test: `src/tests/unit/actions/settlementActions.test.ts`, `src/tests/integration/settlement-atomic.test.ts`

- [x] **Step 1: Resolve the tenant at the top of every settlement action**

Admin actions use `requireTenantId()`. Rider status uses `verifyRiderSession()` + `resolveRiderTenantId(session.restaurantId)`. Reject when the rider claim does not match the path tenant.

- [x] **Step 2: Scope every query**

`rider_settlements`, `orders`, `order_returns` through `tenantDb(tenantId)`. The overlap check, delivered-order query, active-order check, cancelled-after-pickup query and return-leg query all include the tenant filter via tenantDb.

- [x] **Step 3: Re-key the in-flight map**

`const flightKey = `${tenantId}:${riderId}:${weekStart}`;`

- [x] **Step 4: Call the 9-arg RPC**

`tenantDb(tenantId).rpc<number>('settle_rider_week', { p_rider_id, p_week_start, p_week_end, p_total_deliveries, p_total_earnings, p_total_bonus, p_total_amount, p_notes })`; the wrapper injects `p_restaurant_id`. Remove the `as any` cast.

- [x] **Step 5: Convert `getWeeklyRiderPayouts`**

Orders and `rider_settlements` through `tenantDb(tenantId)`; rider names from global `riders`. The week calculation stays unchanged.

- [x] **Step 6: Targeted tests**

```bash
npx vitest run src/tests/unit/actions/settlementActions.test.ts
npx vitest run --config vitest.integration.config.ts src/tests/integration/settlement-atomic.test.ts
```

Expected: unit PASS; integration PASS when the DB is configured (record the skip when it is not).

---

### Task 12: Admin and rider UI

**Files:**
- Modify: `src/app/admin/riders/page.tsx`
- Modify: `src/components/admin/RiderManagementClient.tsx`
- Modify: `src/app/rider/login/page.tsx`
- Modify: `src/app/rider/dashboard/page.tsx`

> **Task 12 close-out (2026-11-28):** implemented in `2ddeb2b`, blockers from the quality review fixed in `4f7e757` (tenant-path login now reaches the join form when the rider has zero memberships; reopening the Join Code modal no longer rotates a live code; the admin switch/count track `membership_status`, not global `is_active`). `src/app/admin/riders/page.tsx` needed no edit — it already forwards `getAllRiders()` rows. Targeted 5 suites 174/174; lint 0 errors; typecheck and build exit 0.

- [x] **Step 1: Admin rider page**

`getAllRiders` now returns membership rows. Render the membership status and a `Disconnect` action; keep the existing add-rider modal. Add a `Join code` button that calls `createRiderJoinCode`, shows the six-digit code with the 10-minute expiry, and lets the owner revoke/replace it by generating again.

- [x] **Step 2: Rider login/dashboard**

`loginRider` returns `requiresMembership: true` for identity-only sessions. The dashboard renders a join-code form (`redeemRiderJoinCode`) instead of the order board until a membership exists; after success, re-mint the token (the action returns the new token) and reload the dashboard. If the path tenant differs from `rider.restaurantId`, show the same join/disconnect guidance (a rider active elsewhere must disconnect before redeeming this tenant's code). Keep the existing login form and error styling.

- [x] **Step 3: Smoke the UI paths**

```bash
npm run lint
npm run typecheck
```

Expected: exit 0. No new design-system work; reuse existing components/classes.

---

### Task 13: Static gate — remove P3 debt

**Files:**
- Modify: `scripts/check-tenant-scoping.mjs`

> **Task 13 close-out (2026-11-28):** committed `01da8a9`. R3 is receiver-aware because six legitimate call sites use a `tenantDb` alias (`ownerActions` ×3, `riderActions.server.ts` `scope.db`, `settlementActions`, `riderLocationWrite`); it trusts bare `const x = tenantDb(` bindings and bound properties (`db: tenantDb(`), refuses any name also assigned `supabaseAdmin`, parses nested/whitespace `.rpc<T>(` forms, and judges untrusted receivers by their own argument span. `verify:static` PASS R1/R2/R3/R9 + all HUNT gates. Negative check reproduced: injected unscoped `rider_settlements` read → `FAIL R1 ... riderManagementActions.ts:70`; reverted → PASS.

- [x] **Step 1: Extend the gate's table/RPC lists**

Add `rider_memberships`, `rider_join_codes`, `rider_settlements`, `rider_locations` to `TENANT_TABLES`; add `deliver_order`, `record_rider_location`, `settle_rider_week`, `join_batch`, `join_batch_held_pair`, `redeem_rider_join_code`, `disconnect_rider_membership` to `TENANT_RPCS`.

- [x] **Step 2: Remove the P3 allowlist entries**

Remove `ownerActions.ts`, `returnOtpActions.ts`, `riderActions.server.ts`, `settlementActions.ts`, `orderRoute.ts`, `riderLocationWrite.ts`, `riderPush.ts`. Add `src/lib/refundRecovery.ts` as `P5 (cron fan-out)`. Keep the P4/P5/P6 entries.

- [x] **Step 3: Run the gate**

```bash
npm run verify:static
```

Expected: `PASS R1`, `PASS R2`, `PASS R3`, `PASS R9`, plus the pre-existing HUNT gates. Exit 0.

- [x] **Step 4: Negative check**

Temporarily add an unscoped `supabaseAdmin.from('rider_settlements')` read to a scratch copy of a converted file; the gate must fail. Revert the scratch edit.

Expected: gate fails with the injected line, then passes again after revert.

---

### Task 14: Unit-test remediation and full unit suite

**Files:**
- Modify: every unit suite that mocks `@/lib/supabaseAdmin` or `@/lib/auth` for a converted rider action
- Modify: `src/tests/unit/lib/tenantDb.test.ts`

> **Task 14 close-out (2026-11-28):** committed `f56720a` (test-only, 14 files). Full suite with `LD_LIBRARY_PATH=/tmp/opencode/pg-libs`: **326/326 files, 2874/2874 tests passed, 708.81s**, no skips added, no production file changed. Five extra red suites (owner-* actions) had drifted from the earlier owner-action conversions and were fixed in the same commit; no genuine source bugs found.

- [x] **Step 1: Update rider session mocks**

Every mocked `verifyRiderToken` session gains `restaurantId: 'tenant-a'` (or the fixture tenant). Identity-only tests use `restaurantId: null` and assert tenant actions reject.

- [x] **Step 2: Update tenantDb chains**

Add the leading `.eq('restaurant_id', …)` to fake select/update/delete chains. `upsert` receives an array and injects `restaurant_id`. RPC assertions include the injected `p_restaurant_id`.

- [x] **Step 3: Replace `Date.now()` epoch expectations**

Assert `bump_rider_token_version` / `bump_rider_membership_version` calls instead of numeric `token_version` values. `rg "token_version: Date.now" src` must return nothing.

- [x] **Step 4: Full unit suite**

```bash
npm run test
```

Expected: whole suite green, no unhandled errors, no new suite-level skips. Record the head count (`tests passed`). Use `LD_LIBRARY_PATH=/tmp/opencode/pg-libs` on this box so `bootstrapReplay` can load libpq/libicu/libssl.

---

### Task 15: A-vs-B rider and settlement isolation (integration, live DB)

**Files:**
- Create: `src/tests/integration/tenancy/rider-isolation.test.ts`
- Modify: `src/tests/integration/tenancy/tenant-helpers.ts`

> **Task 15 close-out (2026-11-28):** committed `7235e30` (`rider-isolation.test.ts` 987 lines + `tenant-helpers.ts` fixtures). **15/15 live tests pass**, re-run clean (idempotent, `afterAll` deletes the tenants and asserts zero rows). All 12 matrix items are covered, including live push selection (mocked `web-push` transport, real membership/subscription queries): A-order → only A1, B-order → only B1, disconnected A2 excluded. Negative evidence recorded per case (B orders deep-equal, membership rows byte-identical, code rows unchanged, zero B location rows, A+B batch rejected with no batch row, settlement totals 40/60 in separate rows, pre-disconnect JWT stops verifying). No production bugs found.

- [x] **Step 1: Add rider fixtures**

`tenant-helpers.ts`: `seedRider(admin, label)` creates a global rider; `seedMembership(admin, tenantId, riderId, status='active')` inserts/upserts; `seedJoinCode(admin, tenantId, hash, expiresAt)`; `cleanupRiderFixtures(admin, tenantId, riderId)` deletes memberships/join codes/locations/settlements/offer rejections before the rider. Keep the TAG-prefix pattern.

- [x] **Step 2: Implement the matrix**

`rider-isolation.test.ts` must cover (numbers map to the VC they prove — VC-1..VC-9):

1. (VC-1a) `rider_one_active_membership` rejects a second active membership (`23505`); the rider still has exactly one active row.
2. (VC-1b/VC-2) Join code: the valid redeem consumes the code and creates the membership; wrong tenant, expired, consumed and revoked redeems each return `success:false`, create **no membership row**, and leave the code row unchanged; a failed redeem by a rider active elsewhere leaves **both** membership rows byte-identical (status/ended_at/token_version); a second live code for the same tenant fails the partial unique.
3. (VC-1c) Disconnect then re-redeem the same tenant reactivates the **existing** membership row id (no duplicate), with a bumped epoch.
4. (VC-4) A rider cannot accept B's order; B's row is re-fetched and deep-compared unchanged (`rider_id`, `order_status`, `rider_earning`); the same rider then accepts A's own unassigned order successfully in the same run (no collateral lock).
5. (VC-4) `getOffersForRider` returns only A's unassigned orders; B's order is absent.
6. (VC-4) A rider cannot start/pickup/deliver/hand-back B's order; B's order status and rider fields are unchanged after each attempt.
7. (VC-6) `record_rider_location` writes a `rider_locations` row stamped with A's `restaurant_id`; the same rider's B-tenant RPC call is rejected.
8. (VC-4/§E2 #6) `join_batch` rejects an A+B pair; A+A succeeds and stamps `batches.restaurant_id`.
9. (VC-7) Settlement: A's settlement excludes B's delivered order; the same rider+week settles independently in A and B (two rows); the 9-arg RPC rejects a rider with no membership in the tenant.
10. (VC-9) Mid-delivery disconnect is blocked (`P0001`) and the membership stays `active`; after the order is delivered, disconnect succeeds, bumps `mtv`, and the pre-disconnect JWT no longer passes `verifyRiderToken`.
11. (VC-8) Push filtering: only A's active members are selected for A's order (unit-level is acceptable if the live push path is impractical; state which).
12. (VC-3) An identity-only rider token (no `restaurant_id` claim) cannot accept A's order.

Use explicit 20 s timeouts for live round-trips. No `test.skip` without an `isDBConfigured` guard.

- [x] **Step 3: Run the suite**

```bash
npx vitest run --config vitest.integration.config.ts src/tests/integration/tenancy/rider-isolation.test.ts
```

Expected: all implemented cases PASS. If `isDBConfigured` is false, the file skips explicitly and the completion report says so.

---

### Task 16: Integration-suite compatibility sweep

**Files:**
- Modify: `src/tests/integration/**` except `tenancy/**`

> **Task 16 close-out (2026-11-28):** committed `ae6e7b5` (6 integration files). Baseline 8 failed / 104 passed / 37 skipped → final **26/26 runnable files green, 112 passed / 0 failed / 37 skipped, exit 0** (70.77s, independently re-run). All failures were P3 fixture drift: active memberships for `batch_held_pair_rpc`/`join-offline-guard`/`delivery-proof-invariant`, `restaurantId` on mocked rider sessions in `cod/owner-lifecycle`/`trial-polish-behavior`, and real-arity args for the anon denial probes in `rls/rpc-lockdown` (revocation assertions kept strict). No route stubs were needed. Residual skips are unchanged from P2: 35 live-license env tests, 1 by-design RPC probe, 1 machine-gated Vertex test.

- [x] **Step 1: Add membership fixtures to rider-touching suites**

At minimum: `settlement-atomic.test.ts`, `rider-auth-integration.test.ts`, `cod/owner-lifecycle.test.ts`, `trial-polish-behavior.test.ts`, `lifecycle/full-lifecycle.test.ts`, `tracking-pipeline-rpc.test.ts`, `batch_held_pair_rpc.test.ts`, `join-offline-guard.test.ts`, `delivery-proof-invariant.test.ts`. Every rider used by a tenant-scoped action needs an active membership in that tenant and a token minted with `restaurant_id`/`mtv`.

- [x] **Step 2: Update RPC arguments**

Add `p_restaurant_id` to `deliver_order`, `record_rider_location`, `settle_rider_week`, `join_batch`, `join_batch_held_pair` calls. Add `restaurant_id` to `rider_settlements`/`rider_locations` fixtures.

- [x] **Step 3: Run the sweep**

```bash
npx vitest run --config vitest.integration.config.ts
```

Expected: tenant-related failures gone. Acceptable residuals, reported verbatim: 35 live-license tests (central-license env absent), Google Routes 403 on real checkout, 1 by-design RPC probe, 1 machine-gated Vertex test. Do not present any residual as P3-caused or P3-fixed.

---

### Task 17: Tier-3 verification, docs, commit

**Files:**
- Modify: `GOAL.md`, `AGENTS.md`

> **Task 17 close-out (2026-11-28):** Tier-3 ran on the final code tree and exited 0: lint **0 errors / 9 pre-existing warnings**, typecheck exit 0, `verify:static` PASS (R1/R2/R3/R9 + HUNT), unit **2874/2874 in 326/326 files** with `LD_LIBRARY_PATH=/tmp/opencode/pg-libs`, build exit 0. Full integration re-ran independently at **26/26 runnable files, 112 passed / 0 failed / 37 skipped**, exit 0. `GOAL.md` and `AGENTS.md` now carry the M5 migration/schema/JWT/action/VC evidence, commit range, one-time re-login note, apex join-path limitation, and the P4+ scope. Commits were split more granularly than the suggested four (schema `9331ed1`, types `e528ae2`, gatekeeper `bb1d22a`, JWT `4c0300a`, feature commits `27c06db`-`207d6d6`, UI `2ddeb2b`+`4f7e757`, gate `01da8a9`, tests `f56720a`/`7235e30`/`ae6e7b5`, docs `dd085e7`/`490b1b1`/`4254a2f`/final docs commit); the final tree passed tier-3 and the full integration run, so no red tree was committed, and Tasks 11–17 were each re-verified in this session. Final self-check: tree clean except the pre-existing untracked `docs/plans/.opencode/`; `token_version: Date.now` absent; the only raw rider-table `supabaseAdmin` calls are in integration test fixtures, not converted production files.

- [x] **Step 1: Tier 3**

```bash
npm run lint && npm run typecheck && npm run verify:static && npm run test && npm run build
```

Expected: all five green. A green targeted subset is **not** tier 3. Record the unit head count and any pre-existing warnings.

- [x] **Step 2: Integration gate**

```bash
npx vitest run --config vitest.integration.config.ts
```

Expected: exit 0 with the residual skips from Task 16 recorded verbatim. If the DB env is absent, state that explicitly; do not claim a green run.

- [x] **Step 3: Update `GOAL.md` and `AGENTS.md` "Current State"**

Record: M5 migration names, membership/join-code schema, rider JWT claim change, converted action list, A-vs-B counts, tier-3 result, integration result, commit hashes, and the remaining P4/P4.5/P5/P6 scope. Update the "verified" date to 2026-11-23 (or the actual completion date). Note the one-time rider re-login caused by the new claims.

- [x] **Step 4: Commit**

One commit for the migrations + gatekeeper/types, one for auth/join-code/actions, one for tests, one for docs. Do not commit a red tree. Suggested messages:

```text
feat(mt): M5 rider memberships and tenant-aware rider RPCs
feat(mt): tenant-scoped rider actions, locations, push and settlements
test(mt): rider/settlement A-vs-B isolation and fixture sweep
docs(mt): P3 evidence and current state
```

- [x] **Step 5: Final self-check**

```bash
git status --short
git log --oneline -5
rg "token_version: Date.now" src || true
rg "supabaseAdmin\\s*\\.\\s*from\\(\\s*['\"](rider_settlements|rider_locations|rider_memberships|rider_join_codes)" src || true
```

Expected: clean tree; the two `rg` commands return nothing in converted files; the only raw rider-table access is inside `tenantDb.ts` and the P5-labelled `refundRecovery.ts` (which touches orders, not rider tables).

---

## Risks and rollbacks

| Risk | Mitigation |
|---|---|
| Live `rider_locations.restaurant_id NOT NULL` conflicts with a nullable repo column | Task 0 records it; Task 1 uses `ADD COLUMN IF NOT EXISTS` + guarded `SET NOT NULL`; never drop the live column |
| Legacy 4-arg `deliver_order` overload has an unknown signature | Task 0 records `pg_get_function_identity_arguments`; Task 2 drops only exact signatures; stop for approval if unknown |
| Partial unique blocks a rider who is active in another tenant | Redeem maps `23505` to "disconnect first"; owner UI shows the current membership; no automatic cross-tenant disconnect |
| Existing rider sessions break on deploy | Expected one-time re-login; documented in Task 17; no silent fallback to claim-less tokens in production |
| `ownerActions.ts` still has raw refund-recovery queries | Extracted to `src/lib/refundRecovery.ts` (P5-labelled); gate bites on the rest of the file |
| Settlement backfill cannot map legacy rows | Guarded `SET NOT NULL`; unique index still works with null legacy rows; M9 enforces NOT NULL later |
| Integration DB unavailable | Explicit skip + report; never claim a green integration run without the output |

**Rollback:** migrations are additive except the settlement index swap and legacy RPC drops. Keep the old index/RPC definitions in the migration comments; to roll back, recreate the old index/signatures and revert the code in the same deployment. Do not delete rider rows.
