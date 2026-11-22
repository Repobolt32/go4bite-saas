# Multi-Tenant SaaS — P1 Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One codebase serves two restaurants from one database on path slugs (`/<slug>`), with tenant-scoped menu reads and one tenant-scoped admin mutation, enforced by a static gate and an A-vs-B integration suite.

**Architecture:** Path-based tenancy (proxy rewrites `/<slug>/...` → `/...` and sets `x-go4bite-tenant`). Tenant identity comes only from that server-set header. `requireTenant()` resolves slug → `restaurants` row; `tenantDb(tenantId)` is the scoped Supabase wrapper that makes the safe path the easy path. P1 converts exactly one vertical slice (customer menu read + `toggleCategoryActive`); everything else is converted in P2+.

**Tech Stack:** Next.js 16 (named-export `proxy`), Supabase Postgres (110 existing migrations + M1–M3), supabase-js 2.x, Vitest (unit = jsdom `vitest.config.ts`; integration = node `vitest.integration.config.ts`), Node static-gate scripts.

**Source spec:** `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md` — §0.1 (pre-flight), §0.2 (locked decisions), §B (schema/migrations), §C (tenant resolution), §E (tests), §9 (build order). Read it first; this plan implements **P1 only**.

## Goal session contract

Paste into `goal_set` (fields match the goal tools exactly):

```text
objective: Execute docs/plans/2026-11-11-multi-tenant-saas-PLAN.md (P1 only) task-by-task in order: Task 0 DB pre-flight (approval-gated) through Task 11 final verification, ending with the 3 tenant migrations, tenant libs, slug proxy, tenant-scoped storefront menu, toggleCategoryActive pilot, A-vs-B integration suite, and static tenant-scoping gate all committed and green.
successCriteria: VC-1..VC-10 in this plan's "P1 Verification Criteria" table are each proven by their named check; `npm run lint`, `npm run verify:static`, `npm run test`, and `npm run build` pass; tenancy integration suite passes (or skips only when the DB env is absent, recorded explicitly); Task 0 destructiveness was explicitly approved or skipped per plan.
constraints: P1 only — do not start P2+ work; never edit docs/plans/2026-10-30-multi-tenant-saas-REPORT.md; do not run the destructive DB reset without explicit user approval; do not delete or move files; one commit per task; stop and report on any red verification instead of skipping a tier.
maxTurns: 80
maxTokens: 500000
maxDurationMs: 21600000
```

Budget rationale: the plan file is ~82 KB (~21k tokens). Each task reads a bounded file slice plus runs tests, so ~25–40k tokens/task across 12 tasks ≈ 300–480k; 500k leaves headroom for one retry per task. Raise `maxTokens` if the runner compacts aggressively or the integration DB is available (live tests add output).

**Long-run protocol (goal mode):**

1. Execute Tasks 0→11 strictly in order; one task per checkpoint. Never batch two tasks into one turn.
2. After each task: update its checkboxes, run that task's `Expected:` check, commit, then emit one checkpoint line: `Task N: PASS — files, tests, next`.
3. On red: fix inside the same task; if still red, stop and report the exact failing command + output. Do not advance.
4. Task 0 is an approval gate: stop and ask before any destructive command; if declined, apply M1–M3 additively after inspecting the live `provision_tenant` signature.
5. Read only the task section being executed (plus the files it names) — never re-read the whole plan per task.
6. If a subagent is used, give it exactly one task section and its file list, not the full plan.

**Repo snapshot facts (verified 2026-11-11, re-verify line numbers while editing):**

- 110 migrations; latest `20261031000001_owner_delivery_override.sql`. 107/110 use `YYYYMMDDHHMMSS_name.sql`; three 8-digit stragglers exist — new files use the 14-digit form.
- `restaurants` has `id UUID PK`, `latitude/longitude NUMERIC`, and legacy license columns `restaurant_id TEXT UNIQUE`, `active`, `plan_expiry`. **No** `slug/status/timezone/currency/custom_domain` yet.
- `categories`, `menu_items`, `items`, `variations`, `addon_items`, `attributes` have **no** `restaurant_id`. `addon_groups` + `taxes` already have nullable `restaurant_id`. `offers` has none, and its unique index is global: `offers_one_active_per_type_key ON offers (type) WHERE active`.
- No `restaurant_settings_v2` exists. `restaurant_settings` is the singleton (`id INTEGER CHECK (id = 1)`).
- Repo style for SECURITY DEFINER RPCs: `SET search_path = public`, `REVOKE ALL ... FROM PUBLIC, anon, authenticated`, `GRANT EXECUTE ... TO service_role` (see `20260920000002_idempotency_hours_min_order_settlement.sql:30-148`). Revoking only `anon, authenticated` is insufficient — default grants go to `PUBLIC`.
- `src/types/database.types.ts` is hand-maintained (no gen script); edit it manually when migrations add columns.
- Migrations are applied by `node scripts/apply_migrations.mjs` (explicit file allowlist, reads `SUPABASE_DB_URL`) or `npx supabase db push --db-url "$SUPABASE_DB_URL"`. From-zero replay check: `node scripts/replay-migrations.js` (embedded Postgres with pg_cron/auth stubs, prints `REPLAY-OK`).
- Integration tests are REST-based (`NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SECRET_KEY`/`SUPABASE_SERVICE_ROLE_KEY`), `describe.skipIf(!isDBConfigured)`, serial (`fileParallelism: false`). CI never applies migrations and fails the integration job only if zero tests pass.
- Admin JWT today: `{ role: 'admin', token_version }` — **no** `restaurant_id` claim (that lands in P4). P1 isolates by query scoping only; the session-tenant assert is P4.
- `src/lib/homeMenu.ts` uses the **anon** client and is imported only by `src/app/page.tsx`. `unstable_cache` key is `['home-menu', NEXT_PUBLIC_RESTO_ID ?? 'default']`, `revalidate: 60`, tag `'menu'`. Nothing calls `revalidateTag` today.
- `toggleCategoryActive` (`src/app/actions/adminActions.ts:799-817`) is the simplest admin mutation (one update, no reads, no `.select()`).

**Deploy/runtime constraints:**

- Root `/` has no tenant and would 404. Keep a **transitional dev/CI bridge** in `page.tsx` (when `NEXT_PUBLIC_RESTO_ID` is set and no slug is present, resolve that legacy id) so the existing E2E smoke gate stays green; P6 removes it and runs the slug cutover. This bridge is the ONLY `NEXT_PUBLIC_RESTO_ID` use this phase adds.
- `supabaseAdmin` uses the service key and bypasses RLS. Never claim RLS protects server actions; isolation in P1 comes from query scoping only.

## P1 Verification Criteria (behavior, not implementation)

| VC | Behavior that must be true | Executable check |
|---|---|---|
| VC-1 | Provisioning creates exactly one active tenant; duplicate and invalid slugs are rejected | Task 1/9 integration (`provision_tenant`) |
| VC-2 | Menu reads are tenant-scoped: A sees only A's categories/items, B only B's | Task 7 unit + Task 9 integration |
| VC-3 | An admin write for A cannot read or mutate B's rows; payload carries A's `restaurant_id` | Task 3/8 unit + Task 9 A-vs-B |
| VC-4 | Two tenants can each hold an active offer of the same type simultaneously | Task 3/9 dual-active-offer test |
| VC-5 | Per-tenant settings (delivery/prep/min-order) are independent | Task 2/9 settings test |
| VC-6 | `/<slug>/...` rewrites to internal paths and stamps `x-go4bite-tenant`; forged tenant headers are stripped; reserved/apex paths pass through | Task 6 proxy unit tests |
| VC-7 | Unknown or non-active tenant yields `notFound()`/`TenantResolutionError`, never another tenant's data | Task 4/7 unit tests |
| VC-8 | Static gate fails on an injected unscoped tenant-table access and passes on converted code | Task 10 self-test |
| VC-9 | Migrations apply cleanly from zero (`REPLAY-OK`) and against the rebuilt DB | Task 0/1–3 |
| VC-10 | No regressions: lint, full unit suite, and production build green; existing root E2E smoke stays green via the bridge | Task 11 |

## Non-goals (P2+, do not do here)

Order-graph tenancy (M4), rider memberships (M5), accounts/JWT rewrite (M6–M7 / P4), RLS anon revokes + NOT NULL enforcement (M8–M9 / P5), audit events (M11), POS (M12), per-tenant branding/manifest, full E2E slug cutover, deleting legacy singletons (M10).

## File map

| Action | Path | Responsibility |
|---|---|---|
| Create | `supabase/migrations/20261111000000_tenant_registry.sql` | M1: restaurants slug/status/timezone/currency/custom_domain + slug indexes + `provision_tenant` RPC |
| Create | `supabase/migrations/20261111000001_restaurant_settings_v2.sql` | M2: per-tenant settings table |
| Create | `supabase/migrations/20261111000002_catalog_tenancy.sql` | M3: catalog `restaurant_id` + indexes + offers unique-index swap + guarded backfill |
| Modify | `scripts/apply_migrations.mjs` | add M1–M3 to the execution allowlist |
| Modify | `src/types/database.types.ts` | hand-add new columns/tables types |
| Create | `src/lib/tenantSlug.ts` | edge-safe constants: header name, reserved slugs, slug regex, normalizer |
| Create | `src/lib/tenant.ts` | `resolveTenantBySlug`, `requireTenant`, `requireTenantId`, `assertTenantMatchesSession`, legacy bridge |
| Create | `src/lib/tenantDb.ts` | scoped Supabase wrapper (select/selectById/insert/update/delete/rpc) |
| Modify | `src/proxy.ts` | strip forged headers, resolve slug, rewrite, slug-preserving admin redirects, widened matcher |
| Modify | `src/lib/homeMenu.ts` | server-side tenant-scoped read, per-tenant cache key/tag |
| Modify | `src/app/page.tsx` | `requireTenant()` + bridge + `notFound()` |
| Modify | `src/app/actions/adminActions.ts` | `toggleCategoryActive` through `tenantDb` |
| Create | `src/tests/unit/lib/tenant.test.ts` | tenant resolver unit tests |
| Create | `src/tests/unit/lib/tenantDb.test.ts` | gatekeeper unit tests |
| Create | `src/tests/unit/lib/proxy-tenant.test.ts` | proxy tenant resolution tests |
| Modify | `src/tests/unit/lib/middleware.test.ts` | fake request gains `headers` |
| Rewrite | `src/tests/unit/lib/homeMenu.test.ts` | mock `supabaseAdmin`, assert tenant filters |
| Modify | `src/tests/unit/actions/adminActions.test.ts` | mock `@/lib/tenant` + `@/lib/tenantDb`, add isolation asserts |
| Create | `src/tests/integration/tenancy/tenant-helpers.ts` | shared fixture (auto-excluded via `**/*-helpers.ts`) |
| Create | `src/tests/integration/tenancy/menu-isolation.test.ts` | M1–M3 acceptance + A-vs-B matrix (menu/offers/admin write/settings) |
| Create | `scripts/check-tenant-scoping.mjs` | static gates R1–R3 + debt allowlist |
| Modify | `package.json` | `verify:static` runs the new gate |

---

### Task 0: Pre-flight — reconcile the shared database (APPROVAL GATE)

**Context:** The live/test project (`bgwzvaprkorvfzxdigpj`) already contains out-of-band SaaS objects (REPORT §0.1 #2), and its `provision_tenant` signature differs from this plan. REPORT §0.2 locked decision #1: reset and rebuild. This destroys data. **Ask the user for explicit confirmation before any destructive command. If declined, skip to Task 1 and reconcile M1–M3 manually (they are additive; inspect the live `provision_tenant` signature first — do not assume it matches this plan).**

**Files:** none (ops).

- [ ] **Step 1: Take a schema-only reference dump**

```powershell
New-Item -ItemType Directory -Force docs/db-snapshots | Out-Null
npx supabase db dump --db-url "$env:SUPABASE_DB_URL" --schema public -f docs/db-snapshots/2026-11-11-live-schema.sql
```

Expected: file created, non-empty.

- [ ] **Step 2 (AFTER USER CONFIRMATION): reset the project**

Dashboard path (recommended for a hosted project): Project → Settings → Database → **Reset database** (enter the DB password). Destructive SQL alternative:

```sql
DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
GRANT ALL ON SCHEMA public TO postgres, service_role;
```

- [ ] **Step 3: Replay the repo migrations onto the clean project**

```powershell
npx supabase db push --db-url "$env:SUPABASE_DB_URL"
```

Expected: all 110 repo migrations applied without error. Verify:

```powershell
node -e "const {createClient}=require('@supabase/supabase-js');const c=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SECRET_KEY);c.from('restaurants').select('id',{count:'exact',head:true}).then(r=>console.log('restaurants rows:',r.count))"
```

Expected: `restaurants rows: 0`.

- [ ] **Step 4: From-zero replay proof**

```powershell
node scripts/replay-migrations.js
```

Expected: ends with `REPLAY-OK`.

---

### Task 1: M1 — tenant registry migration + `provision_tenant` RPC

**Files:**
- Create: `supabase/migrations/20261111000000_tenant_registry.sql`
- Modify: `scripts/apply_migrations.mjs`
- Test: `src/tests/integration/tenancy/tenant-helpers.ts`, `src/tests/integration/tenancy/menu-isolation.test.ts` (provisioning cases)

- [ ] **Step 1: Write the failing integration test (provisioning cases)**

Create `src/tests/integration/tenancy/tenant-helpers.ts` with exactly:

```ts
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
export const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
export const isDBConfigured = Boolean(
  supabaseUrl &&
    !supabaseUrl.includes('your-project') &&
    serviceKey !== '' &&
    serviceKey !== 'placeholder' &&
    serviceKey !== 'test-secret-key'
);

export function makeAdmin(): SupabaseClient {
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function tenantTag(): string {
  return `zzmt${Date.now().toString(36)}`;
}

export async function provisionTenant(
  admin: SupabaseClient,
  slug: string,
  name: string
): Promise<string> {
  const { data, error } = await admin.rpc('provision_tenant', { p_slug: slug, p_name: name });
  if (error) throw new Error(`provision_tenant failed: ${error.message}`);
  return data as string;
}
```

Create `src/tests/integration/tenancy/menu-isolation.test.ts` with exactly:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { makeAdmin, isDBConfigured, tenantTag, provisionTenant } from './tenant-helpers';
import type { SupabaseClient } from '@supabase/supabase-js';

const tag = tenantTag();
const slugA = `zz-a-${tag}`;
const slugB = `zz-b-${tag}`;

describe.skipIf(!isDBConfigured)('multi-tenant menu isolation (live)', () => {
  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  const createdTenants: string[] = [];

  beforeAll(async () => {
    admin = makeAdmin();
    tenantA = await provisionTenant(admin, slugA, `${tag} A`);
    tenantB = await provisionTenant(admin, slugB, `${tag} B`);
    createdTenants.push(tenantA, tenantB);
  });

  afterAll(async () => {
    if (!isDBConfigured || createdTenants.length === 0) return;
    const { count } = await admin
      .from('restaurants')
      .select('id', { count: 'exact', head: true })
      .in('id', createdTenants);
    expect(count ?? -1).toBe(0);
  });

  it('provisions two tenants by slug', async () => {
    const { data, error } = await admin
      .from('restaurants')
      .select('id, slug, status')
      .in('slug', [slugA, slugB]);
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
    expect(data?.map((r) => r.status)).toEqual(['active', 'active']);
  });

  it('rejects a duplicate slug', async () => {
    const { error } = await admin.rpc('provision_tenant', { p_slug: slugA, p_name: 'dup' });
    expect(error).not.toBeNull();
  });

  it('rejects an invalid slug', async () => {
    const { error } = await admin.rpc('provision_tenant', { p_slug: 'Bad_Slug!', p_name: 'x' });
    expect(error).not.toBeNull();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/tenancy/menu-isolation.test.ts
```

Expected: FAIL — `provision_tenant failed: Could not find the function public.provision_tenant` (schema-cache error). If the file reports as skipped instead, `isDBConfigured` is false — fix the DB env before continuing.

- [ ] **Step 3: Write the migration**

Create `supabase/migrations/20261111000000_tenant_registry.sql` with exactly:

```sql
-- M1: tenant registry. Additive + replay-safe; restaurant-neutral (no seeded tenants).
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS slug TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS custom_domain TEXT;

-- Drift fix (REPORT §3): onboardingActions.ts + database.types.ts expect these
-- local plan columns; no repo migration creates them. Nullable + additive.
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS plan_id TEXT,
  ADD COLUMN IF NOT EXISTS included_orders INTEGER,
  ADD COLUMN IF NOT EXISTS overage_rate NUMERIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_status_check') THEN
    ALTER TABLE public.restaurants
      ADD CONSTRAINT restaurants_status_check
      CHECK (status IN ('active', 'suspended', 'closed'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS restaurants_slug_key
  ON public.restaurants (lower(slug))
  WHERE slug IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS restaurants_custom_domain_key
  ON public.restaurants (lower(custom_domain))
  WHERE custom_domain IS NOT NULL;

-- Minimal provisioning RPC (extended in M6 with owner account + settings + starter menu).
CREATE OR REPLACE FUNCTION public.provision_tenant(
  p_slug TEXT,
  p_name TEXT,
  p_latitude NUMERIC DEFAULT NULL,
  p_longitude NUMERIC DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_slug TEXT := lower(trim(p_slug));
  v_id UUID;
BEGIN
  IF v_slug IS NULL OR v_slug = '' OR v_slug !~ '^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$' THEN
    RAISE EXCEPTION 'provision_tenant: invalid slug "%"', p_slug;
  END IF;
  IF EXISTS (SELECT 1 FROM public.restaurants WHERE lower(slug) = v_slug) THEN
    RAISE EXCEPTION 'provision_tenant: slug "%" already exists', v_slug;
  END IF;
  INSERT INTO public.restaurants (name, slug, latitude, longitude)
  VALUES (p_name, v_slug, p_latitude, p_longitude)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

ALTER FUNCTION public.provision_tenant(text, text, numeric, numeric)
  SET search_path = public;

REVOKE ALL ON FUNCTION public.provision_tenant(text, text, numeric, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_tenant(text, text, numeric, numeric)
  TO service_role;
```

- [ ] **Step 4: Add the migration to the runner allowlist**

Open `scripts/apply_migrations.mjs`. Find the `files` array (starts at `'20260914000000_batch_rpc_guards.sql'`, ends with `'20261031000001_owner_delivery_override.sql'`). Append before the closing `];`:

```js
  '20261111000000_tenant_registry.sql',
```

- [ ] **Step 5: Apply the migration and re-run the test**

```powershell
node scripts/apply_migrations.mjs
npx vitest run --config vitest.integration.config.ts src/tests/integration/tenancy/menu-isolation.test.ts
```

Expected: runner completes with no errors; test file PASSES (3 tests) — or SKIPS only if the DB env is absent.

- [ ] **Step 6: Verify the slug guard at the DB level**

```powershell
node -e "const {createClient}=require('@supabase/supabase-js');const c=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SECRET_KEY);(async()=>{const {error}=await c.rpc('provision_tenant',{p_slug:'Bad Slug',p_name:'x'});console.log('invalid slug error:',error&&error.message)})()"
```

Expected: `invalid slug error: provision_tenant: invalid slug "Bad Slug"`.

- [ ] **Step 7: Commit**

```powershell
git add supabase/migrations/20261111000000_tenant_registry.sql scripts/apply_migrations.mjs src/tests/integration/tenancy/tenant-helpers.ts src/tests/integration/tenancy/menu-isolation.test.ts
git commit -m "feat(mt): M1 tenant registry migration + provision_tenant RPC"
```

---

### Task 2: M2 — `restaurant_settings_v2`

**Files:**
- Create: `supabase/migrations/20261111000001_restaurant_settings_v2.sql`
- Modify: `scripts/apply_migrations.mjs`
- Test: `src/tests/integration/tenancy/menu-isolation.test.ts` (settings case)

- [ ] **Step 1: Add the failing test**

Inside the existing `describe` in `src/tests/integration/tenancy/menu-isolation.test.ts`, add:

```ts
  it('keeps settings independent per tenant', async () => {
    const { error: insertError } = await admin.from('restaurant_settings_v2').insert([
      { restaurant_id: tenantA, prep_time_minutes: 11 },
      { restaurant_id: tenantB, prep_time_minutes: 22 },
    ]);
    expect(insertError).toBeNull();

    const { data, error } = await admin
      .from('restaurant_settings_v2')
      .select('restaurant_id, prep_time_minutes')
      .in('restaurant_id', [tenantA, tenantB]);
    expect(error).toBeNull();
    const byTenant = new Map((data ?? []).map((row) => [row.restaurant_id, row.prep_time_minutes]));
    expect(byTenant.get(tenantA)).toBe(11);
    expect(byTenant.get(tenantB)).toBe(22);
  });
```

Extend the existing `afterAll` — insert this line ABOVE the restaurants count query:

```ts
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', createdTenants);
```

- [ ] **Step 2: Run it to verify it fails**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/tenancy/menu-isolation.test.ts -t "settings independent"
```

Expected: FAIL — relation `public.restaurant_settings_v2` does not exist.

- [ ] **Step 3: Write the migration**

Create `supabase/migrations/20261111000001_restaurant_settings_v2.sql` with exactly:

```sql
-- M2: per-tenant settings. The singleton restaurant_settings (id=1) stays untouched
-- until M10 (approval-gated drop). RLS enabled with no policies = deny-by-default;
-- service_role bypasses RLS, anon/authenticated get nothing.
CREATE TABLE IF NOT EXISTS public.restaurant_settings_v2 (
  restaurant_id UUID PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  delivery_enabled BOOLEAN NOT NULL DEFAULT true,
  max_delivery_radius NUMERIC NOT NULL DEFAULT 7,
  prep_time_minutes INTEGER NOT NULL DEFAULT 20,
  auto_reject_minutes INTEGER NOT NULL DEFAULT 5,
  min_order_amount NUMERIC NOT NULL DEFAULT 0,
  open_time TIME,
  close_time TIME,
  rating_display_threshold INTEGER NOT NULL DEFAULT 3,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.restaurant_settings_v2 ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.restaurant_settings_v2 FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.restaurant_settings_v2 TO service_role;

DROP TRIGGER IF EXISTS update_restaurant_settings_v2_updated_at ON public.restaurant_settings_v2;
CREATE TRIGGER update_restaurant_settings_v2_updated_at
  BEFORE UPDATE ON public.restaurant_settings_v2
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
```

- [ ] **Step 4: Add to the runner allowlist**

In `scripts/apply_migrations.mjs`, append after the M1 entry:

```js
  '20261111000001_restaurant_settings_v2.sql',
```

- [ ] **Step 5: Apply and re-run**

```powershell
node scripts/apply_migrations.mjs
npx vitest run --config vitest.integration.config.ts src/tests/integration/tenancy/menu-isolation.test.ts
```

Expected: PASS (4 tests).

- [ ] **Step 6: Commit**

```powershell
git add supabase/migrations/20261111000001_restaurant_settings_v2.sql scripts/apply_migrations.mjs src/tests/integration/tenancy/menu-isolation.test.ts
git commit -m "feat(mt): M2 restaurant_settings_v2 per-tenant settings table"
```

---

### Task 3: M3 — catalog tenancy + offers uniqueness per tenant + type regeneration

**Files:**
- Create: `supabase/migrations/20261111000002_catalog_tenancy.sql`
- Modify: `scripts/apply_migrations.mjs`
- Modify: `src/types/database.types.ts`
- Test: `src/tests/integration/tenancy/menu-isolation.test.ts`, `src/tests/integration/tenancy/tenant-helpers.ts`

- [ ] **Step 1: Add the catalog seed helper and the failing offers test**

Append to `src/tests/integration/tenancy/tenant-helpers.ts`:

```ts
export interface SeededCatalog {
  categoryId: string;
  itemId: string;
}

export async function seedCatalog(
  admin: SupabaseClient,
  tenantId: string,
  label: string
): Promise<SeededCatalog> {
  const { data: category, error: categoryError } = await admin
    .from('categories')
    .insert({ name: `${label} Category`, restaurant_id: tenantId, display_order: 1, is_active: true })
    .select('id')
    .single();
  if (categoryError || !category) {
    throw new Error(`seedCatalog category failed: ${categoryError?.message}`);
  }

  const { data: item, error: itemError } = await admin
    .from('menu_items')
    .insert({
      name: `${label} Dish`,
      price: 111,
      restaurant_id: tenantId,
      category_id: category.id,
      is_available: true,
      is_veg: true,
      tags: [],
    })
    .select('id')
    .single();
  if (itemError || !item) {
    throw new Error(`seedCatalog item failed: ${itemError?.message}`);
  }

  return { categoryId: category.id as string, itemId: item.id as string };
}
```

Inside the existing `describe` in `src/tests/integration/tenancy/menu-isolation.test.ts`, add:

```ts
  it('allows both tenants an active offer of the same type', async () => {
    const { error } = await admin.from('offers').insert([
      {
        restaurant_id: tenantA,
        type: 'discount_percent',
        label: `${tag} A offer`,
        active: true,
        config: { percent: 10 },
      },
      {
        restaurant_id: tenantB,
        type: 'discount_percent',
        label: `${tag} B offer`,
        active: true,
        config: { percent: 20 },
      },
    ]);
    expect(error).toBeNull();
  });
```

Replace the whole `afterAll` body with this canonical cleanup order (settings → offers → restaurants; the restaurants delete cascades the catalog rows):

```ts
  afterAll(async () => {
    if (!isDBConfigured || createdTenants.length === 0) return;
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', createdTenants);
    await admin.from('offers').delete().in('restaurant_id', createdTenants);
    const { count } = await admin
      .from('restaurants')
      .select('id', { count: 'exact', head: true })
      .in('id', createdTenants);
    expect(count ?? -1).toBe(0);
  });
```

- [ ] **Step 2: Run it to verify it fails**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/tenancy/menu-isolation.test.ts -t "active offer"
```

Expected: FAIL — `column "restaurant_id" of relation "offers" does not exist`.

- [ ] **Step 3: Write the migration**

Create `supabase/migrations/20261111000002_catalog_tenancy.sql` with exactly:

```sql
-- M3: catalog tenancy. Additive + replay-safe. Columns stay nullable until M9.
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.variations
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.addon_items
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.attributes
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.offers
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_categories_restaurant_display
  ON public.categories (restaurant_id, display_order);
CREATE INDEX IF NOT EXISTS idx_menu_items_restaurant_available
  ON public.menu_items (restaurant_id, is_available);
CREATE INDEX IF NOT EXISTS idx_items_restaurant_sort
  ON public.items (restaurant_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_variations_restaurant
  ON public.variations (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_addon_items_restaurant
  ON public.addon_items (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_addon_groups_restaurant
  ON public.addon_groups (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_attributes_restaurant
  ON public.attributes (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_taxes_restaurant
  ON public.taxes (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_offers_restaurant
  ON public.offers (restaurant_id);

-- POST /resto-b sweep (REPORT §B2): relink legacy single-restaurant rows only when
-- the database unambiguously contains exactly one restaurant. No-op on a fresh DB.
DO $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT id INTO v_tenant FROM public.restaurants;
  IF v_tenant IS NOT NULL AND (SELECT count(*) FROM public.restaurants) = 1 THEN
    UPDATE public.categories SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.menu_items SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.items SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.variations SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.addon_items SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.addon_groups SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.attributes SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.taxes SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.offers SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
  END IF;
END $$;

-- Offers: one active offer per type PER TENANT (was global).
DROP INDEX IF EXISTS public.offers_one_active_per_type_key;
CREATE UNIQUE INDEX IF NOT EXISTS offers_one_active_per_type_per_tenant
  ON public.offers (restaurant_id, type)
  WHERE active;
```

- [ ] **Step 4: Add to the runner allowlist**

In `scripts/apply_migrations.mjs`, append after the M2 entry:

```js
  '20261111000002_catalog_tenancy.sql',
```

- [ ] **Step 5: Hand-edit `src/types/database.types.ts`**

For **each** of `categories`, `menu_items`, `items`, `variations`, `addon_items`, `attributes`, `offers`, add one line per subsection (keep the file's existing member style — no semicolons):

- `Row`: `restaurant_id: string | null`
- `Insert`: `restaurant_id?: string | null`
- `Update`: `restaurant_id?: string | null`

For `restaurants`, `plan_id`/`included_orders`/`overage_rate` are already typed (verify first). Add only:

- `Row`: `slug: string | null`, `status: string`, `timezone: string`, `currency: string`, `custom_domain: string | null`
- `Insert`: `slug?: string | null`, `status?: string`, `timezone?: string`, `currency?: string`, `custom_domain?: string | null`
- `Update`: same five as optional

Add this new table block inside the `Tables` object (next to the existing `restaurant_settings` entry; keep indentation consistent with surrounding entries):

```ts
      restaurant_settings_v2: {
        Row: {
          auto_reject_minutes: number
          close_time: string | null
          created_at: string
          delivery_enabled: boolean
          max_delivery_radius: number
          min_order_amount: number
          open_time: string | null
          prep_time_minutes: number
          rating_display_threshold: number
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          auto_reject_minutes?: number
          close_time?: string | null
          created_at?: string
          delivery_enabled?: boolean
          max_delivery_radius?: number
          min_order_amount?: number
          open_time?: string | null
          prep_time_minutes?: number
          rating_display_threshold?: number
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          auto_reject_minutes?: number
          close_time?: string | null
          created_at?: string
          delivery_enabled?: boolean
          max_delivery_radius?: number
          min_order_amount?: number
          open_time?: string | null
          prep_time_minutes?: number
          rating_display_threshold?: number
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "restaurant_settings_v2_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
```

- [ ] **Step 6: Apply, lint, and re-run**

```powershell
node scripts/apply_migrations.mjs
npm run lint
npx vitest run --config vitest.integration.config.ts src/tests/integration/tenancy/menu-isolation.test.ts
```

Expected: runner OK; lint passes; test file PASSES (5 tests).

- [ ] **Step 7: Commit**

```powershell
git add supabase/migrations/20261111000002_catalog_tenancy.sql scripts/apply_migrations.mjs src/types/database.types.ts src/tests/integration/tenancy/menu-isolation.test.ts src/tests/integration/tenancy/tenant-helpers.ts
git commit -m "feat(mt): M3 catalog tenancy + per-tenant active offer uniqueness"
```

---

### Task 4: `tenantSlug.ts` + `tenant.ts` — tenant resolution

**Files:**
- Create: `src/lib/tenantSlug.ts`
- Create: `src/lib/tenant.ts`
- Test: `src/tests/unit/lib/tenant.test.ts`

- [ ] **Step 1: Write the failing unit test**

Create `src/tests/unit/lib/tenant.test.ts` with exactly:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockMaybeSingle: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => ({ get: mocks.mockGet })),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

import {
  getTenantSlugFromHeaders,
  requireTenant,
  resolveBridgeTenant,
  resolveTenantBySlug,
  TenantResolutionError,
  TENANT_HEADER,
} from '@/lib/tenant';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

function tenantRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TENANT_ID,
    name: 'Test Kitchen',
    slug: 'resto-a',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    ...overrides,
  };
}

describe('tenant resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.NEXT_PUBLIC_RESTO_ID;
    mocks.mockGet.mockReturnValue('resto-a');
    const chain = {
      select: mocks.mockSelect,
      eq: mocks.mockEq,
      maybeSingle: mocks.mockMaybeSingle,
    };
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockMaybeSingle.mockResolvedValue({ data: tenantRow(), error: null });
  });

  it('reads the slug the proxy set', async () => {
    await expect(getTenantSlugFromHeaders()).resolves.toBe('resto-a');
    expect(mocks.mockGet).toHaveBeenCalledWith(TENANT_HEADER);
  });

  it('rejects malformed header values', async () => {
    mocks.mockGet.mockReturnValue('Bad_Slug!');
    await expect(getTenantSlugFromHeaders()).resolves.toBeNull();
  });

  it('resolves the tenant row by slug', async () => {
    const tenant = await resolveTenantBySlug('resto-a');
    expect(mocks.mockFrom).toHaveBeenCalledWith('restaurants');
    expect(mocks.mockEq).toHaveBeenCalledWith('slug', 'resto-a');
    expect(tenant).toMatchObject({ id: TENANT_ID, slug: 'resto-a', status: 'active' });
  });

  it('returns null for an unknown slug', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(resolveTenantBySlug('resto-a')).resolves.toBeNull();
  });

  it('throws when the header is missing', async () => {
    mocks.mockGet.mockReturnValue(null);
    await expect(requireTenant()).rejects.toBeInstanceOf(TenantResolutionError);
  });

  it('throws when the tenant is suspended', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({
      data: tenantRow({ status: 'suspended' }),
      error: null,
    });
    await expect(requireTenant()).rejects.toBeInstanceOf(TenantResolutionError);
  });

  it('resolves the legacy bridge tenant from NEXT_PUBLIC_RESTO_ID', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'legacy-deployment-id';
    await resolveBridgeTenant();
    expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', 'legacy-deployment-id');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

```powershell
npx vitest run src/tests/unit/lib/tenant.test.ts
```

Expected: FAIL — cannot resolve `@/lib/tenant`.

- [ ] **Step 3: Write `src/lib/tenantSlug.ts`**

```ts
export const TENANT_HEADER = 'x-go4bite-tenant';

export const FORGED_TENANT_HEADERS = [TENANT_HEADER, 'x-go4bite-tenant-id', 'x-restaurant-id'] as const;

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'checkout',
  'track',
  'rider',
  'api',
  'setup',
  'privacy',
  'terms',
  'manifest.webmanifest',
  'favicon.ico',
  '_next',
  'assets',
  'static',
  'cdn',
  'status',
  'docs',
]);

export function normalizeTenantSlug(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const slug = raw.trim().toLowerCase();
  if (!slug || RESERVED_SLUGS.has(slug) || !SLUG_RE.test(slug)) return null;
  return slug;
}
```

- [ ] **Step 4: Write `src/lib/tenant.ts`**

```ts
import { headers } from 'next/headers';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { TENANT_HEADER, normalizeTenantSlug } from '@/lib/tenantSlug';

export { TENANT_HEADER } from '@/lib/tenantSlug';

export type TenantStatus = 'active' | 'suspended' | 'closed';

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  timezone: string;
  currency: string;
}

interface RestaurantTenantRow {
  id: string;
  name: string;
  slug: string | null;
  status: string;
  timezone: string;
  currency: string;
}

export class TenantResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantResolutionError';
  }
}

function toTenant(row: RestaurantTenantRow): Tenant {
  return {
    id: row.id,
    slug: row.slug as string,
    name: row.name,
    status: row.status as TenantStatus,
    timezone: row.timezone,
    currency: row.currency,
  };
}

export async function getTenantSlugFromHeaders(): Promise<string | null> {
  const requestHeaders = await headers();
  return normalizeTenantSlug(requestHeaders.get(TENANT_HEADER));
}

export async function resolveTenantBySlug(slug: string): Promise<Tenant | null> {
  const normalized = normalizeTenantSlug(slug);
  if (!normalized) return null;

  const { data, error } = await supabaseAdmin
    .from('restaurants')
    .select('id, name, slug, status, timezone, currency')
    .eq('slug', normalized)
    .maybeSingle();

  if (error || !data || !data.slug) return null;
  return toTenant(data);
}

export async function requireTenant(): Promise<Tenant> {
  const slug = await getTenantSlugFromHeaders();
  if (!slug) {
    throw new TenantResolutionError('No tenant in request path');
  }

  const tenant = await resolveTenantBySlug(slug);
  if (!tenant) {
    throw new TenantResolutionError(`Unknown restaurant: ${slug}`);
  }
  if (tenant.status !== 'active') {
    throw new TenantResolutionError(`Restaurant unavailable: ${slug}`);
  }

  return tenant;
}

export async function requireTenantId(): Promise<string> {
  return (await requireTenant()).id;
}

export async function assertTenantMatchesSession(
  tenantId: string,
  sessionTenantId: unknown
): Promise<void> {
  if (typeof sessionTenantId !== 'string' || sessionTenantId !== tenantId) {
    throw new TenantResolutionError('Session tenant does not match request tenant');
  }
}

// TODO(P6): apex dev/E2E bridge; remove after the slug cutover.
export async function resolveBridgeTenant(): Promise<Tenant | null> {
  const legacyId = process.env.NEXT_PUBLIC_RESTO_ID;
  if (!legacyId) return null;

  const { data, error } = await supabaseAdmin
    .from('restaurants')
    .select('id, name, slug, status, timezone, currency')
    .eq('restaurant_id', legacyId)
    .maybeSingle();

  if (error || !data || !data.slug) return null;
  return toTenant(data);
}
```

Note: `requireTenant` is intentionally **not** wrapped in React `cache()` — one indexed lookup per server render is cheap and avoids cross-request cache hazards; the menu payload keeps its own per-tenant cache (Task 7).

- [ ] **Step 5: Run the test to verify it passes**

```powershell
npx vitest run src/tests/unit/lib/tenant.test.ts
```

Expected: PASS (7 tests).

- [ ] **Step 6: Commit**

```powershell
git add src/lib/tenantSlug.ts src/lib/tenant.ts src/tests/unit/lib/tenant.test.ts
git commit -m "feat(mt): tenant resolution primitives (edge-safe constants + requireTenant)"
```

---

### Task 5: `tenantDb.ts` — the scoped data-access gatekeeper

**Files:**
- Create: `src/lib/tenantDb.ts`
- Test: `src/tests/unit/lib/tenantDb.test.ts`

- [ ] **Step 1: Write the failing unit test**

Create `src/tests/unit/lib/tenantDb.test.ts` with exactly:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockInsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockDelete: vi.fn(),
  mockEq: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockRpc: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

import { tenantDb, TENANT_TABLES } from '@/lib/tenantDb';
import type { TenantTable } from '@/lib/tenantDb';

const TENANT = '11111111-1111-4111-8111-111111111111';

describe('tenantDb', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const chain = {
      select: mocks.mockSelect,
      insert: mocks.mockInsert,
      update: mocks.mockUpdate,
      delete: mocks.mockDelete,
      eq: mocks.mockEq,
      maybeSingle: mocks.mockMaybeSingle,
    };
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockDelete.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
  });

  it('scopes selects to the tenant', () => {
    tenantDb(TENANT).select('categories', 'id, name');
    expect(mocks.mockFrom).toHaveBeenCalledWith('categories');
    expect(mocks.mockSelect).toHaveBeenCalledWith('id, name');
    expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT);
  });

  it('scopes deletes to the tenant', () => {
    tenantDb(TENANT).delete('menu_items');
    expect(mocks.mockFrom).toHaveBeenCalledWith('menu_items');
    expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT);
  });

  it('injects restaurant_id on insert', () => {
    tenantDb(TENANT).insert('categories', { name: 'Starters' });
    expect(mocks.mockInsert).toHaveBeenCalledWith([{ name: 'Starters', restaurant_id: TENANT }]);
  });

  it('rejects inserting a row owned by another tenant', () => {
    expect(() =>
      tenantDb(TENANT).insert('categories', { name: 'Starters', restaurant_id: 'other' })
    ).toThrow('refusing to insert');
  });

  it('scopes updates and rejects moving rows between tenants', () => {
    const db = tenantDb(TENANT);
    db.update('categories', { is_active: false });
    expect(mocks.mockUpdate).toHaveBeenCalledWith({ is_active: false });
    expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT);

    expect(() => db.update('categories', { restaurant_id: 'other' })).toThrow('refusing to move');
  });

  it('rejects tables outside the tenant set', () => {
    const db = tenantDb(TENANT);
    expect(() => db.select('orders' as unknown as TenantTable)).toThrow('not tenant-scoped');
  });

  it('rejects rpc calls until an RPC is allowlisted', () => {
    expect(() => tenantDb(TENANT).rpc('create_order_with_items')).toThrow('not tenant-scoped');
  });

  it('rejects an empty tenant id', () => {
    expect(() => tenantDb('')).toThrow('tenantId is required');
  });

  it('exposes the P1 tenant table set', () => {
    expect(TENANT_TABLES.has('menu_items')).toBe(true);
    expect(TENANT_TABLES.has('restaurant_settings_v2')).toBe(true);
    expect(TENANT_TABLES.has('orders' as unknown as TenantTable)).toBe(false);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

```powershell
npx vitest run src/tests/unit/lib/tenantDb.test.ts
```

Expected: FAIL — cannot resolve `@/lib/tenantDb`.

- [ ] **Step 3: Write `src/lib/tenantDb.ts`**

```ts
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import type { Database } from '@/types/database.types';

type Tables = Database['public']['Tables'];

export type TenantTable =
  | 'addon_groups'
  | 'addon_items'
  | 'attributes'
  | 'categories'
  | 'items'
  | 'menu_items'
  | 'offers'
  | 'restaurant_settings_v2'
  | 'taxes'
  | 'variations';

export const TENANT_TABLES: ReadonlySet<TenantTable> = new Set<TenantTable>([
  'addon_groups',
  'addon_items',
  'attributes',
  'categories',
  'items',
  'menu_items',
  'offers',
  'restaurant_settings_v2',
  'taxes',
  'variations',
]);

export type TenantInsert<T extends TenantTable> = Tables[T]['Insert'];
export type TenantUpdate<T extends TenantTable> = Tables[T]['Update'];

// Grows in M7 (create_order_with_items et al.). Empty in P1 by design.
const TENANT_RPCS: ReadonlySet<string> = new Set<string>();

function assertTenantTable(table: string): asserts table is TenantTable {
  if (!TENANT_TABLES.has(table as TenantTable)) {
    throw new Error(`tenantDb: table "${table}" is not tenant-scoped`);
  }
}

export function tenantDb(tenantId: string) {
  if (typeof tenantId !== 'string' || tenantId.trim() === '') {
    throw new Error('tenantDb: tenantId is required');
  }

  return {
    select<T extends TenantTable>(table: T, columns: string = '*') {
      assertTenantTable(table);
      return supabaseAdmin.from(table).select(columns).eq('restaurant_id', tenantId);
    },

    async selectById<T extends TenantTable>(table: T, id: string, columns: string = '*') {
      assertTenantTable(table);
      return supabaseAdmin
        .from(table)
        .select(columns)
        .eq('restaurant_id', tenantId)
        .eq('id', id)
        .maybeSingle();
    },

    insert<T extends TenantTable>(table: T, rows: TenantInsert<T> | TenantInsert<T>[]) {
      assertTenantTable(table);
      const list = (Array.isArray(rows) ? rows : [rows]).map((row) => {
        const record = row as Record<string, unknown>;
        const owner = record.restaurant_id;
        if (typeof owner === 'string' && owner !== tenantId) {
          throw new Error(`tenantDb: refusing to insert a row owned by ${owner}`);
        }
        return { ...record, restaurant_id: tenantId };
      });
      return supabaseAdmin.from(table).insert(list as unknown as TenantInsert<T>[]);
    },

    update<T extends TenantTable>(table: T, patch: TenantUpdate<T>) {
      assertTenantTable(table);
      if (typeof (patch as Record<string, unknown>).restaurant_id === 'string') {
        throw new Error('tenantDb: refusing to move a row between tenants');
      }
      return supabaseAdmin.from(table).update(patch).eq('restaurant_id', tenantId);
    },

    delete<T extends TenantTable>(table: T) {
      assertTenantTable(table);
      return supabaseAdmin.from(table).delete().eq('restaurant_id', tenantId);
    },

    rpc(name: string, args: Record<string, unknown> = {}) {
      if (!TENANT_RPCS.has(name)) {
        throw new Error(`tenantDb: RPC "${name}" is not tenant-scoped`);
      }
      return supabaseAdmin.rpc(name as never, { ...args, p_restaurant_id: tenantId } as never);
    },
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

```powershell
npx vitest run src/tests/unit/lib/tenantDb.test.ts
npm run lint
```

Expected: PASS (9 tests); lint clean. If TS objects to `.select(columns)` or the insert cast, add the minimal cast the compiler asks for — do not change the API.

- [ ] **Step 5: Commit**

```powershell
git add src/lib/tenantDb.ts src/tests/unit/lib/tenantDb.test.ts
git commit -m "feat(mt): tenantDb scoped data-access gatekeeper"
```

---

### Task 6: `src/proxy.ts` — path-slug resolution, header stamping, rewrite

**Files:**
- Modify: `src/proxy.ts`
- Create: `src/tests/unit/lib/proxy-tenant.test.ts`
- Modify: `src/tests/unit/lib/middleware.test.ts`

- [ ] **Step 1: Write the failing proxy tests**

Create `src/tests/unit/lib/proxy-tenant.test.ts` with exactly:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('jose', () => ({ jwtVerify: vi.fn() }));

import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { proxy } from '@/proxy';
import { TENANT_HEADER } from '@/lib/tenantSlug';

function createRequest(
  pathname: string,
  options: { cookie?: string; headers?: Record<string, string> } = {}
) {
  const url = new URL(`http://localhost:3000${pathname}`);
  return {
    nextUrl: url,
    url: url.toString(),
    headers: new Headers(options.headers),
    cookies: {
      get: (name: string) =>
        name === '__Host-admin_session' && options.cookie ? { value: options.cookie } : undefined,
    },
  } as unknown as NextRequest;
}

type RewriteCall = [URL, { request: { headers: Headers } }];

describe('proxy tenant resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.E2E_MODE;
    delete process.env.E2E_ALLOWED;
  });

  it('rewrites /<slug> to / and stamps the tenant header', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    await proxy(createRequest('/resto-a'));
    const call = rewriteSpy.mock.calls[0] as RewriteCall;
    expect(call[0].pathname).toBe('/');
    expect(call[1].request.headers.get(TENANT_HEADER)).toBe('resto-a');
  });

  it('rewrites /<slug>/checkout and preserves the query string', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    await proxy(createRequest('/resto-a/checkout?x=1'));
    const call = rewriteSpy.mock.calls[0] as RewriteCall;
    expect(call[0].pathname).toBe('/checkout');
    expect(call[0].search).toBe('?x=1');
    expect(call[1].request.headers.get(TENANT_HEADER)).toBe('resto-a');
  });

  it('drops forged tenant headers', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    await proxy(
      createRequest('/resto-a', {
        headers: { 'x-go4bite-tenant': 'evil', 'x-restaurant-id': 'evil' },
      })
    );
    const call = rewriteSpy.mock.calls[0] as RewriteCall;
    expect(call[1].request.headers.get(TENANT_HEADER)).toBe('resto-a');
    expect(call[1].request.headers.get('x-restaurant-id')).toBeNull();
  });

  it('treats reserved first segments as app routes', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    const nextSpy = vi.spyOn(NextResponse, 'next');
    await proxy(createRequest('/checkout'));
    expect(rewriteSpy).not.toHaveBeenCalled();
    expect(nextSpy).toHaveBeenCalled();
  });

  it('redirects /<slug>/admin/* to the slug login page', async () => {
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');
    await proxy(createRequest('/resto-a/admin/orders'));
    const target = redirectSpy.mock.calls[0][0] as URL;
    expect(target.pathname).toBe('/resto-a/admin/login');
  });

  it('rewrites /<slug>/admin/login without auth', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    await proxy(createRequest('/resto-a/admin/login'));
    const call = rewriteSpy.mock.calls[0] as RewriteCall;
    expect(call[0].pathname).toBe('/admin/login');
  });

  it('keeps the tenant header on the E2E bypass', async () => {
    process.env.E2E_MODE = 'true';
    process.env.E2E_ALLOWED = 'true';
    const nextSpy = vi.spyOn(NextResponse, 'next');
    await proxy(createRequest('/resto-a/admin/orders'));
    expect(nextSpy).toHaveBeenCalled();
    const init = nextSpy.mock.calls[0]?.[0] as
      | { request?: { headers?: Headers } }
      | undefined;
    expect(init?.request?.headers?.get(TENANT_HEADER)).toBe('resto-a');
  });
});
```

- [ ] **Step 2: Run to verify it fails**

```powershell
npx vitest run src/tests/unit/lib/proxy-tenant.test.ts
```

Expected: FAIL — `/resto-a` is passed through and never rewritten (plus `TENANT_HEADER` import error until `tenantSlug.ts` exists — it does from Task 4).

- [ ] **Step 3: Rewrite `src/proxy.ts`**

Replace the whole file with exactly:

```ts
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { jwtVerify } from 'jose';
import { JWT_ISSUER, ROLE_AUDIENCE, getJwtSecret, getRoleSecret } from '@/lib/jwtSecrets';
import { FORGED_TENANT_HEADERS, TENANT_HEADER, normalizeTenantSlug } from '@/lib/tenantSlug';

function assertSecretConfigured(): void {
  if (!process.env.JWT_ADMIN_SECRET && !process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured');
  }
}

/**
 * VC-2.2: sessions are signed with a per-role key (JWT_ADMIN_SECRET or an
 * HKDF derivation of JWT_SECRET), so verification must use the same key and
 * the admin issuer/audience. Verifying with the raw JWT_SECRET rejected every
 * real login and bounced the browser back to /admin/login forever.
 */
async function isAdminToken(token: string): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(token, getRoleSecret('admin'), {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: ROLE_AUDIENCE.admin,
    });
    return payload.role === 'admin';
  } catch {
    // Tokens minted before the role-scoped keys (raw JWT_SECRET, no iss/aud)
    // are honoured only outside production, mirroring verifyRoleToken().
    if (process.env.NODE_ENV === 'production') return false;
    try {
      const { payload } = await jwtVerify(token, getJwtSecret(), { algorithms: ['HS256'] });
      if (payload.iss || payload.aud) return false;
      return payload.role === 'admin';
    } catch {
      return false;
    }
  }
}

function resolveTenantFromPath(pathname: string): { slug: string | null; effectivePath: string } {
  const segments = pathname.split('/').filter(Boolean);
  const slug = normalizeTenantSlug(segments[0]);
  if (!slug) {
    return { slug: null, effectivePath: pathname };
  }
  const rest = segments.slice(1).join('/');
  return { slug, effectivePath: rest ? `/${rest}` : '/' };
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 0. Never trust inbound tenant headers: only this proxy may set them.
  const requestHeaders = new Headers(request.headers);
  for (const name of FORGED_TENANT_HEADERS) {
    requestHeaders.delete(name);
  }

  const { slug, effectivePath } = resolveTenantFromPath(pathname);
  if (slug) {
    requestHeaders.set(TENANT_HEADER, slug);
  }

  const passThrough = () => NextResponse.next({ request: { headers: requestHeaders } });

  // 1. Only protect the (rewritten) /admin surface
  if (effectivePath.startsWith('/admin')) {
    // Fast-path for E2E: skip auth entirely to remove flakiness in Playwright
    // runs. BUG-009: requires a DEDICATED allow env (E2E_ALLOWED) so one
    // misconfigured NODE_ENV can never expose the admin surface, and logs a
    // loud warning whenever active.
    // G-1: Defense-in-depth: Never allow E2E mode in production environment
    if (process.env.E2E_MODE === 'true' && process.env.NODE_ENV === 'production') {
      return new NextResponse('E2E not allowed in production', { status: 500 });
    }

    if (
      process.env.E2E_MODE === 'true' &&
      process.env.NODE_ENV !== 'production' &&
      process.env.E2E_ALLOWED === 'true'
    ) {
      console.warn('[E2E] admin auth bypass ACTIVE — dev/E2E environments only');
      return passThrough();
    }

    // 2. Allow access to the login page (slug-preserving)
    if (effectivePath === '/admin/login') {
      return passThrough();
    }

    const loginPath = slug ? `/${slug}/admin/login` : '/admin/login';

    // 3. Check for session cookie
    const session =
      request.cookies.get('__Host-admin_session')?.value ||
      request.cookies.get('admin_session')?.value;

    if (!session) {
      return NextResponse.redirect(new URL(loginPath, request.url));
    }

    // 4. Fail loud on a missing secret instead of masking it as a bad session.
    assertSecretConfigured();

    // 5. Verify the role-scoped signature AND the admin role claim.
    if (!(await isAdminToken(session))) {
      return NextResponse.redirect(new URL(loginPath, request.url));
    }
  }

  // 6. Strip the tenant segment via rewrite; apex paths pass through untouched.
  if (slug) {
    const url = request.nextUrl.clone();
    url.pathname = effectivePath;
    return NextResponse.rewrite(url, { request: { headers: requestHeaders } });
  }

  return passThrough();
}

export const config = {
  matcher: [
    /*
     * Match every route except Next assets and the static favicon. Reserved
     * first segments (admin, checkout, api, rider, ...) fall through in the
     * handler, so this is backward compatible with apex URLs until P6.
     */
    '/((?!_next/static|_next/image|favicon.ico|assets/).*)',
  ],
};
```

- [ ] **Step 4: Patch the existing middleware tests' fake request**

In `src/tests/unit/lib/middleware.test.ts`, replace the `createRequest` helper with:

```ts
  const createRequest = (pathname: string, cookie?: string) => ({
    nextUrl: { pathname, search: '' },
    headers: new Headers(),
    cookies: {
      get: () => (cookie ? { value: cookie } : undefined),
    },
    url: `http://localhost:3005${pathname}`,
  }) as unknown as NextRequest;
```

- [ ] **Step 5: Run both proxy suites**

```powershell
npx vitest run src/tests/unit/lib/proxy-tenant.test.ts src/tests/unit/lib/middleware.test.ts
```

Expected: PASS (7 new + all existing middleware cases). If `NextResponse.rewrite` rejects the URL in jsdom, pass `new URL(request.url)` cloned from `request.nextUrl` — do not weaken assertions.

- [ ] **Step 6: Commit**

```powershell
git add src/proxy.ts src/tests/unit/lib/proxy-tenant.test.ts src/tests/unit/lib/middleware.test.ts
git commit -m "feat(mt): proxy resolves path slugs and stamps the tenant header"
```

---

### Task 7: Tenant-scoped storefront menu (server-side)

**Files:**
- Modify: `src/lib/homeMenu.ts`
- Modify: `src/app/page.tsx`
- Rewrite: `src/tests/unit/lib/homeMenu.test.ts`

- [ ] **Step 1: Rewrite the unit test**

Replace `src/tests/unit/lib/homeMenu.test.ts` with exactly:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ mockFrom: vi.fn() }));

vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => unknown) => fn,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

import { getHomeMenuData, loadHomeMenuForTenant } from '@/lib/homeMenu';

const TENANT = '11111111-1111-4111-8111-111111111111';

const CATEGORIES = [{ id: 'c1', name: 'Starters', display_order: 1, is_active: true }];
const ITEMS = [
  {
    id: 'i1',
    name: 'Dish A',
    price: 100,
    category_id: 'c1',
    image_url: null,
    is_available: true,
    description: null,
    tags: [],
    created_at: '2026-11-11T00:00:00Z',
    updated_at: '2026-11-11T00:00:00Z',
    is_veg: true,
    restaurant_id: TENANT,
  },
  {
    id: 'i2',
    name: 'Dish B',
    price: 120,
    category_id: 'c1',
    image_url: null,
    is_available: false,
    description: null,
    tags: [],
    created_at: '2026-11-11T00:00:00Z',
    updated_at: '2026-11-11T00:00:00Z',
    is_veg: true,
    restaurant_id: TENANT,
  },
];

let eqCallsByTable: Record<string, unknown[][]>;

describe('homeMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eqCallsByTable = {};
    mocks.mockFrom.mockImplementation((table: string) => {
      const rows = table === 'categories' ? CATEGORIES : ITEMS;
      const eqCalls: unknown[][] = [];
      eqCallsByTable[table] = eqCalls;
      const chain = {
        select: vi.fn(() => chain),
        eq: vi.fn((...args: unknown[]) => {
          eqCalls.push(args);
          return chain;
        }),
        order: vi.fn(() => Promise.resolve({ data: rows, error: null })),
      };
      return chain;
    });
  });

  it('loads only the calling tenant rows', async () => {
    const menu = await loadHomeMenuForTenant(TENANT);
    expect(mocks.mockFrom).toHaveBeenCalledWith('categories');
    expect(mocks.mockFrom).toHaveBeenCalledWith('menu_items');
    expect(eqCallsByTable.categories).toContainEqual(['restaurant_id', TENANT]);
    expect(eqCallsByTable.categories).toContainEqual(['is_active', true]);
    expect(eqCallsByTable.menu_items).toContainEqual(['restaurant_id', TENANT]);
    expect(menu?.categories).toEqual(['Starters']);
    expect(menu?.items.map((i) => i.id)).toEqual(['i1']);
    expect(menu?.allItemIds).toEqual(['i1', 'i2']);
  });

  it('serves the cached tenant payload through getHomeMenuData', async () => {
    const menu = await getHomeMenuData(TENANT);
    expect(menu?.items.map((i) => i.id)).toEqual(['i1']);
  });
});
```

If `validateMenuItems` rejects the fixture, add the missing `menu_items` columns from the generated Row type — do not weaken the assertions.

- [ ] **Step 2: Run to verify it fails**

```powershell
npx vitest run src/tests/unit/lib/homeMenu.test.ts
```

Expected: FAIL — `loadHomeMenuForTenant` is not exported (and the old implementation has no tenant filters).

- [ ] **Step 3: Rewrite `src/lib/homeMenu.ts`**

Replace the whole file with exactly:

```ts
import { unstable_cache } from 'next/cache';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { validateCategories, validateMenuItems } from '@/lib/menuValidation';
import { logger } from '@/lib/logger';
import type { HomeMenuData } from '@/types/menu';

export async function loadHomeMenuForTenant(tenantId: string): Promise<HomeMenuData | null> {
  try {
    const [catResult, itemResult] = await Promise.all([
      supabaseAdmin
        .from('categories')
        .select('id, name, display_order, is_active')
        .eq('restaurant_id', tenantId)
        .order('display_order')
        .eq('is_active', true),
      supabaseAdmin.from('menu_items').select('*').eq('restaurant_id', tenantId).order('name'),
    ]);

    if (itemResult.error) {
      logger.error('[homeMenu] menu_items fetch failed', itemResult.error);
      return null;
    }

    const categoryMap = new Map<string, string>();
    let categories: string[] = [];
    if (!catResult.error && catResult.data) {
      const validated = validateCategories(catResult.data);
      if (validated.success) {
        categories = validated.data.map((c) => c.name);
        validated.data.forEach((c) => categoryMap.set(c.id, c.name));
      } else {
        logger.error('[homeMenu] Invalid category data', validated.error);
      }
    }

    const rows = itemResult.data ?? [];
    // Availability is filtered in memory so one fetch feeds both the visible
    // menu and the cart-reconcile id list (which includes unavailable rows).
    const mapped = rows
      .filter((item) => item.is_available === true)
      .map((item) => ({
        ...item,
        category: item.category_id ? categoryMap.get(item.category_id) ?? 'Other' : 'Other',
      }));

    const validated = validateMenuItems(mapped);
    if (!validated.success) {
      logger.error('[homeMenu] menu validation failed', validated.error);
      return null;
    }

    return {
      categories,
      items: validated.data,
      allItemIds: rows.map((item) => String(item.id)),
    };
  } catch (err) {
    logger.error('[homeMenu] unexpected failure', err);
    return null;
  }
}

// Per-tenant unstable_cache instances: key parts and tags must never share a
// tenant's cache slot. Bounded by restaurant count, not request count.
const cachedByTenant = new Map<string, () => Promise<HomeMenuData | null>>();

export function getHomeMenuData(tenantId: string): Promise<HomeMenuData | null> {
  let cached = cachedByTenant.get(tenantId);
  if (!cached) {
    cached = unstable_cache(() => loadHomeMenuForTenant(tenantId), ['home-menu', tenantId], {
      revalidate: 60,
      tags: [`menu:${tenantId}`],
    });
    cachedByTenant.set(tenantId, cached);
  }
  return cached();
}
```

- [ ] **Step 4: Wire `src/app/page.tsx`**

Replace the whole file with exactly:

```tsx
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import HomeClient from '@/components/HomeClient';
import HomeSkeleton from '@/components/HomeSkeleton';
import { getHomeMenuData } from '@/lib/homeMenu';
import { requireTenant, resolveBridgeTenant, TenantResolutionError } from '@/lib/tenant';

export const dynamic = 'force-dynamic';

async function HomeData() {
  try {
    const tenant = await requireTenant();
    const initial = await getHomeMenuData(tenant.id);
    return <HomeClient initial={initial} />;
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      // TODO(P6): apex dev/E2E bridge; delete with the slug cutover.
      const bridge = await resolveBridgeTenant();
      if (bridge) {
        const initial = await getHomeMenuData(bridge.id);
        return <HomeClient initial={initial} />;
      }
      notFound();
    }
    throw err;
  }
}

export default function Page() {
  return (
    <Suspense fallback={<HomeSkeleton />}>
      <HomeData />
    </Suspense>
  );
}
```

- [ ] **Step 5: Run the test and lint**

```powershell
npx vitest run src/tests/unit/lib/homeMenu.test.ts
npm run lint
```

Expected: PASS (2 tests); lint clean.

- [ ] **Step 6: Commit**

```powershell
git add src/lib/homeMenu.ts src/app/page.tsx src/tests/unit/lib/homeMenu.test.ts
git commit -m "feat(mt): tenant-scoped storefront menu read with per-tenant cache"
```

---

### Task 8: Pilot admin mutation — `toggleCategoryActive` through `tenantDb`

**Files:**
- Modify: `src/app/actions/adminActions.ts` (imports + `toggleCategoryActive`)
- Modify: `src/tests/unit/actions/adminActions.test.ts`

- [ ] **Step 1: Update the action**

In `src/app/actions/adminActions.ts`:

1. Change the `next/cache` import to `import { revalidatePath, revalidateTag } from 'next/cache';`.
2. Add below the existing `@/lib/validation` import:

```ts
import { requireTenant, TenantResolutionError } from '@/lib/tenant';
import type { Tenant } from '@/lib/tenant';
import { tenantDb } from '@/lib/tenantDb';
```

3. Replace the whole `toggleCategoryActive` function with:

```ts
export async function toggleCategoryActive(id: string, isActive: boolean) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(id)) return { success: false, error: 'Invalid category ID' };

  let tenant: Tenant;
  try {
    tenant = await requireTenant();
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return { success: false, error: 'Unknown restaurant' };
    }
    throw err;
  }

  const { error } = await tenantDb(tenant.id)
    .update('categories', { is_active: isActive })
    .eq('id', id);

  if (error) {
    logger.error('Failed to toggle category:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  revalidateTag(`menu:${tenant.id}`);
  return { success: true };
}
```

- [ ] **Step 2: Update the unit test mocks**

In `src/tests/unit/actions/adminActions.test.ts`:

1. Add this hoisted block next to the existing `mocks` block:

```ts
const tenantMocks = vi.hoisted(() => {
  class TenantResolutionError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'TenantResolutionError';
    }
  }
  return {
    mockRequireTenant: vi.fn(),
    mockTenantDb: vi.fn(),
    mockTenantUpdate: vi.fn(),
    mockTenantEq: vi.fn(),
    TenantResolutionError,
  };
});
```

2. Add these mocks next to the existing `vi.mock('@/lib/auth', ...)`:

```ts
vi.mock('@/lib/tenant', () => ({
  requireTenant: tenantMocks.mockRequireTenant,
  TenantResolutionError: tenantMocks.TenantResolutionError,
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: tenantMocks.mockTenantDb,
}));
```

3. Replace `vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));` with:

```ts
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));
```

4. Add `revalidateTag` to the existing `next/cache` import in the assertions section:

```ts
import { revalidatePath, revalidateTag } from 'next/cache';
```

5. Inside `beforeEach`, after the existing chain wiring, add:

```ts
    tenantMocks.mockRequireTenant.mockResolvedValue({
      id: 'tenant-a',
      slug: 'resto-a',
      name: 'A',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
    tenantMocks.mockTenantEq.mockResolvedValue({ error: null });
    tenantMocks.mockTenantUpdate.mockReturnValue({ eq: tenantMocks.mockTenantEq });
    tenantMocks.mockTenantDb.mockReturnValue({ update: tenantMocks.mockTenantUpdate });
```

6. Replace the existing `describe('toggleCategoryActive', ...)` block (currently one test asserting `mocks.mockUpdate` was called with `{ is_active: false }`) with:

```ts
  describe('toggleCategoryActive', () => {
    it('writes through tenantDb scoped to the request tenant', async () => {
      const result = await toggleCategoryActive(VALID_CAT, false);
      expect(result.success).toBe(true);
      expect(tenantMocks.mockRequireTenant).toHaveBeenCalled();
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-a');
      expect(tenantMocks.mockTenantUpdate).toHaveBeenCalledWith('categories', { is_active: false });
      expect(tenantMocks.mockTenantEq).toHaveBeenCalledWith('id', VALID_CAT);
      expect(revalidateTag).toHaveBeenCalledWith('menu:tenant-a');
    });

    it('returns an error when the tenant cannot be resolved', async () => {
      tenantMocks.mockRequireTenant.mockRejectedValueOnce(
        new tenantMocks.TenantResolutionError('No tenant in request path')
      );
      const result = await toggleCategoryActive(VALID_CAT, false);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unknown restaurant');
    });

    it('propagates DB failures from the scoped write', async () => {
      tenantMocks.mockTenantEq.mockResolvedValueOnce({ error: { message: 'DB error' } });
      const result = await toggleCategoryActive(VALID_CAT, false);
      expect(result.success).toBe(false);
      expect(result.error).toBe('DB error');
    });
  });
```

- [ ] **Step 3: Run the suite**

```powershell
npx vitest run src/tests/unit/actions/adminActions.test.ts
npm run lint
```

Expected: PASS (all existing admin tests + 3 updated toggleCategoryActive tests); lint clean.

- [ ] **Step 4: Commit**

```powershell
git add src/app/actions/adminActions.ts src/tests/unit/actions/adminActions.test.ts
git commit -m "feat(mt): route toggleCategoryActive through the tenant gatekeeper"
```

---

### Task 9: A-vs-B integration proof (menu, offers, settings, admin write)

**Files:**
- Modify: `src/tests/integration/tenancy/menu-isolation.test.ts`

- [ ] **Step 1: Add the isolation tests**

At the top of `src/tests/integration/tenancy/menu-isolation.test.ts`, extend the imports:

```ts
import { loadHomeMenuForTenant } from '@/lib/homeMenu';
import { tenantDb } from '@/lib/tenantDb';
```

Inside the `describe`, add a `seeded` holder and seed in `beforeAll` (after the two `provisionTenant` calls):

```ts
  let seededA: { categoryId: string; itemId: string };
  let seededB: { categoryId: string; itemId: string };
```

```ts
    seededA = await seedCatalog(admin, tenantA, `${tag} A`);
    seededB = await seedCatalog(admin, tenantB, `${tag} B`);
```

Add `seedCatalog` to the helper import from `./tenant-helpers`.

Then add these tests inside the `describe`:

```ts
  it('serves each tenant only its own menu (A-vs-B read)', async () => {
    const menuA = await loadHomeMenuForTenant(tenantA);
    const menuB = await loadHomeMenuForTenant(tenantB);

    expect(menuA).not.toBeNull();
    expect(menuB).not.toBeNull();

    expect(menuA?.items.map((item) => item.name)).toContain(`${tag} A Dish`);
    expect(menuA?.items.map((item) => item.name)).not.toContain(`${tag} B Dish`);
    expect(menuB?.items.map((item) => item.name)).toContain(`${tag} B Dish`);
    expect(menuB?.items.map((item) => item.name)).not.toContain(`${tag} A Dish`);

    expect(menuA?.categories).toContain(`${tag} A Category`);
    expect(menuA?.categories).not.toContain(`${tag} B Category`);
  });

  it('tenantDb cannot write another tenant rows (A-vs-B write)', async () => {
    const cross = await tenantDb(tenantA)
      .update('categories', { is_active: false })
      .eq('id', seededB.categoryId);
    expect(cross.error).toBeNull();

    const { data: untouched, error: readError } = await admin
      .from('categories')
      .select('is_active')
      .eq('id', seededB.categoryId)
      .single();
    expect(readError).toBeNull();
    expect(untouched?.is_active).toBe(true);

    const own = await tenantDb(tenantA)
      .update('categories', { is_active: false })
      .eq('id', seededA.categoryId);
    expect(own.error).toBeNull();

    const { data: changed } = await admin
      .from('categories')
      .select('is_active')
      .eq('id', seededA.categoryId)
      .single();
    expect(changed?.is_active).toBe(false);
  });
```

- [ ] **Step 2: Run the full tenancy suite**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/tenancy/menu-isolation.test.ts
```

Expected: PASS (7 tests). If the two cached reads interfere, call `loadHomeMenuForTenant` (uncached) as written — never `getHomeMenuData`.

- [ ] **Step 3: Commit**

```powershell
git add src/tests/integration/tenancy/menu-isolation.test.ts
git commit -m "test(mt): A-vs-B menu, offer, settings and admin-write isolation proof"
```

---

### Task 10: Static gate R1–R3 (+ header single-definition gate)

**Files:**
- Create: `scripts/check-tenant-scoping.mjs`
- Modify: `package.json`

- [ ] **Step 1: Write the gate script**

Create `scripts/check-tenant-scoping.mjs` with exactly:

```js
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.cwd();

const TENANT_TABLES = [
  'addon_groups',
  'addon_items',
  'attributes',
  'categories',
  'items',
  'menu_items',
  'offers',
  'restaurant_settings_v2',
  'taxes',
  'variations',
];

// Tenant RPCs must accept p_restaurant_id. Empty until M7 rewrites the RPC surface.
const TENANT_RPCS = [];

// Pre-approved debt, each with its conversion phase. Converted in P2+; remove
// an entry in the same change that converts the file. Never add one without a
// phase label pointing at the REPORT §9 build order.
const DEBT_ALLOWLIST = new Map([
  ['src/app/actions/adminActions.ts', 'P2 (partial conversion)'],
  ['src/app/actions/menuActions.ts', 'P6 (delete unused action)'],
  ['src/app/actions/onboardingActions.ts', 'P4 (accounts/provisioning)'],
  ['src/app/actions/orderActions.ts', 'P2 (order graph)'],
  ['src/app/actions/ratingActions.ts', 'P2 (order graph)'],
  ['src/lib/tenantDb.ts', 'gatekeeper itself'],
]);

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function stripComments(line) {
  return line
    .replace(/\r$/, '')
    .replace(/\{\/\*.*?\*\/\s*$/, '')
    .replace(/\/\*.*?\*\//g, '')
    .replace(/\/\/.*/, '');
}

const failures = [];
function check(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

const sourceFiles = walk(join(root, 'src')).filter(
  (file) =>
    /\.(ts|tsx)$/.test(file) &&
    !file.includes(`${join('src', 'tests')}`) &&
    !file.includes('.test.')
);

const tablePattern = /supabaseAdmin\s*\.\s*from\(\s*['"]([a-z_0-9]+)['"]\s*\)/;
const scopedPattern =
  /\.eq\(\s*['"]restaurant_id['"]|\.in\(\s*['"]restaurant_id['"]|\.match\(\s*\{\s*restaurant_id/;

check('R1: tenant-table reads/writes are filtered by restaurant_id', () => {
  const offenders = [];
  for (const file of sourceFiles) {
    const rel = relative(root, file).split('\\').join('/');
    if (DEBT_ALLOWLIST.has(rel)) continue;
    const lines = readFileSync(file, 'utf8').split('\n').map(stripComments);
    lines.forEach((line, index) => {
      const match = tablePattern.exec(line);
      if (!match || !TENANT_TABLES.includes(match[1])) return;
      const window = lines.slice(index, index + 10).join('\n');
      if (!scopedPattern.test(window)) {
        offenders.push(`${rel}:${index + 1} (${match[1]})`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

check('R2: tenant-table inserts inject restaurant_id', () => {
  const offenders = [];
  for (const file of sourceFiles) {
    const rel = relative(root, file).split('\\').join('/');
    if (DEBT_ALLOWLIST.has(rel)) continue;
    const lines = readFileSync(file, 'utf8').split('\n').map(stripComments);
    lines.forEach((line, index) => {
      const match = tablePattern.exec(line);
      if (!match || !TENANT_TABLES.includes(match[1])) return;
      const window = lines.slice(index, index + 10).join('\n');
      const isWrite = /\.(insert|upsert)\s*\(/.test(window);
      if (isWrite && !/restaurant_id/.test(window)) {
        offenders.push(`${rel}:${index + 1} (${match[1]})`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

check('R3: tenant RPC calls pass p_restaurant_id', () => {
  if (TENANT_RPCS.length === 0) return;
  const offenders = [];
  const rpcPattern = /\.rpc\(\s*['"]([a-z_0-9]+)['"]/;
  for (const file of sourceFiles) {
    const rel = relative(root, file).split('\\').join('/');
    if (DEBT_ALLOWLIST.has(rel)) continue;
    const lines = readFileSync(file, 'utf8').split('\n').map(stripComments);
    lines.forEach((line, index) => {
      const match = rpcPattern.exec(line);
      if (!match || !TENANT_RPCS.includes(match[1])) return;
      const window = lines.slice(index, index + 10).join('\n');
      if (!/p_restaurant_id/.test(window)) {
        offenders.push(`${rel}:${index + 1} (${match[1]})`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

check('R9: the tenant header name is defined exactly once', () => {
  const offenders = sourceFiles
    .map((file) => relative(root, file).split('\\').join('/'))
    .filter(
      (rel) => rel !== 'src/lib/tenantSlug.ts' && /x-go4bite-tenant/.test(readFileSync(join(root, rel), 'utf8'))
    );
  assert.deepEqual(offenders, []);
});

if (failures.length > 0) {
  console.error(`\n${failures.length} tenant-scoping gate(s) failed`);
  process.exit(1);
}
console.log('\nAll tenant-scoping gates passed');
```

- [ ] **Step 2: Wire it into `verify:static`**

In `package.json`, replace:

```json
    "verify:static": "node scripts/check-static-gates.mjs",
```

with:

```json
    "verify:static": "node scripts/check-static-gates.mjs && node scripts/check-tenant-scoping.mjs",
```

- [ ] **Step 3: Run the gate and reconcile the debt list**

```powershell
npm run verify:static
```

Expected: `check-static-gates` all PASS, then `All tenant-scoping gates passed`. If R1/R2 name additional legacy files, add each to `DEBT_ALLOWLIST` with the phase from REPORT §9 — never silence a converted file.

- [ ] **Step 4: Prove the gate fails on a violation**

Create `src/lib/__tenant-gate-selftest.ts` with exactly:

```ts
import { supabaseAdmin } from '@/lib/supabaseAdmin';

export function leak() {
  return supabaseAdmin.from('menu_items').select('*');
}
```

Run:

```powershell
npm run verify:static
```

Expected: `FAIL R1` naming `src/lib/__tenant-gate-selftest.ts` and a non-zero exit. Delete the file and re-run — expected all PASS.

- [ ] **Step 5: Commit**

```powershell
git add scripts/check-tenant-scoping.mjs package.json
git commit -m "chore(mt): static tenant-scoping gates R1-R3 wired into verify:static"
```

---

### Task 11: Final verification (tier 3) before handoff

**Files:** none.

- [ ] **Step 1: Lint + static gates**

```powershell
npm run lint
npm run verify:static
```

Expected: both clean.

- [ ] **Step 2: Targeted suites**

```powershell
npx vitest run src/tests/unit/lib/tenant.test.ts src/tests/unit/lib/tenantDb.test.ts src/tests/unit/lib/proxy-tenant.test.ts src/tests/unit/lib/middleware.test.ts src/tests/unit/lib/homeMenu.test.ts src/tests/unit/actions/adminActions.test.ts
```

Expected: all PASS.

- [ ] **Step 3: Full unit suite + build**

```powershell
npm run test
npm run build
```

Expected: full suite green (no regressions in unrelated tests), production build succeeds.

- [ ] **Step 4: Integration proof against the migrated DB**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/tenancy/menu-isolation.test.ts
```

Expected: PASS (7 tests) — or SKIP only if the DB env is absent (record that explicitly).

- [ ] **Step 5: E2E smoke (if Playwright env is available)**

```powershell
npm run test:e2e:smoke
```

Expected: green — the apex bridge in `page.tsx` keeps existing root-URL specs working until P6.

- [ ] **Step 6: Report status**

Summarize for the user: files changed, migrations applied, tests run (with counts), any skips, and remaining P2 items. Do NOT edit `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md` (it has uncommitted edits and is the source spec).

