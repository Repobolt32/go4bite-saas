# Petpooja POS Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Let a multi-tenant go4bite tenant connect its own Petpooja outlet, mirror Petpooja's menu, push website orders into Petpooja, and reflect Petpooja status/stock/store changes without cross-tenant leakage.

**Architecture:** Petpooja is an adapter under `src/lib/pos/**`. Core tables stay vendor-neutral; new tables are only `pos_integrations`, `pos_menu_map`, `pos_order_map`, `pos_events`. Public callbacks arrive at `/<slug>/api/pos/petpooja/*`; the tenant proxy strips the slug and sets `x-go4bite-tenant`. Every query is pinned to one `restaurant_id`, and every callback asserts the path tenant and the Petpooja `restID`.

**Tech Stack:** Next.js 16.3.8 App Router (`proxy.ts`, route handlers), React 19.2.4, TypeScript strict, Supabase Postgres + service-role client, Vitest, Playwright, Node `crypto` AES-256-GCM.

**Read first:**

- Spec: `docs/specs/2026-11-11-petpooja-pos-integration-SPEC.md`
- SaaS plan: `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md` §C2–C5, §G, §E4
- Official contract: `https://onlineorderingapisv210.docs.apiary.io/`
- Next 16 proxy: `node_modules/next/dist/docs/01-app/01-getting-started/16-proxy.md`

---

## 0. Preconditions

### 0.1 Tenant-core gate (hard stop)

This plan is **P4.5** in the SaaS build order: it starts after **P1-P4** are complete. P1 alone is not enough. Verify all of the following; if any check fails, stop and execute the missing phase from the SaaS report's §9 build order first.

```powershell
# P1: tenant core
Test-Path src/lib/tenant.ts
Test-Path src/lib/tenantDb.ts
Select-String -LiteralPath src/proxy.ts -Pattern "x-go4bite-tenant"
Select-String -LiteralPath src/proxy.ts -Pattern "RESERVED_SLUGS"

# P2: order graph tenancy (orders/order_items in TENANT_TABLES + restaurant_id)
Select-String -LiteralPath src/lib/tenantDb.ts -Pattern "'orders'"
Select-String -Path supabase/migrations/*.sql -Pattern "order_items.*restaurant_id"

# P3: rider memberships
Select-String -Path supabase/migrations/*.sql -Pattern "CREATE TABLE.*rider_memberships"

# P4: accounts/auth
Select-String -Path supabase/migrations/*.sql -Pattern "CREATE TABLE.*accounts"

# Required helper
Select-String -LiteralPath src/lib/tenantDb.ts -Pattern "upsert"
```

Expected: all paths `True`, all searches match. If `orders` is not in `TENANT_TABLES`, P2 is incomplete; do not call `tenantDb(...).select('orders')` yet.

Required P1 interfaces:

```ts
// src/lib/tenant.ts
export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended' | 'closed';
  timezone: string;
  currency: string;
}
export function getTenantSlugFromHeaders(): string | null;
export async function resolveTenantBySlug(slug: string): Promise<Tenant | null>;
export async function requireTenant(): Promise<Tenant>;
export async function requireTenantId(): Promise<string>;
export async function assertTenantMatchesSession(tenantId: string, sessionTenantId: unknown): Promise<void>;
```

```ts
// src/lib/tenantDb.ts
export interface TenantDb {
  select(table: string, cols: string): Promise<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>;
  insert(table: string, rows: Record<string, unknown> | Record<string, unknown>[]): Promise<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>;
  update(table: string, patch: Record<string, unknown>): {
    eq(column: string, value: unknown): Promise<{ data: Record<string, unknown>[] | null; error: { message: string } | null; count: number | null }>;
  };
  upsert(table: string, rows: Record<string, unknown> | Record<string, unknown>[], onConflict: string): Promise<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>;
  rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }>;
}
export function tenantDb(tenantId: string): TenantDb;
```

`tenantDb.upsert` is implemented (2026-11-20). Do not bypass `tenantDb` for core tenant tables. POS tables (`pos_*`) are added in M12; they use the typed `posDb` client in `src/lib/pos/repository.ts`, and every query must filter `restaurant_id`. Add the four `pos_*` tables to `TENANT_TABLES` and extend `scripts/check-tenant-scoping.mjs` in the same M12 change, or the static gate will not catch unscoped POS access.

### 0.2 Decisions used here

| ID | Decision |
|---|---|
| Q6 | Dual-mode: native-menu tenants remain; POS is additive. |
| Q7 | Website collects via Razorpay; COD pushes immediately; online pushes after `payment_status='paid'`. |
| Q8 | Website riders own delivery: `enable_delivery=0`; rider progress via `rider_status_update`. |
| Q9 | No website→POS menu write-back. Petpooja is menu master. |
| Q10 | Callbacks optional. Manual admin status + push reconciliation must work without them. |

If Q7/Q8 changes, only `buildPaymentFields()` and the rider bridge change.

### 0.3 Encryption key

```dotenv
# 32-byte key, base64 or 64-char hex. Never expose to the browser.
APP_ENCRYPTION_KEY=
```

Generate:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Production uses a different key from the deployment secret store. Rotating it makes existing rows undecryptable; rotation is out of scope.

### 0.4 File map

```text
src/types/pos.ts
src/lib/pos/{credentials,errors,types,petpoojaClient,normalizeMenu,repository,menuSync,storefront,checkout,status,manualStatus,orderPayload,orderPush,callbacks,cancel,riderPush}.ts
src/app/actions/posActions.ts
src/app/api/pos/petpooja/{menu,order-status,stock,store}/route.ts
src/app/api/cron/pos-reconcile/route.ts
src/app/admin/settings/pos/page.tsx
src/components/admin/PosSettingsForm.tsx
src/tests/unit/pos/{credentials,client,normalizeMenu,orderPayload,status,checkout}.test.ts
src/tests/integration/pos/{m12,menuSync,connect,storefront,orderPush,callbacks,reconciliation}.test.ts
src/tests/e2e/pos-smoke.spec.ts
src/tests/pos/{fixtures,fakePetpooja}.ts
supabase/migrations/20261120000000_pos_integration.sql   (create)
scripts/apply_migrations.mjs                             (modify)
scripts/check-tenant-scoping.mjs                         (modify)
src/app/actions/{orderActions,adminActions,riderActions}.ts (modify)
src/app/admin/menu/page.tsx                              (modify)
src/lib/homeMenu.ts                                      (modify)
vercel.json                                              (create if missing)
docs/runbooks/petpooja-pilot.md                          (create)
```

---

## Task 1: M12 schema and POS row types

**Files:**
- Create: `supabase/migrations/20261120000000_pos_integration.sql`
- Modify: `scripts/apply_migrations.mjs`
- Create: `src/types/pos.ts`
- Create: `src/tests/integration/pos/m12.test.ts`

- [ ] **Step 1: Write the migration**

```sql
-- M12: Petpooja POS adapter tables. Additive.
-- Rollback: DROP TABLE IF EXISTS public.pos_events, public.pos_order_map, public.pos_menu_map, public.pos_integrations;

CREATE TABLE IF NOT EXISTS public.pos_integrations (
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('petpooja')),
  external_restaurant_id TEXT NOT NULL,
  app_key_enc TEXT NOT NULL,
  app_secret_enc TEXT NOT NULL,
  access_token_enc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'error', 'disabled')),
  store_status TEXT NOT NULL DEFAULT '1' CHECK (store_status IN ('0', '1')),
  store_turn_on_time TIMESTAMPTZ,
  store_reason TEXT,
  last_menu_sync_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, provider),
  UNIQUE (provider, external_restaurant_id)
);

CREATE TABLE IF NOT EXISTS public.pos_menu_map (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('petpooja')),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('category', 'item', 'variation', 'addon_group', 'addon_item', 'tax')),
  local_id UUID,
  external_id TEXT NOT NULL,
  raw JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, provider, entity_type, external_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS pos_menu_map_local_unique
  ON public.pos_menu_map (restaurant_id, provider, entity_type, local_id)
  WHERE local_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS pos_menu_map_tenant_type_idx
  ON public.pos_menu_map (restaurant_id, provider, entity_type);

CREATE TABLE IF NOT EXISTS public.pos_order_map (
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('petpooja')),
  external_order_id TEXT,
  client_order_id TEXT NOT NULL,
  push_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (push_status IN ('pending', 'pushing', 'pushed', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  last_attempt_at TIMESTAMPTZ,
  pushed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, order_id),
  UNIQUE (restaurant_id, provider, client_order_id)
);

CREATE INDEX IF NOT EXISTS pos_order_map_retry_idx
  ON public.pos_order_map (provider, push_status, next_attempt_at);

CREATE TABLE IF NOT EXISTS public.pos_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('petpooja')),
  event_type TEXT NOT NULL CHECK (event_type IN ('push_menu', 'order_status', 'stock', 'store_status')),
  external_event_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  UNIQUE (restaurant_id, provider, event_type, external_event_id)
);

CREATE INDEX IF NOT EXISTS pos_events_tenant_received_idx
  ON public.pos_events (restaurant_id, received_at DESC);

CREATE OR REPLACE FUNCTION public.assert_pos_order_tenant()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE actual_tenant UUID;
BEGIN
  SELECT restaurant_id INTO actual_tenant FROM public.orders WHERE id = NEW.order_id;
  IF actual_tenant IS NULL OR actual_tenant <> NEW.restaurant_id THEN
    RAISE EXCEPTION 'pos_order_map tenant mismatch for order %', NEW.order_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS pos_order_map_tenant_guard ON public.pos_order_map;
CREATE TRIGGER pos_order_map_tenant_guard
  BEFORE INSERT OR UPDATE ON public.pos_order_map
  FOR EACH ROW EXECUTE FUNCTION public.assert_pos_order_tenant();

ALTER TABLE public.pos_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_menu_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_order_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.pos_integrations, public.pos_menu_map,
  public.pos_order_map, public.pos_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_integrations, public.pos_menu_map,
  public.pos_order_map, public.pos_events TO service_role;
```

- [ ] **Step 2: Register the migration**

Append to the `files` array in `scripts/apply_migrations.mjs`:

```js
'supabase/migrations/20261120000000_pos_integration.sql',
```

- [ ] **Step 3: Write POS row/database types**

`src/types/pos.ts`:

```ts
export type PosProvider = 'petpooja';
export type PosEntityType = 'category' | 'item' | 'variation' | 'addon_group' | 'addon_item' | 'tax';
export type PosPushStatus = 'pending' | 'pushing' | 'pushed' | 'failed' | 'cancelled';
export type PosEventType = 'push_menu' | 'order_status' | 'stock' | 'store_status';

export interface PosIntegrationRow {
  restaurant_id: string;
  provider: PosProvider;
  external_restaurant_id: string;
  app_key_enc: string;
  app_secret_enc: string;
  access_token_enc: string;
  status: 'connected' | 'error' | 'disabled';
  store_status: '0' | '1';
  store_turn_on_time: string | null;
  store_reason: string | null;
  last_menu_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PosMenuMapRow {
  id: string;
  restaurant_id: string;
  provider: PosProvider;
  entity_type: PosEntityType;
  local_id: string | null;
  external_id: string;
  raw: Record<string, unknown>;
  synced_at: string;
}

export interface PosOrderMapRow {
  restaurant_id: string;
  order_id: string;
  provider: PosProvider;
  external_order_id: string | null;
  client_order_id: string;
  push_status: PosPushStatus;
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  last_attempt_at: string | null;
  pushed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PosEventRow {
  id: string;
  restaurant_id: string;
  provider: PosProvider;
  event_type: PosEventType;
  external_event_id: string;
  payload: Record<string, unknown>;
  status: 'received' | 'processed' | 'ignored' | 'failed';
  received_at: string;
  processed_at: string | null;
}

type Table<Row> = { Row: Row; Insert: Partial<Row>; Update: Partial<Row>; Relationships: [] };

export interface PosDatabase {
  public: {
    Tables: {
      pos_integrations: Table<PosIntegrationRow>;
      pos_menu_map: Table<PosMenuMapRow>;
      pos_order_map: Table<PosOrderMapRow>;
      pos_events: Table<PosEventRow>;
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
```

- [ ] **Step 4: Write the schema test**

`src/tests/integration/pos/m12.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

const configured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL &&
  (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
);

describe.skipIf(!configured)('M12 POS schema', () => {
  it('exposes the four POS tables to service_role', async () => {
    for (const table of ['pos_integrations', 'pos_menu_map', 'pos_order_map', 'pos_events']) {
      const { error } = await supabaseAdmin.from(table).select('*').limit(1);
      expect(error, table).toBeNull();
    }
  });

  it('denies anon reads', async () => {
    const anon = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );
    for (const table of ['pos_integrations', 'pos_menu_map', 'pos_order_map', 'pos_events']) {
      const { data, error } = await anon.from(table).select('*').limit(1);
      expect(data?.length ?? 0, table).toBe(0);
      expect(error ?? null, table).not.toBeNull();
    }
  });
});
```

- [ ] **Step 5: Apply and verify**

```powershell
node scripts/apply_migrations.mjs
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/m12.test.ts
```

Expected: migration succeeds; both tests pass. If P1 changed the replay path, keep the runner entry and apply M12 the same way P1 applies migrations.

- [ ] **Step 6: Commit**

```powershell
git add supabase/migrations/20261120000000_pos_integration.sql scripts/apply_migrations.mjs src/types/pos.ts src/tests/integration/pos/m12.test.ts
git commit -m "feat(pos): add M12 POS adapter tables"
```

---

## Task 2: Encrypt tenant credentials

**Files:**
- Create: `src/lib/pos/errors.ts`
- Create: `src/lib/pos/credentials.ts`
- Create: `src/tests/unit/pos/credentials.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { encryptSecret, decryptSecret } from '@/lib/pos/credentials';

const KEY = Buffer.alloc(32, 7).toString('base64');

describe('POS credential encryption', () => {
  beforeEach(() => vi.stubEnv('APP_ENCRYPTION_KEY', KEY));
  afterEach(() => vi.unstubAllEnvs());

  it('round-trips a secret', () => {
    const encrypted = encryptSecret('app-secret-value');
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(encrypted).not.toContain('app-secret-value');
    expect(decryptSecret(encrypted)).toBe('app-secret-value');
  });

  it('uses a fresh IV every time', () => {
    expect(encryptSecret('same')).not.toBe(encryptSecret('same'));
  });

  it('rejects tampered ciphertext', () => {
    const [v, iv, tag, data] = encryptSecret('secret').split(':');
    const tampered = `${v}:${iv}:${tag}:${data.slice(0, -2)}AA`;
    expect(() => decryptSecret(tampered)).toThrow();
  });

  it('fails closed without a key', () => {
    vi.stubEnv('APP_ENCRYPTION_KEY', '');
    expect(() => encryptSecret('secret')).toThrow('APP_ENCRYPTION_KEY is not configured');
  });
});
```

- [ ] **Step 2: Confirm it fails**

```powershell
npx vitest run src/tests/unit/pos/credentials.test.ts
```

Expected: FAIL, module missing.

- [ ] **Step 3: Implement errors and crypto**

`src/lib/pos/errors.ts`:

```ts
export class PosError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'PosError';
  }
}
export class PosAuthError extends PosError {
  constructor(message = 'Petpooja rejected the credentials') { super(message, 'pos_auth'); this.name = 'PosAuthError'; }
}
export class PosTransientError extends PosError {
  constructor(message = 'Petpooja is temporarily unavailable') { super(message, 'pos_transient'); this.name = 'PosTransientError'; }
}
export class PosPermanentError extends PosError {
  constructor(message: string) { super(message, 'pos_permanent'); this.name = 'PosPermanentError'; }
}
export class PosRestIdMismatchError extends PosError {
  constructor() { super('Petpooja restaurant id does not match this tenant', 'pos_restid_mismatch'); this.name = 'PosRestIdMismatchError'; }
}
export class PosMappingError extends PosError {
  constructor(message: string) { super(message, 'pos_mapping'); this.name = 'PosMappingError'; }
}
```

`src/lib/pos/credentials.ts`:

```ts
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';

function encryptionKey(): Buffer {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error('APP_ENCRYPTION_KEY is not configured');
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('APP_ENCRYPTION_KEY must decode to exactly 32 bytes');
  return key;
}

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join(':');
}

export function decryptSecret(payload: string): string {
  const [version, ivB64, tagB64, dataB64] = payload.split(':');
  if (version !== VERSION || !ivB64 || !tagB64 || !dataB64) throw new Error('Invalid encrypted secret');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
}

export interface PosCredentials {
  appKey: string;
  appSecret: string;
  accessToken: string;
  restId: string;
}

export function encryptCredentials(input: PosCredentials) {
  return {
    app_key_enc: encryptSecret(input.appKey),
    app_secret_enc: encryptSecret(input.appSecret),
    access_token_enc: encryptSecret(input.accessToken),
  };
}

export function decryptCredentials(row: {
  app_key_enc: string; app_secret_enc: string; access_token_enc: string; external_restaurant_id: string;
}): PosCredentials {
  return {
    appKey: decryptSecret(row.app_key_enc),
    appSecret: decryptSecret(row.app_secret_enc),
    accessToken: decryptSecret(row.access_token_enc),
    restId: row.external_restaurant_id,
  };
}
```

- [ ] **Step 4: Run the test**

```powershell
npx vitest run src/tests/unit/pos/credentials.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/lib/pos/errors.ts src/lib/pos/credentials.ts src/tests/unit/pos/credentials.test.ts
git commit -m "feat(pos): encrypt per-tenant Petpooja credentials"
```

---

## Task 3: Petpooja HTTP adapter

**Files:**
- Create: `src/lib/pos/types.ts`
- Create: `src/lib/pos/petpoojaClient.ts`
- Create: `src/tests/unit/pos/client.test.ts`

- [ ] **Step 1: Write the failing client test**

```ts
import { describe, it, expect, vi } from 'vitest';
import { createPetpoojaClient } from '@/lib/pos/petpoojaClient';
import { PosAuthError, PosTransientError } from '@/lib/pos/errors';

const credentials = { appKey: 'key-123', appSecret: 'secret-123', accessToken: 'token-123', restId: '1001' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Petpooja client', () => {
  it('fetches a menu with header auth and the restID body', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({ success: '1', restaurants: [] }));
    await createPetpoojaClient(credentials, fetchImpl).fetchMenu();
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe('https://qle1yy2ydc.execute-api.ap-southeast-1.amazonaws.com/V1/mapped_restaurant_menus');
    expect(init?.method).toBe('POST');
    const headers = new Headers(init?.headers);
    expect(headers.get('app-key')).toBe('key-123');
    expect(headers.get('app-secret')).toBe('secret-123');
    expect(headers.get('access-token')).toBe('token-123');
    expect(JSON.parse(String(init?.body))).toEqual({ restID: '1001' });
  });

  it('posts save_order with credentials in the body', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({
      success: '1', restID: '1001', clientOrderID: 'order-1', orderID: 'POS-1',
    }));
    const result = await createPetpoojaClient(credentials, fetchImpl).saveOrder({
      Restaurant: { details: { res_name: 'A', address: 'B', contact_information: 'C', restID: '1001' } },
      Customer: { details: { name: 'N', phone: '9999999999', address: 'A', latitude: '0', longitude: '0' } },
      Order: { details: {
        orderID: 'order-1', preorder_date: '2026-11-11', preorder_time: '12:00:00',
        service_charge: '0', sc_tax_amount: '0', delivery_charges: '0', dc_tax_percentage: '0',
        dc_tax_amount: '0', pc_tax_percentage: '0', pc_tax_amount: '0', order_type: 'H',
        advanced_order: 'N', payment_type: 'COD', table_no: '', no_of_persons: '0',
        discount_total: '0', tax_total: '0', discount_type: 'F', total: '100',
        description: '', created_on: '2026-11-11 12:00:00', enable_delivery: 0,
        callback_url: 'https://example.com/s/api/pos/petpooja/order-status',
      } },
      OrderItem: { details: [] }, Tax: { details: [] }, Discount: { details: [] },
    });
    expect(result.externalOrderId).toBe('POS-1');
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body.app_key).toBe('key-123');
    expect(body.access_token).toBe('token-123');
    expect(body.orderinfo.OrderInfo.Order.details.orderID).toBe('order-1');
    expect(body.orderinfo.device_type).toBe('Web');
  });

  it('maps 401 to PosAuthError and 503 to PosTransientError', async () => {
    const auth = createPetpoojaClient(credentials, vi.fn<typeof fetch>().mockResolvedValue(json({}, 401)));
    await expect(auth.fetchMenu()).rejects.toBeInstanceOf(PosAuthError);
    const down = createPetpoojaClient(credentials, vi.fn<typeof fetch>().mockResolvedValue(json({}, 503)));
    await expect(down.fetchMenu()).rejects.toBeInstanceOf(PosTransientError);
  });
});
```

- [ ] **Step 2: Confirm it fails**

```powershell
npx vitest run src/tests/unit/pos/client.test.ts
```

Expected: FAIL, modules missing.

- [ ] **Step 3: Define contract types**

`src/lib/pos/types.ts`:

```ts
export interface PetpoojaMenuVariation {
  variationid: string; name: string; price: string; active?: string;
}
export interface PetpoojaAddonGroupRef {
  addon_group_id: string; addon_item_selection_min: string; addon_item_selection_max: string;
}
export interface PetpoojaAddonItem {
  addonitemid: string; addonitem_name: string; addonitem_price: string; active?: string;
}
export interface PetpoojaAddonGroup {
  addongroupid: string; addongroup_name: string; active?: string; addongroupitems: PetpoojaAddonItem[];
}
export interface PetpoojaMenuCategory {
  categoryid: string; categoryname: string; categoryrank?: string; active?: string;
}
export interface PetpoojaMenuTax {
  taxid: string; taxname: string; tax: string; taxtype?: string; active?: string;
}
export interface PetpoojaMenuItem {
  itemid: string; itemname: string; price: string; item_categoryid: string;
  active?: string; in_stock?: string; itemdescription?: string; item_tax?: string;
  item_tags?: string[]; variation?: PetpoojaMenuVariation[]; addon?: PetpoojaAddonGroupRef[];
}
export interface PetpoojaMenuPayload {
  success: string;
  restaurants?: Array<{ restaurantid: string; active?: string; details?: Record<string, unknown> }>;
  categories?: PetpoojaMenuCategory[];
  items?: PetpoojaMenuItem[];
  addongroups?: PetpoojaAddonGroup[];
  taxes?: PetpoojaMenuTax[];
}
export interface PetpoojaOrderDetails {
  orderID: string; preorder_date: string; preorder_time: string;
  service_charge: string; sc_tax_amount: string; delivery_charges: string;
  dc_tax_percentage: string; dc_tax_amount: string; pc_tax_percentage: string; pc_tax_amount: string;
  order_type: 'H' | 'P' | 'D'; advanced_order: 'Y' | 'N';
  payment_type: 'COD' | 'CARD' | 'CREDIT' | 'ONLINE' | 'OTHER';
  table_no: string; no_of_persons: string; discount_total: string; tax_total: string;
  discount_type: 'P' | 'F'; total: string; description: string; created_on: string;
  enable_delivery: 0 | 1; callback_url: string;
}
export interface PetpoojaOrderItem {
  id: string; name: string; tax_inclusive: boolean;
  gst_liability?: 'vendor' | 'restaurant';
  item_tax: Array<{ id: string; name: string; tax_percentage: string; amount: string }>;
  item_discount: string; final_price: string; price: string; quantity: string;
  description: string; variation_name: string; variation_id: string;
  AddonItem: { details: [] };
}
export interface PetpoojaSaveOrderRequest {
  Restaurant: { details: { res_name: string; address: string; contact_information: string; restID: string } };
  Customer: { details: { email?: string; name: string; address: string; phone: string; latitude?: string; longitude?: string } };
  Order: { details: PetpoojaOrderDetails };
  OrderItem: { details: PetpoojaOrderItem[] };
  Tax: { details: Array<{ id: string; title: string; type: 'P' | 'F'; price: string; tax: string; restaurant_liable_amt?: string }> };
  Discount: { details: Array<{ id: string; title: string; type: 'P' | 'F'; price: string }> };
}
export interface PetpoojaSaveOrderResponse {
  success: string; message?: string; restID?: string; clientOrderID?: string; orderID?: string;
}
export interface PetpoojaOrderStatusRequest {
  restID: string; orderID: string; status: string; cancel_reason?: string;
  minimum_prep_time?: string; minimum_delivery_time?: string;
  rider_name?: string; rider_phone_number?: string; is_modified?: boolean | string;
}
export interface PetpoojaCancelResponse {
  success: string; message?: string; restID?: string; orderID?: string; status?: string;
}
export interface PetpoojaRiderStatus {
  status: 'rider-assigned' | 'rider-arrived' | 'pickedup' | 'delivered';
  order_id: string;
  rider_data: { rider_name: string; rider_phone_number: string };
  external_order_id: '';
}
```

- [ ] **Step 4: Implement the client**

`src/lib/pos/petpoojaClient.ts`:

```ts
import { PosAuthError, PosPermanentError, PosTransientError } from '@/lib/pos/errors';
import type {
  PetpoojaCancelResponse, PetpoojaMenuPayload, PetpoojaRiderStatus,
  PetpoojaSaveOrderRequest, PetpoojaSaveOrderResponse,
} from '@/lib/pos/types';
import type { PosCredentials } from '@/lib/pos/credentials';

const MENU_BASE = 'https://qle1yy2ydc.execute-api.ap-southeast-1.amazonaws.com/V1';
const ORDER_BASE = 'https://47pfzh5sf2.execute-api.ap-southeast-1.amazonaws.com/V1';
const TIMEOUT_MS = 15_000;

export interface PetpoojaClient {
  fetchMenu(): Promise<PetpoojaMenuPayload>;
  saveOrder(order: PetpoojaSaveOrderRequest): Promise<{ externalOrderId: string }>;
  cancelOrder(clientOrderId: string, reason: string): Promise<void>;
  updateRiderStatus(input: PetpoojaRiderStatus): Promise<void>;
  verifyConnection(): Promise<PetpoojaMenuPayload>;
}

async function postJson<T>(url: string, headers: Record<string, string>, body: unknown, fetchImpl: typeof fetch): Promise<T> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new PosTransientError('Could not reach Petpooja');
  }
  if (response.status === 401 || response.status === 403) throw new PosAuthError();
  if (response.status === 429 || response.status >= 500) throw new PosTransientError(`Petpooja returned HTTP ${response.status}`);
  if (!response.ok) throw new PosPermanentError(`Petpooja returned HTTP ${response.status}`);
  try {
    return (await response.json()) as T;
  } catch {
    throw new PosPermanentError('Petpooja returned malformed JSON');
  }
}

export function createPetpoojaClient(credentials: PosCredentials, fetchImpl: typeof fetch = fetch): PetpoojaClient {
  const authHeaders = {
    'app-key': credentials.appKey,
    'app-secret': credentials.appSecret,
    'access-token': credentials.accessToken,
  };
  return {
    async fetchMenu() {
      const payload = await postJson<PetpoojaMenuPayload>(`${MENU_BASE}/mapped_restaurant_menus`, authHeaders, { restID: credentials.restId }, fetchImpl);
      if (payload.success !== '1') throw new PosPermanentError('Petpooja menu fetch failed');
      return payload;
    },
    async verifyConnection() { return this.fetchMenu(); },
    async saveOrder(order) {
      const payload = await postJson<PetpoojaSaveOrderResponse>(`${ORDER_BASE}/save_order`, {}, {
        app_key: credentials.appKey, app_secret: credentials.appSecret, access_token: credentials.accessToken,
        orderinfo: { OrderInfo: order, udid: '', device_type: 'Web' },
      }, fetchImpl);
      if (payload.success !== '1' || !payload.orderID) throw new PosPermanentError(payload.message || 'Petpooja rejected the order');
      return { externalOrderId: payload.orderID };
    },
    async cancelOrder(clientOrderId, reason) {
      const payload = await postJson<PetpoojaCancelResponse>(`${MENU_BASE}/update_order_status`, {}, {
        app_key: credentials.appKey, app_secret: credentials.appSecret, access_token: credentials.accessToken,
        restID: credentials.restId, orderID: '', clientorderID: clientOrderId, cancelReason: reason, status: '-1',
      }, fetchImpl);
      if (payload.success !== '1') throw new PosPermanentError(payload.message || 'Petpooja rejected the cancellation');
    },
    async updateRiderStatus(input) {
      const payload = await postJson<{ success?: string; message?: string }>(`${MENU_BASE}/rider_status_update`, {}, {
        app_key: credentials.appKey, app_secret: credentials.appSecret, access_token: credentials.accessToken, ...input,
      }, fetchImpl);
      if (payload.success && payload.success !== 'success' && payload.success !== '1') {
        throw new PosPermanentError(payload.message || 'Petpooja rejected rider status');
      }
    },
  };
}
```

- [ ] **Step 5: Run tests**

```powershell
npx vitest run src/tests/unit/pos/client.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add src/lib/pos/types.ts src/lib/pos/petpoojaClient.ts src/tests/unit/pos/client.test.ts
git commit -m "feat(pos): add Petpooja V2.1.0 HTTP adapter"
```

---

## Task 4: Normalize Petpooja's menu into sellable units

**Files:**
- Create: `src/lib/pos/normalizeMenu.ts`
- Create: `src/tests/unit/pos/normalizeMenu.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from 'vitest';
import { normalizeMenu } from '@/lib/pos/normalizeMenu';
import { PosRestIdMismatchError } from '@/lib/pos/errors';

const payload = {
  success: '1',
  restaurants: [{ restaurantid: '1001', active: '1' }],
  categories: [{ categoryid: 'c1', categoryname: 'Pizza', categoryrank: '1', active: '1' }],
  items: [
    { itemid: 'i1', itemname: 'Margherita', price: '199', item_categoryid: 'c1', active: '1', in_stock: '2', item_tax: 't1,t2', variation: [], addon: [] },
    {
      itemid: 'i2', itemname: 'Garlic Bread', price: '140', item_categoryid: 'c1',
      active: '1', in_stock: '2', item_tax: 't1,t2',
      variation: [
        { variationid: 'v1', name: '3 Pieces', price: '140', active: '1' },
        { variationid: 'v2', name: '6 Pieces', price: '160', active: '1' },
      ],
      addon: [],
    },
    {
      itemid: 'i3', itemname: 'Combo', price: '300', item_categoryid: 'c1',
      active: '1', in_stock: '2', item_tax: 't1,t2', variation: [],
      addon: [{ addon_group_id: 'g1', addon_item_selection_min: '1', addon_item_selection_max: '1' }],
    },
  ],
  addongroups: [{
    addongroupid: 'g1', addongroup_name: 'Choose a drink', active: '1',
    addongroupitems: [{ addonitemid: 'a1', addonitem_name: 'Coke', addonitem_price: '0', active: '1' }],
  }],
  taxes: [
    { taxid: 't1', taxname: 'CGST', tax: '2.5', taxtype: '1', active: '1' },
    { taxid: 't2', taxname: 'SGST', tax: '2.5', taxtype: '1', active: '1' },
  ],
};

describe('normalizeMenu', () => {
  it('flattens variations into sellable units and keeps external ids', () => {
    const menu = normalizeMenu(payload, '1001');
    expect(menu.items.map((i) => i.externalId)).toEqual(['i1', 'v1', 'v2']);
    expect(menu.items[1].name).toBe('Garlic Bread (3 Pieces)');
    expect(menu.items[1].variationId).toBe('v1');
    expect(menu.items[1].price).toBe(140);
  });

  it('hides items with mandatory add-on groups', () => {
    const menu = normalizeMenu(payload, '1001');
    expect(menu.items.some((i) => i.externalId === 'i3')).toBe(false);
    expect(menu.unavailable.some((u) => u.externalId === 'i3' && u.reason === 'mandatory_addon')).toBe(true);
  });

  it('maps every category, add-on group, add-on item, and tax', () => {
    const menu = normalizeMenu(payload, '1001');
    expect(menu.categories[0]).toMatchObject({ externalId: 'c1', name: 'Pizza' });
    expect(menu.addonGroups[0]).toMatchObject({ externalId: 'g1', name: 'Choose a drink' });
    expect(menu.addonItems[0]).toMatchObject({ externalId: 'a1', groupExternalId: 'g1' });
    expect(menu.taxes.map((t) => t.externalId)).toEqual(['t1', 't2']);
  });

  it('rejects a payload for another outlet', () => {
    expect(() => normalizeMenu(payload, '9999')).toThrow(PosRestIdMismatchError);
  });
});
```

- [ ] **Step 2: Confirm it fails**

```powershell
npx vitest run src/tests/unit/pos/normalizeMenu.test.ts
```

Expected: FAIL, module missing.

- [ ] **Step 3: Implement normalization**

`src/lib/pos/normalizeMenu.ts`:

```ts
import { PosRestIdMismatchError } from '@/lib/pos/errors';
import type {
  PetpoojaAddonGroup, PetpoojaAddonItem, PetpoojaMenuPayload,
  PetpoojaMenuTax, PetpoojaMenuItem,
} from '@/lib/pos/types';

export interface NormalizedCategory { externalId: string; name: string; rank: number; active: boolean; }
export interface NormalizedMenuItem {
  externalId: string; parentExternalId: string; name: string; price: number;
  categoryExternalId: string; variationId: string; variationName: string;
  available: boolean; taxExternalIds: string[]; raw: Record<string, unknown>;
}
export interface NormalizedAddonGroup { externalId: string; name: string; active: boolean; raw: Record<string, unknown>; }
export interface NormalizedAddonItem {
  externalId: string; name: string; price: number; groupExternalId: string;
  active: boolean; raw: Record<string, unknown>;
}
export interface NormalizedTax { externalId: string; name: string; percentage: number; active: boolean; }
export interface NormalizedMenu {
  categories: NormalizedCategory[];
  items: NormalizedMenuItem[];
  addonGroups: NormalizedAddonGroup[];
  addonItems: NormalizedAddonItem[];
  taxes: NormalizedTax[];
  unavailable: Array<{ externalId: string; reason: 'inactive' | 'mandatory_addon' }>;
}

const numberValue = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const booleanValue = (value: unknown, fallback = true): boolean => {
  if (value === undefined || value === null || value === '') return fallback;
  return String(value) !== '0' && String(value).toLowerCase() !== 'false';
};

const taxIds = (item: PetpoojaMenuItem): string[] =>
  String(item.item_tax ?? '').split(',').map((id) => id.trim()).filter(Boolean);

const hasMandatoryAddon = (item: PetpoojaMenuItem): boolean =>
  (item.addon ?? []).some((group) => numberValue(group.addon_item_selection_min) > 0);

function sellableUnits(item: PetpoojaMenuItem): NormalizedMenuItem[] {
  const active = booleanValue(item.active) && booleanValue(item.in_stock, true);
  const base = {
    parentExternalId: item.itemid,
    categoryExternalId: item.item_categoryid ?? '',
    available: active,
    taxExternalIds: taxIds(item),
    raw: item as unknown as Record<string, unknown>,
  };
  if (!active) {
    return [{ ...base, externalId: item.itemid, name: item.itemname, price: numberValue(item.price), variationId: '', variationName: '' }];
  }
  const variations = (item.variation ?? []).filter((v) => booleanValue(v.active));
  if (variations.length === 0) {
    return [{ ...base, externalId: item.itemid, name: item.itemname, price: numberValue(item.price), variationId: '', variationName: '' }];
  }
  return variations.map((variation) => ({
    ...base,
    externalId: variation.variationid,
    name: `${item.itemname} (${variation.name})`,
    price: numberValue(variation.price),
    variationId: variation.variationid,
    variationName: variation.name,
  }));
}

export function normalizeMenu(payload: PetpoojaMenuPayload, expectedRestId: string): NormalizedMenu {
  if (payload.success !== '1') throw new Error('Petpooja menu payload is not successful');
  const restaurant = (payload.restaurants ?? []).find((r) => String(r.restaurantid) === expectedRestId);
  if (!restaurant) throw new PosRestIdMismatchError();

  const categories = (payload.categories ?? []).map((category) => ({
    externalId: category.categoryid,
    name: category.categoryname,
    rank: numberValue(category.categoryrank),
    active: booleanValue(category.active),
  }));

  const items: NormalizedMenuItem[] = [];
  const unavailable: NormalizedMenu['unavailable'] = [];
  for (const item of payload.items ?? []) {
    if (hasMandatoryAddon(item)) {
      unavailable.push({ externalId: item.itemid, reason: 'mandatory_addon' });
      continue;
    }
    for (const unit of sellableUnits(item)) {
      if (!unit.available) {
        unavailable.push({ externalId: unit.externalId, reason: 'inactive' });
        continue;
      }
      items.push(unit);
    }
  }

  const addonGroups = (payload.addongroups ?? []).map((group: PetpoojaAddonGroup) => ({
    externalId: group.addongroupid,
    name: group.addongroup_name,
    active: booleanValue(group.active),
    raw: group as unknown as Record<string, unknown>,
  }));

  const addonItems: NormalizedAddonItem[] = [];
  for (const group of payload.addongroups ?? []) {
    for (const item of group.addongroupitems ?? []) {
      addonItems.push({
        externalId: item.addonitemid,
        name: item.addonitem_name,
        price: numberValue(item.addonitem_price),
        groupExternalId: group.addongroupid,
        active: booleanValue(item.active),
        raw: item as unknown as Record<string, unknown>,
      });
    }
  }

  const taxes = (payload.taxes ?? []).map((tax: PetpoojaMenuTax) => ({
    externalId: tax.taxid,
    name: tax.taxname,
    percentage: numberValue(tax.tax),
    active: booleanValue(tax.active),
  }));

  return { categories, items, addonGroups, addonItems, taxes, unavailable };
}
```

- [ ] **Step 4: Run the tests**

```powershell
npx vitest run src/tests/unit/pos/normalizeMenu.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/lib/pos/normalizeMenu.ts src/tests/unit/pos/normalizeMenu.test.ts
git commit -m "feat(pos): normalize Petpooja menu into sellable units"
```

---

## Task 5: Tenant-pinned repository and menu mirror

**Files:**
- Create: `src/lib/pos/repository.ts`
- Create: `src/lib/pos/menuSync.ts`
- Create: `src/tests/pos/fixtures.ts`
- Create: `src/tests/pos/fakePetpooja.ts`
- Create: `src/tests/integration/pos/menuSync.test.ts`

- [ ] **Step 1: Write fixtures**

`src/tests/pos/fixtures.ts`:

```ts
import type { PetpoojaMenuPayload } from '@/lib/pos/types';

export function posMenuFixture(restId: string, price = 199): PetpoojaMenuPayload {
  return {
    success: '1',
    restaurants: [{ restaurantid: restId, active: '1' }],
    categories: [{ categoryid: 'c1', categoryname: 'Pizza', categoryrank: '1', active: '1' }],
    items: [
      { itemid: 'i1', itemname: 'Margherita', price: String(price), item_categoryid: 'c1', active: '1', in_stock: '2', item_tax: 't1,t2', variation: [], addon: [] },
      {
        itemid: 'i2', itemname: 'Garlic Bread', price: '140', item_categoryid: 'c1',
        active: '1', in_stock: '2', item_tax: 't1,t2',
        variation: [
          { variationid: 'v1', name: '3 Pieces', price: '140', active: '1' },
          { variationid: 'v2', name: '6 Pieces', price: '160', active: '1' },
        ],
        addon: [],
      },
      {
        itemid: 'i3', itemname: 'Combo', price: '300', item_categoryid: 'c1',
        active: '1', in_stock: '2', item_tax: 't1,t2', variation: [],
        addon: [{ addon_group_id: 'g1', addon_item_selection_min: '1', addon_item_selection_max: '1' }],
      },
    ],
    addongroups: [{
      addongroupid: 'g1', addongroup_name: 'Choose a drink', active: '1',
      addongroupitems: [{ addonitemid: 'a1', addonitem_name: 'Coke', addonitem_price: '0', active: '1' }],
    }],
    taxes: [
      { taxid: 't1', taxname: 'CGST', tax: '2.5', taxtype: '1', active: '1' },
      { taxid: 't2', taxname: 'SGST', tax: '2.5', taxtype: '1', active: '1' },
    ],
  };
}

export function fakeClient(menu: PetpoojaMenuPayload) {
  return {
    fetchMenu: async () => menu,
    verifyConnection: async () => menu,
    saveOrder: async () => ({ externalOrderId: 'POS-1' }),
    cancelOrder: async () => undefined,
    updateRiderStatus: async () => undefined,
  };
}
```

`src/tests/pos/fakePetpooja.ts`:

```ts
import type { PetpoojaMenuPayload, PetpoojaSaveOrderRequest } from '@/lib/pos/types';

export interface FakePetpooja {
  fetch: typeof fetch;
  saveOrderCalls: Array<{ url: string; body: Record<string, unknown> }>;
  cancelCalls: Array<{ url: string; body: Record<string, unknown> }>;
  menu: PetpoojaMenuPayload;
}

export function createFakePetpooja(menu: PetpoojaMenuPayload): FakePetpooja {
  const saveOrderCalls: FakePetpooja['saveOrderCalls'] = [];
  const cancelCalls: FakePetpooja['cancelCalls'] = [];
  const orders = new Map<string, string>();
  let nextOrder = 1;

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (url.endsWith('/mapped_restaurant_menus')) return Response.json(menu);
    if (url.endsWith('/save_order')) {
      saveOrderCalls.push({ url, body });
      const orderInfo = body.orderinfo as { OrderInfo?: PetpoojaSaveOrderRequest } | undefined;
      const clientOrderId = orderInfo?.OrderInfo?.Order.details.orderID ?? '';
      if (!orders.has(clientOrderId)) orders.set(clientOrderId, `POS-${nextOrder++}`);
      return Response.json({
        success: '1', restID: menu.restaurants?.[0]?.restaurantid,
        clientOrderID: clientOrderId, orderID: orders.get(clientOrderId),
      });
    }
    if (url.endsWith('/update_order_status')) {
      cancelCalls.push({ url, body });
      return Response.json({ success: '1', status: '-1' });
    }
    if (url.endsWith('/rider_status_update')) return Response.json({ code: '200', success: 'success' });
    return new Response('not found', { status: 404 });
  };

  return { fetch: fetchImpl, saveOrderCalls, cancelCalls, menu };
}
```

- [ ] **Step 2: Write the failing integration test**

`src/tests/integration/pos/menuSync.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { syncMenuForTenant } from '@/lib/pos/menuSync';
import { fakeClient, posMenuFixture } from '@/tests/pos/fixtures';

const configured = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_DB_URL);
const tenantId = 'pos-menu-a';
const otherTenantId = 'pos-menu-b';

describe.skipIf(!configured)('POS menu sync', () => {
  beforeAll(async () => {
    await supabaseAdmin.from('restaurants').upsert([
      { id: tenantId, name: 'POS A', slug: 'pos-menu-a', status: 'active' },
      { id: otherTenantId, name: 'POS B', slug: 'pos-menu-b', status: 'active' },
    ]);
    await supabaseAdmin.from('pos_integrations').upsert({
      restaurant_id: tenantId, provider: 'petpooja', external_restaurant_id: '1001',
      app_key_enc: 'x', app_secret_enc: 'y', access_token_enc: 'z', status: 'connected',
    });
  });

  afterAll(async () => {
    await supabaseAdmin.from('pos_menu_map').delete().in('restaurant_id', [tenantId, otherTenantId]);
    await supabaseAdmin.from('pos_integrations').delete().in('restaurant_id', [tenantId, otherTenantId]);
    await supabaseAdmin.from('menu_items').delete().in('restaurant_id', [tenantId, otherTenantId]);
    await supabaseAdmin.from('categories').delete().in('restaurant_id', [tenantId, otherTenantId]);
    await supabaseAdmin.from('restaurants').delete().in('id', [tenantId, otherTenantId]);
  });

  it('mirrors the menu and maps every external id only for the target tenant', async () => {
    const result = await syncMenuForTenant(tenantId, fakeClient(posMenuFixture('1001')), '1001');
    expect(result.items).toBeGreaterThan(0);
    expect(result.unavailable).toContain('i3');

    const { data: maps } = await supabaseAdmin
      .from('pos_menu_map').select('entity_type, external_id, local_id').eq('restaurant_id', tenantId);
    expect(maps?.some((m) => m.entity_type === 'item' && m.external_id === 'i1' && m.local_id)).toBe(true);
    expect(maps?.some((m) => m.entity_type === 'variation' && m.external_id === 'v1' && m.local_id)).toBe(true);
    expect(maps?.some((m) => m.entity_type === 'addon_group' && m.external_id === 'g1')).toBe(true);

    const { data: otherMaps } = await supabaseAdmin
      .from('pos_menu_map').select('id').eq('restaurant_id', otherTenantId);
    expect(otherMaps).toEqual([]);

    const { data: items } = await supabaseAdmin
      .from('menu_items').select('id, name, price, is_available').eq('restaurant_id', tenantId);
    expect(items?.find((i) => i.name.includes('Garlic Bread'))?.price).toBe(140);
  });
});
```

- [ ] **Step 3: Confirm it fails**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/menuSync.test.ts
```

Expected: FAIL, modules missing.

- [ ] **Step 4: Implement the repository**

`src/lib/pos/repository.ts`:

```ts
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import type {
  PosDatabase, PosEntityType, PosEventRow, PosEventType,
  PosIntegrationRow, PosMenuMapRow, PosOrderMapRow, PosProvider,
} from '@/types/pos';

const posDb = supabaseAdmin as unknown as SupabaseClient<PosDatabase>;

export async function getPosIntegration(tenantId: string, provider: PosProvider = 'petpooja'): Promise<PosIntegrationRow | null> {
  const { data, error } = await posDb.from('pos_integrations').select('*')
    .eq('restaurant_id', tenantId).eq('provider', provider).maybeSingle();
  if (error) throw new Error(`POS integration read failed: ${error.message}`);
  return (data as PosIntegrationRow | null) ?? null;
}

export async function upsertPosIntegration(row: PosIntegrationRow): Promise<void> {
  const { error } = await posDb.from('pos_integrations').upsert(row, { onConflict: 'restaurant_id,provider' });
  if (error) throw new Error(`POS integration write failed: ${error.message}`);
}

export async function setPosIntegrationStatus(tenantId: string, status: PosIntegrationRow['status'], lastError: string | null): Promise<void> {
  const { error } = await posDb.from('pos_integrations')
    .update({ status, last_error: lastError, updated_at: new Date().toISOString() })
    .eq('restaurant_id', tenantId).eq('provider', 'petpooja');
  if (error) throw new Error(`POS integration status write failed: ${error.message}`);
}

export async function listPosMappings(tenantId: string, entityType?: PosEntityType): Promise<PosMenuMapRow[]> {
  let query = posDb.from('pos_menu_map').select('*')
    .eq('restaurant_id', tenantId).eq('provider', 'petpooja');
  if (entityType) query = query.eq('entity_type', entityType);
  const { data, error } = await query;
  if (error) throw new Error(`POS mapping read failed: ${error.message}`);
  return (data ?? []) as PosMenuMapRow[];
}

export async function upsertPosMapping(
  tenantId: string,
  input: { entityType: PosEntityType; externalId: string; localId: string | null; raw: Record<string, unknown> }
): Promise<void> {
  const { error } = await posDb.from('pos_menu_map').upsert({
    restaurant_id: tenantId,
    provider: 'petpooja',
    entity_type: input.entityType,
    external_id: input.externalId,
    local_id: input.localId,
    raw: input.raw,
    synced_at: new Date().toISOString(),
  }, { onConflict: 'restaurant_id,provider,entity_type,external_id' });
  if (error) throw new Error(`POS mapping write failed: ${error.message}`);
}

export async function insertPosEvent(
  tenantId: string, eventType: PosEventType, externalEventId: string, payload: Record<string, unknown>
): Promise<'inserted' | 'duplicate'> {
  const { error } = await posDb.from('pos_events').insert({
    restaurant_id: tenantId, provider: 'petpooja', event_type: eventType,
    external_event_id: externalEventId, payload,
  });
  if (!error) return 'inserted';
  if (error.code === '23505') return 'duplicate';
  throw new Error(`POS event ledger write failed: ${error.message}`);
}

export async function markPosEvent(tenantId: string, eventId: string, status: PosEventRow['status']): Promise<void> {
  const { error } = await posDb.from('pos_events')
    .update({ status, processed_at: new Date().toISOString() })
    .eq('external_event_id', eventId).eq('restaurant_id', tenantId);
  if (error) throw new Error(`POS event update failed: ${error.message}`);
}

export async function getPosOrderMap(tenantId: string, orderId: string): Promise<PosOrderMapRow | null> {
  const { data, error } = await posDb.from('pos_order_map').select('*')
    .eq('restaurant_id', tenantId).eq('order_id', orderId).eq('provider', 'petpooja').maybeSingle();
  if (error) throw new Error(`POS order map read failed: ${error.message}`);
  return (data as PosOrderMapRow | null) ?? null;
}

export async function getPosOrderMapByClientId(tenantId: string, clientOrderId: string): Promise<PosOrderMapRow | null> {
  const { data, error } = await posDb.from('pos_order_map').select('*')
    .eq('restaurant_id', tenantId).eq('client_order_id', clientOrderId).eq('provider', 'petpooja').maybeSingle();
  if (error) throw new Error(`POS order map read failed: ${error.message}`);
  return (data as PosOrderMapRow | null) ?? null;
}

export async function upsertPosOrderMap(
  tenantId: string,
  row: Partial<PosOrderMapRow> & { order_id: string; client_order_id: string }
): Promise<void> {
  const { error } = await posDb.from('pos_order_map').upsert({
    restaurant_id: tenantId, provider: 'petpooja',
    order_id: row.order_id, client_order_id: row.client_order_id,
    external_order_id: row.external_order_id ?? null,
    push_status: row.push_status ?? 'pending', attempts: row.attempts ?? 0,
    next_attempt_at: row.next_attempt_at ?? new Date().toISOString(),
    last_error: row.last_error ?? null, last_attempt_at: row.last_attempt_at ?? null,
    pushed_at: row.pushed_at ?? null, updated_at: new Date().toISOString(),
  }, { onConflict: 'restaurant_id,order_id' });
  if (error) throw new Error(`POS order map write failed: ${error.message}`);
}
```

- [ ] **Step 5: Implement menu sync**

`src/lib/pos/menuSync.ts`:

```ts
import { tenantDb } from '@/lib/tenantDb';
import { normalizeMenu, type NormalizedMenu, type NormalizedMenuItem } from '@/lib/pos/normalizeMenu';
import type { PetpoojaClient } from '@/lib/pos/petpoojaClient';
import { getPosIntegration, listPosMappings, upsertPosIntegration, upsertPosMapping } from '@/lib/pos/repository';

export interface MenuSyncResult { categories: number; items: number; unavailable: string[]; }

async function findOrCreateCategory(
  tenantId: string,
  category: NormalizedMenu['categories'][number],
  mappings: Awaited<ReturnType<typeof listPosMappings>>
): Promise<string> {
  const mapped = mappings.find((m) => m.entity_type === 'category' && m.external_id === category.externalId && m.local_id);
  if (mapped?.local_id) return mapped.local_id;
  const { data, error } = await tenantDb(tenantId).insert('categories', {
    name: category.name, display_order: category.rank, is_active: category.active,
  });
  if (error || !data?.[0]?.id) throw new Error(`Category mirror insert failed: ${error?.message ?? 'no row'}`);
  const localId = String(data[0].id);
  await upsertPosMapping(tenantId, { entityType: 'category', externalId: category.externalId, localId, raw: category as unknown as Record<string, unknown> });
  return localId;
}

async function upsertItem(
  tenantId: string,
  item: NormalizedMenuItem,
  categoryId: string,
  categoryName: string,
  mappings: Awaited<ReturnType<typeof listPosMappings>>
): Promise<string> {
  const entityType = item.variationId ? 'variation' : 'item';
  const mapped = mappings.find((m) => m.entity_type === entityType && m.external_id === item.externalId && m.local_id);
  const db = tenantDb(tenantId);
  if (mapped?.local_id) {
    const { error } = await db.update('menu_items', {
      name: item.name, price: item.price, category_id: categoryId, category: categoryName,
      is_available: true, description: String(item.raw.itemdescription ?? ''),
    }).eq('id', mapped.local_id);
    if (error) throw new Error(`Menu item mirror update failed: ${error.message}`);
    return mapped.local_id;
  }
  const { data, error } = await db.insert('menu_items', {
    name: item.name, price: item.price, category_id: categoryId, category: categoryName,
    is_available: true, description: String(item.raw.itemdescription ?? ''),
    tags: item.raw.item_tags ?? [],
  });
  if (error || !data?.[0]?.id) throw new Error(`Menu item mirror insert failed: ${error?.message ?? 'no row'}`);
  const localId = String(data[0].id);
  await upsertPosMapping(tenantId, { entityType, externalId: item.externalId, localId, raw: item.raw });
  return localId;
}

export async function syncMenuForTenant(
  tenantId: string,
  client: PetpoojaClient,
  expectedRestId: string,
  payload?: unknown
): Promise<MenuSyncResult> {
  const integration = await getPosIntegration(tenantId);
  if (!integration) throw new Error('POS integration is not connected');

  const menu = normalizeMenu((payload ?? (await client.fetchMenu())) as Parameters<typeof normalizeMenu>[0], expectedRestId);
  const mappings = await listPosMappings(tenantId);
  const categoryIds = new Map<string, string>();
  const categoryNames = new Map<string, string>();
  for (const category of menu.categories) {
    categoryIds.set(category.externalId, await findOrCreateCategory(tenantId, category, mappings));
    categoryNames.set(category.externalId, category.name);
  }

  const seen = new Set<string>();
  for (const item of menu.items) {
    const categoryId = categoryIds.get(item.categoryExternalId);
    if (!categoryId) continue;
    const categoryName = categoryNames.get(item.categoryExternalId) ?? 'Other';
    seen.add(await upsertItem(tenantId, item, categoryId, categoryName, mappings));
  }

  for (const group of menu.addonGroups) {
    await upsertPosMapping(tenantId, { entityType: 'addon_group', externalId: group.externalId, localId: null, raw: group.raw });
  }
  for (const addon of menu.addonItems) {
    await upsertPosMapping(tenantId, {
      entityType: 'addon_item', externalId: addon.externalId, localId: null,
      raw: { ...addon.raw, addon_group_external_id: addon.groupExternalId },
    });
  }
  for (const tax of menu.taxes) {
    await upsertPosMapping(tenantId, { entityType: 'tax', externalId: tax.externalId, localId: null, raw: tax as unknown as Record<string, unknown> });
  }

  const allMapped = await listPosMappings(tenantId);
  for (const mapping of allMapped) {
    if (!mapping.local_id || (mapping.entity_type !== 'item' && mapping.entity_type !== 'variation')) continue;
    if (seen.has(mapping.local_id)) continue;
    const { error } = await tenantDb(tenantId).update('menu_items', { is_available: false }).eq('id', mapping.local_id);
    if (error) throw new Error(`Menu item deactivation failed: ${error.message}`);
  }

  await upsertPosIntegration({
    ...integration,
    last_menu_sync_at: new Date().toISOString(),
    last_error: null,
    updated_at: new Date().toISOString(),
  });
  return {
    categories: menu.categories.length,
    items: menu.items.length,
    unavailable: menu.unavailable.map((u) => u.externalId),
  };
}
```

- [ ] **Step 6: Run the test**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/menuSync.test.ts
```

Expected: PASS; tenant B has zero mappings.

- [ ] **Step 7: Commit**

```powershell
git add src/lib/pos/repository.ts src/lib/pos/menuSync.ts src/tests/pos/fixtures.ts src/tests/pos/fakePetpooja.ts src/tests/integration/pos/menuSync.test.ts
git commit -m "feat(pos): tenant-pinned repository and menu mirror"
```

---

## Task 6: Connect, disconnect, and sync

**Files:**
- Create: `src/lib/pos/connect.ts`
- Create: `src/app/actions/posActions.ts`
- Create: `src/tests/integration/pos/connect.test.ts`

Keep the testable core in `connect.ts`. A `'use server'` action must not accept a `fetch` function argument; only the core does.

- [ ] **Step 1: Write the failing integration test**

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { connectTenantPos } from '@/lib/pos/connect';
import { createFakePetpooja } from '@/tests/pos/fakePetpooja';
import { posMenuFixture } from '@/tests/pos/fixtures';
import type { Tenant } from '@/lib/tenant';

const configured = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_DB_URL);
const tenant: Tenant = {
  id: 'pos-connect-a', slug: 'pos-connect-a', name: 'POS A',
  status: 'active', timezone: 'Asia/Kolkata', currency: 'INR',
};

describe.skipIf(!configured)('POS connect', () => {
  const otherId = 'pos-connect-b';
  const fake = createFakePetpooja(posMenuFixture('1001'));

  beforeAll(async () => {
    await supabaseAdmin.from('restaurants').upsert([
      { id: tenant.id, name: tenant.name, slug: tenant.slug, status: 'active' },
      { id: otherId, name: 'POS B', slug: 'pos-connect-b', status: 'active' },
    ]);
    await supabaseAdmin.from('pos_integrations').upsert({
      restaurant_id: otherId, provider: 'petpooja', external_restaurant_id: '2002',
      app_key_enc: 'x', app_secret_enc: 'y', access_token_enc: 'z', status: 'connected',
    });
  });

  afterAll(async () => {
    await supabaseAdmin.from('pos_menu_map').delete().in('restaurant_id', [tenant.id, otherId]);
    await supabaseAdmin.from('pos_integrations').delete().in('restaurant_id', [tenant.id, otherId]);
    await supabaseAdmin.from('menu_items').delete().in('restaurant_id', [tenant.id, otherId]);
    await supabaseAdmin.from('categories').delete().in('restaurant_id', [tenant.id, otherId]);
    await supabaseAdmin.from('restaurants').delete().in('id', [tenant.id, otherId]);
  });

  it('refuses a restID owned by another tenant', async () => {
    const result = await connectTenantPos(tenant, {
      appKey: 'k', appSecret: 's', accessToken: 't', restId: '2002',
    }, fake.fetch);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/already connected/i);
  });

  it('stores encrypted credentials only after the menu test succeeds', async () => {
    const result = await connectTenantPos(tenant, {
      appKey: 'k', appSecret: 's', accessToken: 't', restId: '1001',
    }, fake.fetch);
    expect(result.success).toBe(true);

    const { data } = await supabaseAdmin.from('pos_integrations')
      .select('*').eq('restaurant_id', tenant.id).single();
    expect(data.status).toBe('connected');
    expect(data.external_restaurant_id).toBe('1001');
    expect(data.app_secret_enc).not.toBe('s');
    expect(JSON.stringify(result)).not.toContain('"s"');
  });
});
```

- [ ] **Step 2: Confirm it fails**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/connect.test.ts
```

Expected: FAIL, module missing.

- [ ] **Step 3: Implement the core**

`src/lib/pos/connect.ts`:

```ts
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import type { Tenant } from '@/lib/tenant';
import { tenantDb } from '@/lib/tenantDb';
import { decryptCredentials, encryptCredentials, type PosCredentials } from '@/lib/pos/credentials';
import { createPetpoojaClient } from '@/lib/pos/petpoojaClient';
import { getPosIntegration, upsertPosIntegration, setPosIntegrationStatus, listPosMappings } from '@/lib/pos/repository';
import { syncMenuForTenant } from '@/lib/pos/menuSync';
import { PosError } from '@/lib/pos/errors';
import type { PosIntegrationRow } from '@/types/pos';

export type ConnectResult =
  | { success: true; data: { restId: string; status: 'connected' } }
  | { success: false; error: string };

export async function connectTenantPos(
  tenant: Tenant,
  input: PosCredentials,
  fetchImpl: typeof fetch = fetch
): Promise<ConnectResult> {
  try {
    const values = [input.appKey, input.appSecret, input.accessToken, input.restId];
    if (values.some((v) => typeof v !== 'string' || v.trim() === '')) {
      return { success: false, error: 'All four Petpooja values are required' };
    }
    const normalized: PosCredentials = {
      appKey: input.appKey.trim(),
      appSecret: input.appSecret.trim(),
      accessToken: input.accessToken.trim(),
      restId: input.restId.trim(),
    };

    const { data: conflict } = await supabaseAdmin.from('pos_integrations')
      .select('restaurant_id')
      .eq('provider', 'petpooja')
      .eq('external_restaurant_id', normalized.restId)
      .neq('restaurant_id', tenant.id)
      .maybeSingle();
    if (conflict) {
      return { success: false, error: 'This Petpooja restID is already connected to another restaurant' };
    }

    const client = createPetpoojaClient(normalized, fetchImpl);
    const menu = await client.verifyConnection();
    if (!menu.restaurants?.some((r) => String(r.restaurantid) === normalized.restId)) {
      return { success: false, error: 'Petpooja returned a different outlet for this restID' };
    }

    const now = new Date().toISOString();
    const encrypted = encryptCredentials(normalized);
    const row: PosIntegrationRow = {
      restaurant_id: tenant.id,
      provider: 'petpooja',
      external_restaurant_id: normalized.restId,
      app_key_enc: encrypted.app_key_enc,
      app_secret_enc: encrypted.app_secret_enc,
      access_token_enc: encrypted.access_token_enc,
      status: 'connected',
      store_status: '1',
      store_turn_on_time: null,
      store_reason: null,
      last_menu_sync_at: null,
      last_error: null,
      created_at: now,
      updated_at: now,
    };
    await upsertPosIntegration(row);
    await syncMenuForTenant(tenant.id, client, normalized.restId, menu);
    return { success: true, data: { restId: normalized.restId, status: 'connected' } };
  } catch (err) {
    if (err instanceof PosError) return { success: false, error: err.message };
    return { success: false, error: 'Could not connect to Petpooja' };
  }
}

export async function syncTenantPosMenu(tenant: Tenant): Promise<{ success: boolean; error?: string; items?: number }> {
  try {
    const integration = await getPosIntegration(tenant.id);
    if (!integration || integration.status === 'disabled') {
      return { success: false, error: 'Petpooja is not connected' };
    }
    const client = createPetpoojaClient(decryptCredentials(integration));
    const result = await syncMenuForTenant(tenant.id, client, integration.external_restaurant_id);
    return { success: true, items: result.items };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Menu sync failed' };
  }
}

export async function disconnectTenantPos(tenant: Tenant): Promise<{ success: boolean; error?: string }> {
  try {
    const integration = await getPosIntegration(tenant.id);
    if (!integration) return { success: true };
    await setPosIntegrationStatus(tenant.id, 'disabled', 'Disconnected by admin');
    const mappings = await listPosMappings(tenant.id);
    for (const mapping of mappings) {
      if (!mapping.local_id) continue;
      if (mapping.entity_type !== 'item' && mapping.entity_type !== 'variation') continue;
      const { error } = await tenantDb(tenant.id)
        .update('menu_items', { is_available: false })
        .eq('id', mapping.local_id);
      if (error) throw new Error(error.message);
    }
    return { success: true };
  } catch {
    return { success: false, error: 'Could not disconnect Petpooja' };
  }
}
```

- [ ] **Step 4: Add thin server actions**

`src/app/actions/posActions.ts`:

```ts
'use server';

import { verifyAdminSession } from '@/lib/auth';
import { requireTenant, assertTenantMatchesSession } from '@/lib/tenant';
import { getPosIntegration, listPosMappings } from '@/lib/pos/repository';
import { connectTenantPos, syncTenantPosMenu, disconnectTenantPos } from '@/lib/pos/connect';
import type { PosCredentials } from '@/lib/pos/credentials';

async function requireTenantAdmin() {
  const auth = await verifyAdminSession();
  if (!auth.success || !auth.session) throw new Error('Unauthorized');
  const tenant = await requireTenant();
  await assertTenantMatchesSession(tenant.id, auth.session.restaurantId);
  return tenant;
}

export async function getPosSettings() {
  const tenant = await requireTenantAdmin();
  const integration = await getPosIntegration(tenant.id);
  const mappings = await listPosMappings(tenant.id);
  return {
    success: true as const,
    data: {
      connected: Boolean(integration && integration.status !== 'disabled'),
      status: integration?.status ?? 'disconnected',
      restId: integration?.external_restaurant_id ?? null,
      lastSyncAt: integration?.last_menu_sync_at ?? null,
      lastError: integration?.last_error ?? null,
      mappingCounts: mappings.reduce<Record<string, number>>((acc, row) => {
        acc[row.entity_type] = (acc[row.entity_type] ?? 0) + 1;
        return acc;
      }, {}),
    },
  };
}

export async function connectPos(input: PosCredentials) {
  const tenant = await requireTenantAdmin();
  return connectTenantPos(tenant, input);
}

export async function syncPosMenu() {
  const tenant = await requireTenantAdmin();
  return syncTenantPosMenu(tenant);
}

export async function disconnectPos() {
  const tenant = await requireTenantAdmin();
  return disconnectTenantPos(tenant);
}
```

- [ ] **Step 5: Run the test and lint**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/connect.test.ts
npm run lint
```

Expected: PASS; conflict rejected before any write; A's secret encrypted.

- [ ] **Step 6: Commit**

```powershell
git add src/lib/pos/connect.ts src/app/actions/posActions.ts src/tests/integration/pos/connect.test.ts
git commit -m "feat(pos): connect, sync, and disconnect tenant outlets"
```

---

## Task 7: Filter the storefront for POS-backed tenants

**Files:**
- Create: `src/lib/pos/storefront.ts`
- Modify: `src/lib/homeMenu.ts`
- Create: `src/tests/integration/pos/storefront.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { getStorefrontMenu } from '@/lib/pos/storefront';
import { syncMenuForTenant } from '@/lib/pos/menuSync';
import { fakeClient, posMenuFixture } from '@/tests/pos/fixtures';

const configured = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_DB_URL);
const tenant = 'pos-storefront';

describe.skipIf(!configured)('POS storefront', () => {
  beforeAll(async () => {
    await supabaseAdmin.from('restaurants').upsert({ id: tenant, name: 'POS Store', slug: 'pos-storefront', status: 'active' });
    await supabaseAdmin.from('pos_integrations').upsert({
      restaurant_id: tenant, provider: 'petpooja', external_restaurant_id: '1001',
      app_key_enc: 'x', app_secret_enc: 'y', access_token_enc: 'z', status: 'connected',
    });
    await syncMenuForTenant(tenant, fakeClient(posMenuFixture('1001')), '1001');
  });

  afterAll(async () => {
    await supabaseAdmin.from('pos_menu_map').delete().eq('restaurant_id', tenant);
    await supabaseAdmin.from('pos_integrations').delete().eq('restaurant_id', tenant);
    await supabaseAdmin.from('menu_items').delete().eq('restaurant_id', tenant);
    await supabaseAdmin.from('categories').delete().eq('restaurant_id', tenant);
    await supabaseAdmin.from('restaurants').delete().eq('id', tenant);
  });

  it('returns only mapped, available items at POS prices', async () => {
    const menu = await getStorefrontMenu(tenant);
    expect(menu).not.toBeNull();
    expect(menu!.items.map((i) => i.name)).toContain('Margherita');
    expect(menu!.items.map((i) => i.name)).toContain('Garlic Bread (3 Pieces)');
    expect(menu!.items.map((i) => i.name)).not.toContain('Combo');
    expect(menu!.items.find((i) => i.name === 'Margherita')?.price).toBe(199);
  });
});
```

- [ ] **Step 2: Confirm it fails**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/storefront.test.ts
```

Expected: FAIL, module missing.

- [ ] **Step 3: Implement the filter**

`src/lib/pos/storefront.ts`:

```ts
import { tenantDb } from '@/lib/tenantDb';
import { validateCategories, validateMenuItems } from '@/lib/menuValidation';
import { getPosIntegration, listPosMappings } from '@/lib/pos/repository';
import type { HomeMenuData } from '@/types/menu';

interface MenuItemRow {
  id: string;
  name: string;
  price: number;
  category_id?: string | null;
  category?: string | null;
  is_available?: boolean | null;
  [key: string]: unknown;
}

export async function getStorefrontMenu(tenantId: string): Promise<HomeMenuData | null> {
  const integration = await getPosIntegration(tenantId);
  if (!integration || integration.status !== 'connected') return null;

  const mappings = await listPosMappings(tenantId);
  const mappedIds = new Set(
    mappings
      .filter((m) => (m.entity_type === 'item' || m.entity_type === 'variation') && m.local_id)
      .map((m) => m.local_id as string)
  );
  if (mappedIds.size === 0) return { categories: [], items: [], allItemIds: [] };

  const db = tenantDb(tenantId);
  const [categoryResult, itemResult] = await Promise.all([
    db.select('categories', 'id, name, display_order, is_active'),
    db.select('menu_items', '*'),
  ]);
  if (itemResult.error) throw new Error(itemResult.error.message);

  const categoryMap = new Map<string, string>();
  const categories: string[] = [];
  if (!categoryResult.error && categoryResult.data) {
    const validated = validateCategories(categoryResult.data);
    if (validated.success) {
      for (const category of validated.data) {
        if (!category.is_active) continue;
        categoryMap.set(category.id, category.name);
        categories.push(category.name);
      }
    }
  }

  const visible = ((itemResult.data ?? []) as MenuItemRow[])
    .filter((row) => mappedIds.has(row.id) && row.is_available === true)
    .map((row) => ({
      ...row,
      category: row.category_id ? (categoryMap.get(row.category_id) ?? row.category ?? 'Other') : (row.category ?? 'Other'),
    }));
  const validated = validateMenuItems(visible);
  if (!validated.success) throw new Error(validated.error);

  return { categories, items: validated.data, allItemIds: visible.map((item) => String(item.id)) };
}
```

- [ ] **Step 4: Route the home menu through the POS filter**

In `src/lib/homeMenu.ts`, after P1 makes it tenant-aware, add at the start of the cached loader:

```ts
const tenant = await requireTenant();
const posMenu = await getStorefrontMenu(tenant.id);
if (posMenu) return posMenu;
```

If P1 passes a `Tenant` argument, use that tenant instead of calling `requireTenant`. Do not read `NEXT_PUBLIC_RESTO_*` here.

- [ ] **Step 5: Run the test**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/storefront.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add src/lib/pos/storefront.ts src/lib/homeMenu.ts src/tests/integration/pos/storefront.test.ts
git commit -m "feat(pos): filter storefront to mapped POS items"
```

---

## Task 8: Block checkout before order creation

**Files:**
- Create: `src/lib/pos/checkout.ts`
- Create: `src/tests/unit/pos/checkout.test.ts`
- Modify: `src/app/actions/orderActions.ts`

- [ ] **Step 1: Write the failing unit test**

```ts
import { describe, it, expect } from 'vitest';
import { resolvePosCheckout } from '@/lib/pos/checkout';
import type { PosIntegrationRow, PosMenuMapRow } from '@/types/pos';

const integration = {
  restaurant_id: 't1', provider: 'petpooja', external_restaurant_id: '1001',
  app_key_enc: 'x', app_secret_enc: 'y', access_token_enc: 'z',
  status: 'connected', store_status: '1', store_turn_on_time: null,
  store_reason: null, last_menu_sync_at: null, last_error: null,
  created_at: '', updated_at: '',
} satisfies PosIntegrationRow;

const mappings = [
  { entity_type: 'item', external_id: 'i1', local_id: 'local-1', raw: {}, id: 'm1', restaurant_id: 't1', provider: 'petpooja', synced_at: '' },
  { entity_type: 'variation', external_id: 'v1', local_id: 'local-2', raw: {}, id: 'm2', restaurant_id: 't1', provider: 'petpooja', synced_at: '' },
] as PosMenuMapRow[];

describe('resolvePosCheckout', () => {
  it('blocks an unmapped line without creating a context', () => {
    const result = resolvePosCheckout(
      { integration, mappings, storeOpen: true },
      [{ id: 'local-1', name: 'A', price: 100, quantity: 1 }, { id: 'missing', name: 'B', price: 50, quantity: 1 }]
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/B/);
  });

  it('returns external ids for mapped item and variation lines', () => {
    const result = resolvePosCheckout(
      { integration, mappings, storeOpen: true },
      [{ id: 'local-1', name: 'A', price: 100, quantity: 2 }, { id: 'local-2', name: 'B', price: 140, quantity: 1 }]
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.lines).toEqual([
        { localId: 'local-1', externalId: 'i1', variationId: '', name: 'A', price: 100, quantity: 2, taxExternalIds: [] },
        { localId: 'local-2', externalId: 'v1', variationId: 'v1', name: 'B', price: 140, quantity: 1, taxExternalIds: [] },
      ]);
    }
  });

  it('blocks when the store is offline', () => {
    const result = resolvePosCheckout(
      { integration: { ...integration, store_status: '0' }, mappings, storeOpen: false },
      [{ id: 'local-1', name: 'A', price: 100, quantity: 1 }]
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/closed/i);
  });
});
```

- [ ] **Step 2: Confirm it fails**

```powershell
npx vitest run src/tests/unit/pos/checkout.test.ts
```

Expected: FAIL, module missing.

- [ ] **Step 3: Implement the guard**

`src/lib/pos/checkout.ts`:

```ts
import type { PosIntegrationRow, PosMenuMapRow } from '@/types/pos';

export interface PosCartLine { id: string; name: string; price: number; quantity: number; }
export interface ResolvedPosLine {
  localId: string; externalId: string; variationId: string;
  name: string; price: number; quantity: number; taxExternalIds: string[];
}
export type PosCheckoutResult =
  | { ok: true; lines: ResolvedPosLine[] }
  | { ok: false; error: string };

export function resolvePosCheckout(
  input: { integration: PosIntegrationRow | null; mappings: PosMenuMapRow[]; storeOpen: boolean },
  cart: PosCartLine[]
): PosCheckoutResult {
  if (!input.integration) return { ok: true, lines: [] };
  if (input.integration.store_status === '0' || !input.storeOpen) {
    return { ok: false, error: 'This restaurant is currently closed for online orders.' };
  }

  const byLocalId = new Map(
    input.mappings
      .filter((m) => m.local_id && (m.entity_type === 'item' || m.entity_type === 'variation'))
      .map((m) => [m.local_id as string, m])
  );

  const lines: ResolvedPosLine[] = [];
  for (const line of cart) {
    if (!Number.isFinite(line.price) || line.price <= 0 || !Number.isInteger(line.quantity) || line.quantity <= 0) {
      return { ok: false, error: `Invalid cart line: ${line.name}` };
    }
    const mapping = byLocalId.get(line.id);
    if (!mapping) {
      return { ok: false, error: `"${line.name}" is no longer available. Please remove it and refresh the menu.` };
    }
    const raw = mapping.raw as { item_tax?: string };
    lines.push({
      localId: line.id,
      externalId: mapping.external_id,
      variationId: mapping.entity_type === 'variation' ? mapping.external_id : '',
      name: line.name,
      price: line.price,
      quantity: line.quantity,
      taxExternalIds: String(raw.item_tax ?? '').split(',').map((id) => id.trim()).filter(Boolean),
    });
  }
  return { ok: true, lines };
}
```

- [ ] **Step 4: Wire it into `createOrder` before the RPC**

In `src/app/actions/orderActions.ts`, after `computeOrderPricing()` and the zero-total guard:

```ts
const posIntegration = await getPosIntegration(restaurantId);
const posMappings = posIntegration ? await listPosMappings(restaurantId) : [];
const posCheckout = resolvePosCheckout(
  { integration: posIntegration, mappings: posMappings, storeOpen: true },
  input.items.map((item) => ({
    id: item.id,
    name: item.name,
    price: item.price,
    quantity: item.quantity,
  }))
);
if (!posCheckout.ok) {
  return { success: false, error: posCheckout.error };
}
```

Imports:

```ts
import { getPosIntegration, listPosMappings } from '@/lib/pos/repository';
import { resolvePosCheckout } from '@/lib/pos/checkout';
```

The guard runs before `create_order_with_items`, so an unmapped cart creates no `orders` row and no Petpooja call.

- [ ] **Step 5: Run tests and lint**

```powershell
npx vitest run src/tests/unit/pos/checkout.test.ts
npm run lint
```

Expected: PASS; no new lint errors.

- [ ] **Step 6: Commit**

```powershell
git add src/lib/pos/checkout.ts src/tests/unit/pos/checkout.test.ts src/app/actions/orderActions.ts
git commit -m "feat(pos): block unmapped carts before order creation"
```

---

## Task 9: Build `save_order` and push orders

**Files:**
- Create: `src/lib/pos/orderPayload.ts`
- Create: `src/tests/unit/pos/orderPayload.test.ts`
- Create: `src/lib/pos/orderPush.ts`
- Create: `src/tests/integration/pos/orderPush.test.ts`
- Modify: `src/app/actions/orderActions.ts`

- [ ] **Step 1: Write the failing payload test**

```ts
import { describe, it, expect } from 'vitest';
import { buildSaveOrderPayload } from '@/lib/pos/orderPayload';

const input = {
  tenant: { slug: 'spice', name: 'Spice', timezone: 'Asia/Kolkata' },
  integration: { external_restaurant_id: '1001' },
  order: {
    id: 'order-1', customer_name: 'Asha', customer_phone: '9999999999',
    delivery_address: '12 Main Road', lat: 24.79, lng: 85.01,
    total_amount: 230, tax_amount: 10, delivery_fee: 30, discount_amount: 10,
    tax_rate: 5, payment_method: 'cod', created_at: '2026-11-11T06:30:00.000Z',
  },
  lines: [
    { externalId: 'i1', variationId: '', name: 'Margherita', price: 100, quantity: 2, taxExternalIds: ['t1', 't2'] },
  ],
  appUrl: 'https://shop.example.com',
  paymentType: 'COD' as const,
};

describe('buildSaveOrderPayload', () => {
  it('builds the documented nested shape', () => {
    const payload = buildSaveOrderPayload(input);
    expect(payload.Restaurant.details.restID).toBe('1001');
    expect(payload.Customer.details.name).toBe('Asha');
    expect(payload.Order.details.orderID).toBe('order-1');
    expect(payload.Order.details.order_type).toBe('H');
    expect(payload.Order.details.payment_type).toBe('COD');
    expect(payload.Order.details.callback_url).toBe('https://shop.example.com/spice/api/pos/petpooja/order-status');
    expect(payload.OrderItem.details[0]).toMatchObject({
      id: 'i1', name: 'Margherita', price: '100.00', final_price: '100.00', quantity: '2',
    });
    expect(payload.OrderItem.details[0].AddonItem.details).toEqual([]);
    expect(payload.Order.details.total).toBe('230.00');
    expect(payload.Order.details.tax_total).toBe('10.00');
    expect(payload.Order.details.delivery_charges).toBe('30.00');
    expect(payload.Order.details.discount_total).toBe('10.00');
  });

  it('does not include credentials anywhere', () => {
    expect(JSON.stringify(buildSaveOrderPayload(input))).not.toMatch(/app_key|app_secret|access_token/);
  });
});
```

- [ ] **Step 2: Confirm it fails**

```powershell
npx vitest run src/tests/unit/pos/orderPayload.test.ts
```

Expected: FAIL, module missing.

- [ ] **Step 3: Implement the payload builder**

`src/lib/pos/orderPayload.ts`:

```ts
import type { PetpoojaOrderDetails, PetpoojaOrderItem, PetpoojaSaveOrderRequest } from '@/lib/pos/types';

export interface PosOrderForPayload {
  id: string; customer_name: string; customer_phone: string; delivery_address: string;
  lat: number; lng: number; total_amount: number; tax_amount: number;
  delivery_fee: number; discount_amount: number; tax_rate: number;
  payment_method: string; created_at: string;
}
export interface BuildSaveOrderInput {
  tenant: { slug: string; name: string; timezone: string };
  integration: { external_restaurant_id: string };
  order: PosOrderForPayload;
  lines: Array<{
    externalId: string; variationId: string; name: string;
    price: number; quantity: number; taxExternalIds: string[];
  }>;
  appUrl: string;
  paymentType: 'COD' | 'ONLINE';
}

const money = (value: number): string => (Math.round(value * 100) / 100).toFixed(2);

function dateTimeInZone(iso: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(new Date(iso));
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const date = `${v.year}-${v.month}-${v.day}`;
  const time = `${v.hour}:${v.minute}:${v.second}`;
  return { date, time, dateTime: `${date} ${time}` };
}

function buildTaxDetails(input: BuildSaveOrderInput) {
  const ids = Array.from(new Set(input.lines.flatMap((line) => line.taxExternalIds)));
  if (input.order.tax_amount <= 0 || ids.length === 0) return [];
  const perTax = input.order.tax_amount / ids.length;
  return ids.map((id, index) => ({
    id,
    title: index % 2 === 0 ? 'CGST' : 'SGST',
    type: 'P' as const,
    price: money(input.order.tax_rate / ids.length),
    tax: money(perTax),
    restaurant_liable_amt: money(perTax),
  }));
}

function buildItems(input: BuildSaveOrderInput): PetpoojaOrderItem[] {
  return input.lines.map((line) => {
    const count = line.taxExternalIds.length;
    const lineTax = count > 0 ? (line.price * line.quantity * input.order.tax_rate) / 100 / count : 0;
    return {
      id: line.externalId,
      name: line.name,
      tax_inclusive: false,
      gst_liability: 'restaurant',
      item_tax: line.taxExternalIds.map((id, index) => ({
        id,
        name: index % 2 === 0 ? 'CGST' : 'SGST',
        tax_percentage: money(input.order.tax_rate / count),
        amount: money(lineTax),
      })),
      item_discount: '0.00',
      final_price: money(line.price),
      price: money(line.price),
      quantity: String(line.quantity),
      description: '',
      variation_name: line.variationId ? line.name : '',
      variation_id: line.variationId,
      AddonItem: { details: [] as [] },
    };
  });
}

export function buildSaveOrderPayload(input: BuildSaveOrderInput): PetpoojaSaveOrderRequest {
  const created = dateTimeInZone(input.order.created_at, input.tenant.timezone);
  const order: PetpoojaOrderDetails = {
    orderID: input.order.id,
    preorder_date: created.date,
    preorder_time: created.time,
    service_charge: '0.00',
    sc_tax_amount: '0.00',
    delivery_charges: money(input.order.delivery_fee),
    dc_tax_percentage: '0.00',
    dc_tax_amount: '0.00',
    pc_tax_percentage: '0.00',
    pc_tax_amount: '0.00',
    order_type: 'H',
    advanced_order: 'N',
    payment_type: input.paymentType,
    table_no: '',
    no_of_persons: '0',
    discount_total: money(input.order.discount_amount),
    tax_total: money(input.order.tax_amount),
    discount_type: 'F',
    total: money(input.order.total_amount),
    description: '',
    created_on: created.dateTime,
    enable_delivery: 0,
    callback_url: `${input.appUrl}/${input.tenant.slug}/api/pos/petpooja/order-status`,
  };
  return {
    Restaurant: {
      details: { res_name: input.tenant.name, address: '', contact_information: '', restID: input.integration.external_restaurant_id },
    },
    Customer: {
      details: {
        name: input.order.customer_name, phone: input.order.customer_phone,
        address: input.order.delivery_address,
        latitude: String(input.order.lat), longitude: String(input.order.lng),
      },
    },
    Order: { details: order },
    OrderItem: { details: buildItems(input) },
    Tax: { details: buildTaxDetails(input) },
    Discount: input.order.discount_amount > 0
      ? { details: [{ id: 'website-discount', title: 'Website discount', type: 'F', price: money(input.order.discount_amount) }] }
      : { details: [] },
  };
}
```

- [ ] **Step 4: Implement the outbox and push**

`src/lib/pos/orderPush.ts`:

```ts
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { decryptCredentials } from '@/lib/pos/credentials';
import { createPetpoojaClient } from '@/lib/pos/petpoojaClient';
import { buildSaveOrderPayload } from '@/lib/pos/orderPayload';
import { getPosIntegration, getPosOrderMap, upsertPosOrderMap } from '@/lib/pos/repository';
import { logger } from '@/lib/logger';

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 60_000;

export async function enqueuePosOrder(tenantId: string, orderId: string): Promise<void> {
  if (await getPosOrderMap(tenantId, orderId)) return;
  await upsertPosOrderMap(tenantId, {
    order_id: orderId, client_order_id: orderId,
    push_status: 'pending', next_attempt_at: new Date().toISOString(),
  });
}

export async function pushOrderToPos(
  tenantId: string,
  orderId: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; externalOrderId?: string; error?: string }> {
  const integration = await getPosIntegration(tenantId);
  if (!integration || integration.status !== 'connected') {
    return { ok: false, error: 'Petpooja is not connected' };
  }
  const map = await getPosOrderMap(tenantId, orderId);
  if (map?.push_status === 'pushed' && map.external_order_id) {
    return { ok: true, externalOrderId: map.external_order_id };
  }

  const db = tenantDb(tenantId);
  const { data: orders, error: orderError } = await db.select('orders', '*');
  if (orderError) return { ok: false, error: orderError.message };
  const order = orders?.find((row) => String(row.id) === orderId);
  if (!order) return { ok: false, error: 'Order not found' };

  const { data: items, error: itemError } = await db.select('order_items', '*');
  if (itemError) return { ok: false, error: itemError.message };
  const orderItems = (items ?? []).filter((row) => String(row.order_id) === orderId);
  const { data: menuRows } = await db.select('menu_items', '*');
  const menuById = new Map((menuRows ?? []).map((row) => [String(row.id), row]));
  const mappings = await db.select('pos_menu_map', '*');
  const mappingRows = mappings.data ?? [];

  const lines = orderItems.map((item) => {
    const localId = String(item.menu_item_id);
    const mapping = mappingRows.find(
      (row) => String(row.local_id ?? '') === localId &&
        (row.entity_type === 'item' || row.entity_type === 'variation')
    );
    const menu = menuById.get(localId);
    return {
      externalId: String(mapping?.external_id ?? ''),
      variationId: mapping?.entity_type === 'variation' ? String(mapping.external_id) : '',
      name: String(menu?.name ?? ''),
      price: Number(item.price_at_order),
      quantity: Number(item.quantity),
      taxExternalIds: String((mapping?.raw as { item_tax?: string } | null)?.item_tax ?? '')
        .split(',').map((id) => id.trim()).filter(Boolean),
    };
  });
  if (lines.some((line) => !line.externalId)) {
    return { ok: false, error: 'Order contains an item without a Petpooja mapping' };
  }

  const { data: tenantRows } = await supabaseAdmin.from('restaurants')
    .select('slug, name, timezone').eq('id', tenantId).single();
  if (!tenantRows) return { ok: false, error: 'Tenant not found' };

  const client = createPetpoojaClient(decryptCredentials(integration), fetchImpl);
  const payload = buildSaveOrderPayload({
    tenant: {
      slug: String(tenantRows.slug),
      name: String(tenantRows.name),
      timezone: String(tenantRows.timezone ?? 'Asia/Kolkata'),
    },
    integration: { external_restaurant_id: integration.external_restaurant_id },
    order: {
      id: orderId,
      customer_name: String(order.customer_name ?? ''),
      customer_phone: String(order.customer_phone ?? ''),
      delivery_address: String(order.delivery_address ?? ''),
      lat: Number(order.lat ?? 0),
      lng: Number(order.lng ?? 0),
      total_amount: Number(order.total_amount ?? 0),
      tax_amount: Number(order.tax_amount ?? 0),
      delivery_fee: Number(order.delivery_fee ?? 0),
      discount_amount: Number(order.discount_amount ?? 0),
      tax_rate: Number(order.tax_rate ?? 0),
      payment_method: String(order.payment_method ?? 'online'),
      created_at: String(order.created_at ?? new Date().toISOString()),
    },
    lines,
    appUrl: process.env.NEXT_PUBLIC_APP_URL ?? 'https://example.com',
    paymentType: order.payment_method === 'cod' ? 'COD' : 'ONLINE',
  });

  try {
    const result = await client.saveOrder(payload);
    await upsertPosOrderMap(tenantId, {
      order_id: orderId, client_order_id: orderId,
      external_order_id: result.externalOrderId, push_status: 'pushed',
      attempts: (map?.attempts ?? 0) + 1,
      last_attempt_at: new Date().toISOString(), pushed_at: new Date().toISOString(),
      last_error: null, next_attempt_at: new Date().toISOString(),
    });
    return { ok: true, externalOrderId: result.externalOrderId };
  } catch (err) {
    const attempts = (map?.attempts ?? 0) + 1;
    const message = err instanceof Error ? err.message : 'Push failed';
    const delay = Math.min(BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1), 60 * 60_000);
    await upsertPosOrderMap(tenantId, {
      order_id: orderId, client_order_id: orderId,
      external_order_id: map?.external_order_id ?? null,
      push_status: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
      attempts, last_attempt_at: new Date().toISOString(), last_error: message,
      next_attempt_at: new Date(Date.now() + delay).toISOString(),
    });
    logger.warn(`[pos] order ${orderId} push attempt ${attempts} failed: ${message}`);
    return { ok: false, error: message };
  }
}
```

- [ ] **Step 5: Write the integration test**

`src/tests/integration/pos/orderPush.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { syncMenuForTenant } from '@/lib/pos/menuSync';
import { enqueuePosOrder, pushOrderToPos } from '@/lib/pos/orderPush';
import { createFakePetpooja } from '@/tests/pos/fakePetpooja';
import { fakeClient, posMenuFixture } from '@/tests/pos/fixtures';

const configured = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_DB_URL);
const tenant = 'pos-push-a';
const other = 'pos-push-b';

describe.skipIf(!configured)('POS order push', () => {
  const fake = createFakePetpooja(posMenuFixture('1001'));
  let orderId = '';

  beforeAll(async () => {
    await supabaseAdmin.from('restaurants').upsert([
      { id: tenant, name: 'Push A', slug: 'pos-push-a', status: 'active' },
      { id: other, name: 'Push B', slug: 'pos-push-b', status: 'active' },
    ]);
    await supabaseAdmin.from('pos_integrations').upsert({
      restaurant_id: tenant, provider: 'petpooja', external_restaurant_id: '1001',
      app_key_enc: 'x', app_secret_enc: 'y', access_token_enc: 'z', status: 'connected',
    });
    await syncMenuForTenant(tenant, fakeClient(posMenuFixture('1001')), '1001');
    const { data: items } = await supabaseAdmin.from('menu_items')
      .select('id').eq('restaurant_id', tenant).limit(1).single();
    const { data: order } = await supabaseAdmin.from('orders').insert({
      restaurant_id: tenant, customer_name: 'Asha', customer_phone: '9999999999',
      delivery_address: '12 Main Road', total_amount: 230, tax_amount: 10,
      delivery_fee: 30, discount_amount: 10, tax_rate: 5, payment_method: 'cod',
      order_status: 'created', payment_status: 'pending', items: [],
    }).select('id').single();
    orderId = String(order!.id);
    await supabaseAdmin.from('order_items').insert({
      order_id: orderId, restaurant_id: tenant, menu_item_id: items!.id,
      name: 'Margherita', price_at_order: 100, quantity: 2,
    });
  });

  afterAll(async () => {
    await supabaseAdmin.from('pos_order_map').delete().in('restaurant_id', [tenant, other]);
    await supabaseAdmin.from('pos_menu_map').delete().in('restaurant_id', [tenant, other]);
    await supabaseAdmin.from('pos_integrations').delete().in('restaurant_id', [tenant, other]);
    await supabaseAdmin.from('order_items').delete().eq('restaurant_id', tenant);
    await supabaseAdmin.from('orders').delete().eq('restaurant_id', tenant);
    await supabaseAdmin.from('menu_items').delete().in('restaurant_id', [tenant, other]);
    await supabaseAdmin.from('categories').delete().in('restaurant_id', [tenant, other]);
    await supabaseAdmin.from('restaurants').delete().in('id', [tenant, other]);
  });

  it('pushes once with the tenant restID and is idempotent on retry', async () => {
    await enqueuePosOrder(tenant, orderId);
    const first = await pushOrderToPos(tenant, orderId, fake.fetch);
    expect(first.ok).toBe(true);
    expect(fake.saveOrderCalls).toHaveLength(1);
    const body = fake.saveOrderCalls[0].body as { orderinfo: { OrderInfo: { Restaurant: { details: { restID: string } } } } };
    expect(body.orderinfo.OrderInfo.Restaurant.details.restID).toBe('1001');

    const second = await pushOrderToPos(tenant, orderId, fake.fetch);
    expect(second.ok).toBe(true);
    expect(fake.saveOrderCalls).toHaveLength(1);
  });
});
```

- [ ] **Step 6: Hook creation and payment success**

In `createOrder`, after the order ID is returned and route enrichment is done:

```ts
if (posIntegration) {
  await enqueuePosOrder(restaurantId, String(orderId));
  if (input.payment_method === 'cod') {
    await pushOrderToPos(restaurantId, String(orderId));
  }
}
```

In `verifyPaymentSignature`, after the paid `updatedOrder` path:

```ts
if (updatedOrder.restaurant_id) {
  await enqueuePosOrder(updatedOrder.restaurant_id, updatedOrder.id);
  await pushOrderToPos(updatedOrder.restaurant_id, updatedOrder.id);
}
```

Imports:

```ts
import { enqueuePosOrder, pushOrderToPos } from '@/lib/pos/orderPush';
```

The order remains successful if the push fails; `pos_order_map` records the retry.

- [ ] **Step 7: Run tests and lint**

```powershell
npx vitest run src/tests/unit/pos/orderPayload.test.ts
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/orderPush.test.ts
npm run lint
```

Expected: PASS; one `save_order` call, correct restID, retry no-op.

- [ ] **Step 8: Commit**

```powershell
git add src/lib/pos/orderPayload.ts src/lib/pos/orderPush.ts src/tests/unit/pos/orderPayload.test.ts src/tests/integration/pos/orderPush.test.ts src/app/actions/orderActions.ts
git commit -m "feat(pos): push orders with the documented save_order payload"
```

---

## Task 10: Status callbacks and manual status

**Files:**
- Create: `src/lib/pos/status.ts`
- Create: `src/lib/pos/manualStatus.ts`
- Create: `src/tests/unit/pos/status.test.ts`
- Create: `src/app/api/pos/petpooja/order-status/route.ts`
- Create: `src/tests/integration/pos/callbacks.test.ts`
- Modify: `src/app/actions/posActions.ts`

- [ ] **Step 1: Write the failing mapping test**

```ts
import { describe, it, expect } from 'vitest';
import { translatePosStatus, canAdvance } from '@/lib/pos/status';

describe('Petpooja status translation', () => {
  it.each([
    ['1', 'confirmed'], ['2', 'confirmed'], ['3', 'confirmed'],
    ['4', 'out_for_delivery'], ['5', 'ready'], ['10', 'delivered'], ['-1', 'cancelled'],
  ])('maps %s to %s', (pos, local) => {
    expect(translatePosStatus(pos)).toBe(local);
  });

  it('does not guess unknown states', () => {
    expect(translatePosStatus('99')).toBeNull();
  });

  it('never regresses delivered or cancelled', () => {
    expect(canAdvance('delivered', 'ready')).toBe(false);
    expect(canAdvance('cancelled', 'confirmed')).toBe(false);
    expect(canAdvance('confirmed', 'ready')).toBe(true);
  });
});
```

- [ ] **Step 2: Implement the mapping**

`src/lib/pos/status.ts`:

```ts
import type { OrderStatus } from '@/types/payment';

const RANK: Record<OrderStatus, number> = {
  created: 0, confirmed: 1, preparing: 2, ready: 3,
  awaiting_pickup_otp: 4, out_for_delivery: 5, delivered: 6, cancelled: 99,
};

export function translatePosStatus(status: string): OrderStatus | null {
  switch (String(status).trim()) {
    case '1': case '2': case '3': return 'confirmed';
    case '4': return 'out_for_delivery';
    case '5': return 'ready';
    case '10': return 'delivered';
    case '-1': return 'cancelled';
    default: return null;
  }
}

export function canAdvance(current: string | null, next: OrderStatus): boolean {
  if (!current) return true;
  if (current === 'delivered' || current === 'cancelled') return false;
  const rank = RANK[current as OrderStatus];
  if (rank === undefined) return true;
  return RANK[next] > rank || next === 'cancelled';
}
```

- [ ] **Step 3: Implement the callback route**

`src/app/api/pos/petpooja/order-status/route.ts`:

```ts
import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requireTenant } from '@/lib/tenant';
import { getPosIntegration, getPosOrderMapByClientId, insertPosEvent, markPosEvent } from '@/lib/pos/repository';
import { translatePosStatus, canAdvance } from '@/lib/pos/status';
import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rateLimit';

export async function POST(req: NextRequest) {
  const tenant = await requireTenant();
  const limit = rateLimit(`pos-status:${tenant.id}:${req.headers.get('x-forwarded-for') ?? 'unknown'}`, 120);
  if (!limit.allowed) {
    return NextResponse.json({ success: '0', message: 'Too many callbacks' }, { status: 429 });
  }
  const integration = await getPosIntegration(tenant.id);
  if (!integration || integration.status === 'disabled') {
    return NextResponse.json({ success: '0', message: 'Unknown outlet' }, { status: 404 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ success: '0', message: 'Invalid JSON' }, { status: 400 });
  }

  if (String(body.restID ?? '') !== integration.external_restaurant_id) {
    logger.warn(`[pos/order-status] restID mismatch for tenant ${tenant.id}`);
    return NextResponse.json({ success: '0', message: 'Outlet mismatch' }, { status: 400 });
  }

  const clientOrderId = String(body.orderID ?? '');
  const map = await getPosOrderMapByClientId(tenant.id, clientOrderId);
  if (!map) return NextResponse.json({ success: '0', message: 'Unknown order' }, { status: 404 });

  const eventId = createHash('sha256').update(JSON.stringify({
    restID: body.restID, orderID: body.orderID, status: body.status,
    cancel_reason: body.cancel_reason ?? '', is_modified: body.is_modified ?? false,
  })).digest('hex');
  if ((await insertPosEvent(tenant.id, 'order_status', eventId, body)) === 'duplicate') {
    return NextResponse.json({ success: '1', message: 'Already processed' });
  }

  const next = translatePosStatus(String(body.status ?? ''));
  if (!next) {
    await markPosEvent(tenant.id, eventId, 'ignored');
    return NextResponse.json({ success: '1', message: 'Ignored unknown status' });
  }

  const { data: rows, error } = await tenantDb(tenant.id).select('orders', 'id, order_status');
  const order = rows?.find((row) => String(row.id) === map.order_id);
  if (error || !order) {
    await markPosEvent(tenant.id, eventId, 'failed');
    return NextResponse.json({ success: '0', message: 'Order not found' }, { status: 404 });
  }
  if (!canAdvance(String(order.order_status ?? ''), next)) {
    await markPosEvent(tenant.id, eventId, 'ignored');
    return NextResponse.json({ success: '1', message: 'No transition' });
  }

  const { error: updateError } = await tenantDb(tenant.id)
    .update('orders', { order_status: next }).eq('id', map.order_id);
  if (updateError) {
    await markPosEvent(tenant.id, eventId, 'failed');
    return NextResponse.json({ success: '0', message: 'Update failed' }, { status: 500 });
  }

  await markPosEvent(tenant.id, eventId, 'processed');
  return NextResponse.json({ success: '1', message: 'Status updated' });
}
```

- [ ] **Step 4: Add manual status**

Create `src/lib/pos/manualStatus.ts` so the transition is testable without auth:

```ts
import { tenantDb } from '@/lib/tenantDb';
import { canAdvance } from '@/lib/pos/status';
import type { OrderStatus } from '@/types/payment';

export async function advanceOrderStatus(
  tenantId: string,
  orderId: string,
  status: Extract<OrderStatus, 'confirmed' | 'preparing' | 'ready' | 'out_for_delivery' | 'delivered' | 'cancelled'>
): Promise<{ success: true } | { success: false; error: string }> {
  const { data: orders, error } = await tenantDb(tenantId).select('orders', 'id, order_status');
  if (error) return { success: false, error: error.message };
  const order = orders?.find((row) => String(row.id) === orderId);
  if (!order) return { success: false, error: 'Order not found' };
  if (!canAdvance(String(order.order_status ?? ''), status)) {
    return { success: false, error: 'That status would move the order backwards' };
  }
  const { error: updateError } = await tenantDb(tenantId)
    .update('orders', { order_status: status }).eq('id', orderId);
  if (updateError) return { success: false, error: updateError.message };
  return { success: true };
}
```

In `src/app/actions/posActions.ts`:

```ts
export async function setManualOrderStatus(
  orderId: string,
  status: 'confirmed' | 'preparing' | 'ready' | 'out_for_delivery' | 'delivered' | 'cancelled'
) {
  try {
    const tenant = await requireTenantAdmin();
    return await advanceOrderStatus(tenant.id, orderId, status);
  } catch {
    return { success: false as const, error: 'Could not update status' };
  }
}
```

Add `import { advanceOrderStatus } from '@/lib/pos/manualStatus';`.

Add this integration assertion to `callbacks.test.ts`:

```ts
it('advances status manually when no callback arrives', async () => {
  const result = await advanceOrderStatus(tenantA, orderId, 'delivered');
  expect(result.success).toBe(true);
  const { data } = await supabaseAdmin.from('orders').select('order_status').eq('id', orderId).single();
  expect(data!.order_status).toBe('delivered');

  const backwards = await advanceOrderStatus(tenantA, orderId, 'confirmed');
  expect(backwards.success).toBe(false);
  if (!backwards.success) expect(backwards.error).toMatch(/backwards/);
});
```

- [ ] **Step 5: Write the callback integration test**

`src/tests/integration/pos/callbacks.test.ts` must create A/B integrations and a pushed order map, then call the route handler with a `NextRequest` and header `x-go4bite-tenant: pos-callback-a`. Assert:

```ts
it('applies a valid status once and ignores replay + wrong tenant', async () => {
  const body = { restID: '1001', orderID: orderId, status: '5', is_modified: false };
  const first = await POST(new NextRequest('https://shop.test/pos-callback-a/api/pos/petpooja/order-status', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-go4bite-tenant': 'pos-callback-a' },
  }));
  expect(first.status).toBe(200);

  const { data: order } = await supabaseAdmin.from('orders').select('order_status').eq('id', orderId).single();
  expect(order!.order_status).toBe('ready');

  const second = await POST(new NextRequest('https://shop.test/pos-callback-a/api/pos/petpooja/order-status', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-go4bite-tenant': 'pos-callback-a' },
  }));
  expect(second.status).toBe(200);

  const wrong = await POST(new NextRequest('https://shop.test/pos-callback-b/api/pos/petpooja/order-status', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-go4bite-tenant': 'pos-callback-b' },
  }));
  expect(wrong.status).toBe(404);

  const { data: otherOrder } = await supabaseAdmin.from('orders').select('order_status').eq('id', orderId).single();
  expect(otherOrder!.order_status).toBe('ready');
});
```

Seed `pos_order_map` with `order_id`, `client_order_id`, `push_status='pushed'`, and `pos_integrations` for both. The B tenant must not own the same order; the route's B lookup returns no map.

- [ ] **Step 6: Run tests**

```powershell
npx vitest run src/tests/unit/pos/status.test.ts
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/callbacks.test.ts
```

Expected: PASS; replay is a no-op, cross-tenant callback is rejected.

- [ ] **Step 7: Commit**

```powershell
git add src/lib/pos/status.ts src/tests/unit/pos/status.test.ts src/app/api/pos/petpooja/order-status/route.ts src/tests/integration/pos/callbacks.test.ts src/app/actions/posActions.ts
git commit -m "feat(pos): translate status callbacks and manual status"
```

---

## Task 11: Stock and store callbacks

**Files:**
- Create: `src/lib/pos/callbacks.ts`
- Create: `src/app/api/pos/petpooja/stock/route.ts`
- Create: `src/app/api/pos/petpooja/store/route.ts`
- Extend: `src/tests/integration/pos/callbacks.test.ts`

- [ ] **Step 1: Implement stock/store handlers**

`src/lib/pos/callbacks.ts`:

```ts
import { createHash } from 'node:crypto';
import { tenantDb } from '@/lib/tenantDb';
import {
  getPosIntegration, insertPosEvent, listPosMappings,
  markPosEvent, upsertPosIntegration,
} from '@/lib/pos/repository';

export async function applyStockEvent(tenantId: string, body: Record<string, unknown>) {
  const eventId = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  if ((await insertPosEvent(tenantId, 'stock', eventId, body)) === 'duplicate') {
    return { duplicate: true, updated: 0 };
  }

  const type = String(body.type ?? '');
  const ids = Array.isArray(body.itemID) ? body.itemID.map(String) : [];
  const inStock = body.inStock === true;
  const mappings = await listPosMappings(tenantId);
  const entityTypes = type === 'addon' ? ['addon_item'] : ['item', 'variation'];
  const targets = mappings.filter(
    (m) => entityTypes.includes(m.entity_type) && ids.includes(m.external_id) && m.local_id
  );

  for (const target of targets) {
    if (type === 'addon') continue;
    const { error } = await tenantDb(tenantId)
      .update('menu_items', { is_available: inStock })
      .eq('id', target.local_id as string);
    if (error) {
      await markPosEvent(tenantId, eventId, 'failed');
      throw new Error(error.message);
    }
  }
  await markPosEvent(tenantId, eventId, 'processed');
  return { duplicate: false, updated: targets.length };
}

export async function applyStoreEvent(tenantId: string, body: Record<string, unknown>) {
  const eventId = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  if ((await insertPosEvent(tenantId, 'store_status', eventId, body)) === 'duplicate') {
    return { duplicate: true };
  }

  const integration = await getPosIntegration(tenantId);
  if (!integration) throw new Error('POS integration is not connected');
  await upsertPosIntegration({
    ...integration,
    store_status: String(body.store_status) === '0' ? '0' : '1',
    store_turn_on_time: body.turn_on_time ? String(body.turn_on_time) : null,
    store_reason: body.reason ? String(body.reason) : null,
    updated_at: new Date().toISOString(),
  });
  await markPosEvent(tenantId, eventId, 'processed');
  return { duplicate: false };
}
```

- [ ] **Step 2: Implement the routes**

`src/app/api/pos/petpooja/stock/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server';
import { requireTenant } from '@/lib/tenant';
import { getPosIntegration } from '@/lib/pos/repository';
import { applyStockEvent } from '@/lib/pos/callbacks';
import { rateLimit } from '@/lib/rateLimit';

export async function POST(req: NextRequest) {
  const tenant = await requireTenant();
  const limit = rateLimit(`pos-stock:${tenant.id}:${req.headers.get('x-forwarded-for') ?? 'unknown'}`, 120);
  if (!limit.allowed) return NextResponse.json({ code: 429, status: 'failed' }, { status: 429 });
  const integration = await getPosIntegration(tenant.id);
  if (!integration || integration.status === 'disabled') {
    return NextResponse.json({ code: 400, status: 'failed', message: 'Unknown outlet' }, { status: 404 });
  }
  const body = (await req.json()) as Record<string, unknown>;
  if (String(body.restID ?? '') !== integration.external_restaurant_id) {
    return NextResponse.json({ code: 400, status: 'failed', message: 'Outlet mismatch' }, { status: 400 });
  }
  await applyStockEvent(tenant.id, body);
  return NextResponse.json({ code: 200, status: 'success', message: 'Stock status updated successfully' });
}
```

`src/app/api/pos/petpooja/store/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server';
import { requireTenant } from '@/lib/tenant';
import { getPosIntegration } from '@/lib/pos/repository';
import { applyStoreEvent } from '@/lib/pos/callbacks';
import { rateLimit } from '@/lib/rateLimit';

export async function POST(req: NextRequest) {
  const tenant = await requireTenant();
  const limit = rateLimit(`pos-store:${tenant.id}:${req.headers.get('x-forwarded-for') ?? 'unknown'}`, 120);
  if (!limit.allowed) return NextResponse.json({ http_code: 429, status: 'failed' }, { status: 429 });
  const integration = await getPosIntegration(tenant.id);
  if (!integration || integration.status === 'disabled') {
    return NextResponse.json({ http_code: 400, status: 'failed', message: 'Unknown outlet' }, { status: 404 });
  }
  const body = (await req.json()) as Record<string, unknown>;
  if (String(body.restID ?? '') !== integration.external_restaurant_id) {
    return NextResponse.json({ http_code: 400, status: 'failed', message: 'Outlet mismatch' }, { status: 400 });
  }
  await applyStoreEvent(tenant.id, body);
  return NextResponse.json({ http_code: 200, status: 'success', message: 'Store status updated successfully' });
}
```

- [ ] **Step 3: Extend the callback test**

Add to `callbacks.test.ts`:

```ts
it('toggles only the target tenant item and store', async () => {
  const itemA = await supabaseAdmin.from('menu_items')
    .select('id').eq('restaurant_id', tenantA).limit(1).single();
  const itemB = await supabaseAdmin.from('menu_items')
    .select('id').eq('restaurant_id', tenantB).limit(1).single();

  const stock = await stockPOST(new NextRequest('https://shop.test/a/api/pos/petpooja/stock', {
    method: 'POST',
    body: JSON.stringify({ restID: '1001', type: 'item', inStock: false, itemID: ['i1'] }),
    headers: { 'content-type': 'application/json', 'x-go4bite-tenant': 'pos-callback-a' },
  }));
  expect(stock.status).toBe(200);

  const { data: a } = await supabaseAdmin.from('menu_items').select('is_available').eq('id', itemA.data!.id).single();
  const { data: b } = await supabaseAdmin.from('menu_items').select('is_available').eq('id', itemB.data!.id).single();
  expect(a!.is_available).toBe(false);
  expect(b!.is_available).toBe(true);

  const store = await storePOST(new NextRequest('https://shop.test/a/api/pos/petpooja/store', {
    method: 'POST',
    body: JSON.stringify({ restID: '1001', store_status: '0', reason: 'closed' }),
    headers: { 'content-type': 'application/json', 'x-go4bite-tenant': 'pos-callback-a' },
  }));
  expect(store.status).toBe(200);

  const { data: intA } = await supabaseAdmin.from('pos_integrations').select('store_status').eq('restaurant_id', tenantA).single();
  const { data: intB } = await supabaseAdmin.from('pos_integrations').select('store_status').eq('restaurant_id', tenantB).single();
  expect(intA!.store_status).toBe('0');
  expect(intB!.store_status).toBe('1');
});
```

Use the same tenant seeds as Task 10 (`pos-callback-a`/`pos-callback-b`); B needs a mapped item for the assertion. Name the imported handlers `stockPOST` and `storePOST` to avoid collisions.

- [ ] **Step 4: Run tests**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/callbacks.test.ts
```

Expected: PASS; A changes, B untouched; replay is a no-op.

- [ ] **Step 5: Commit**

```powershell
git add src/lib/pos/callbacks.ts src/app/api/pos/petpooja/stock/route.ts src/app/api/pos/petpooja/store/route.ts src/tests/integration/pos/callbacks.test.ts
git commit -m "feat(pos): tenant-scoped stock and store callbacks"
```

---

## Task 12: Push Menu, cancellation, rider bridge

**Files:**
- Create: `src/app/api/pos/petpooja/menu/route.ts`
- Create: `src/lib/pos/riderPush.ts`
- Modify: `src/app/actions/orderActions.ts`
- Modify: `src/app/actions/riderActions.ts`

- [ ] **Step 1: Implement the Push Menu route**

`src/app/api/pos/petpooja/menu/route.ts`:

```ts
import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requireTenant } from '@/lib/tenant';
import { getPosIntegration, insertPosEvent, markPosEvent } from '@/lib/pos/repository';
import { decryptCredentials } from '@/lib/pos/credentials';
import { createPetpoojaClient } from '@/lib/pos/petpoojaClient';
import { syncMenuForTenant } from '@/lib/pos/menuSync';

export async function POST(req: NextRequest) {
  const tenant = await requireTenant();
  const integration = await getPosIntegration(tenant.id);
  if (!integration || integration.status === 'disabled') {
    return NextResponse.json({ success: '0', message: 'Unknown outlet' }, { status: 404 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ success: '0', message: 'Invalid JSON' }, { status: 400 });
  }

  const restaurants = Array.isArray(body.restaurants) ? body.restaurants : [];
  const restId = String((restaurants[0] as { restaurantid?: string } | undefined)?.restaurantid ?? body.restID ?? '');
  if (restId !== integration.external_restaurant_id) {
    return NextResponse.json({ success: '0', message: 'Outlet mismatch' }, { status: 400 });
  }

  const eventId = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  if ((await insertPosEvent(tenant.id, 'push_menu', eventId, body)) === 'duplicate') {
    return NextResponse.json({ success: '1', message: 'Already processed' });
  }

  try {
    const client = createPetpoojaClient(decryptCredentials(integration));
    await syncMenuForTenant(tenant.id, client, integration.external_restaurant_id, body);
    await markPosEvent(tenant.id, eventId, 'processed');
    return NextResponse.json({ success: '1', message: 'Menu synced' });
  } catch {
    await markPosEvent(tenant.id, eventId, 'failed');
    return NextResponse.json({ success: '0', message: 'Menu sync failed' }, { status: 500 });
  }
}
```

- [ ] **Step 2: Add the cancel helper**

Append to `src/lib/pos/orderPush.ts`:

```ts
export async function cancelPosOrder(
  tenantId: string,
  orderId: string,
  reason: string,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const integration = await getPosIntegration(tenantId);
  const map = await getPosOrderMap(tenantId, orderId);
  if (!integration || integration.status !== 'connected' || !map || map.push_status !== 'pushed') return;

  try {
    const client = createPetpoojaClient(decryptCredentials(integration), fetchImpl);
    await client.cancelOrder(map.client_order_id, reason);
    await upsertPosOrderMap(tenantId, {
      order_id: orderId, client_order_id: map.client_order_id,
      external_order_id: map.external_order_id, push_status: 'cancelled',
      attempts: map.attempts, last_error: null,
      last_attempt_at: new Date().toISOString(),
      pushed_at: map.pushed_at, next_attempt_at: new Date().toISOString(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cancel failed';
    logger.warn(`[pos] cancel for order ${orderId} failed: ${message}`);
    await upsertPosOrderMap(tenantId, {
      order_id: orderId, client_order_id: map.client_order_id,
      external_order_id: map.external_order_id, push_status: 'pushed',
      attempts: map.attempts, last_error: message,
      last_attempt_at: new Date().toISOString(),
      pushed_at: map.pushed_at, next_attempt_at: new Date().toISOString(),
    });
  }
}
```

If the cancel call fails, the local order stays cancelled; the reconcile cron retries.

- [ ] **Step 3: Hook cancellation**

In `cancelOrder`, immediately before the success `return` (after the guarded update and refund handling):

```ts
if (order.restaurant_id) {
  await cancelPosOrder(order.restaurant_id, orderId, finalReason);
}
```

Add `import { cancelPosOrder } from '@/lib/pos/orderPush';`.

- [ ] **Step 4: Add the rider bridge**

`src/lib/pos/riderPush.ts`:

```ts
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { getPosIntegration, getPosOrderMap } from '@/lib/pos/repository';
import { decryptCredentials } from '@/lib/pos/credentials';
import { createPetpoojaClient } from '@/lib/pos/petpoojaClient';
import { logger } from '@/lib/logger';

type RiderPosStatus = 'rider-assigned' | 'rider-arrived' | 'pickedup' | 'delivered';

export async function notifyPosRiderStatus(
  orderId: string,
  status: RiderPosStatus,
  rider: { name: string; phone: string }
): Promise<void> {
  try {
    const { data: order } = await supabaseAdmin
      .from('orders').select('restaurant_id').eq('id', orderId).single();
    if (!order?.restaurant_id) return;
    const integration = await getPosIntegration(order.restaurant_id);
    const map = await getPosOrderMap(order.restaurant_id, orderId);
    if (!integration || integration.status !== 'connected' || !map || map.push_status !== 'pushed') return;

    const client = createPetpoojaClient(decryptCredentials(integration));
    await client.updateRiderStatus({
      status,
      order_id: map.client_order_id,
      rider_data: { rider_name: rider.name, rider_phone_number: rider.phone },
      external_order_id: '',
    });
  } catch (err) {
    logger.warn(`[pos] rider status ${status} for order ${orderId} failed`);
  }
}
```

In `riderActions.ts`, after the successful state write for `acceptOrder`, `markArrivedAtRestaurant`, `verifyPickupOtp`, and `markOrderAsDeliveredRider`, call:

```ts
await notifyPosRiderStatus(orderId, 'rider-assigned', { name: rider.name, phone: rider.phone });
```

Use `'rider-arrived'`, `'pickedup'`, `'delivered'` in the other three. The helper is best-effort and never changes the rider result.

- [ ] **Step 5: Add Push Menu and cancel integration tests**

In `src/tests/integration/pos/callbacks.test.ts`, add:

```ts
it('applies a Push Menu callback only to the target tenant', async () => {
  const body = { restaurants: [{ restaurantid: '1001' }], success: '1', categories: [], items: [] };
  const res = await menuPOST(new NextRequest('https://shop.test/a/api/pos/petpooja/menu', {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'x-go4bite-tenant': 'pos-callback-a' },
  }));
  expect(res.status).toBe(200);
  const { data: maps } = await supabaseAdmin.from('pos_menu_map')
    .select('id').eq('restaurant_id', tenantA);
  expect((maps ?? []).length).toBeGreaterThan(0);
});
```

Use the imported `POST as menuPOST` from the menu route. The body is a valid, empty menu from outlet 1001; sync replaces the mapped items. Assert B still has its own mappings and none point at A.

For cancellation, after seeding a pushed order, call `cancelPosOrder` with the fake fetch and assert both the vendor call and the map transition:

```ts
const before = await getPosOrderMap(tenantA, orderId);
expect(before?.push_status).toBe('pushed');
await cancelPosOrder(tenantA, orderId, 'customer request', fake.fetch);
expect(fake.cancelCalls).toHaveLength(1);
const after = await getPosOrderMap(tenantA, orderId);
expect(after?.push_status).toBe('cancelled');
```

This is the requirement: the adapter call alone is not enough; the outbox row must reach `cancelled`.

- [ ] **Step 6: Test the bridge**

In `src/tests/unit/pos/client.test.ts`, add:

```ts
it('posts the rider webhook with credentials and rider data', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({ code: '200', success: 'success' }));
  await createPetpoojaClient(credentials, fetchImpl).updateRiderStatus({
    status: 'pickedup', order_id: 'order-1', external_order_id: '',
    rider_data: { rider_name: 'Ravi', rider_phone_number: '8888888888' },
  });
  const [url, init] = fetchImpl.mock.calls[0];
  expect(String(url)).toContain('/rider_status_update');
  const body = JSON.parse(String(init?.body));
  expect(body.order_id).toBe('order-1');
  expect(body.rider_data.rider_name).toBe('Ravi');
});

it('cancels with status -1 and the client order id', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({ success: '1' }));
  await createPetpoojaClient(credentials, fetchImpl).cancelOrder('order-1', 'customer request');
  const [, init] = fetchImpl.mock.calls[0];
  const body = JSON.parse(String(init?.body));
  expect(body.status).toBe('-1');
  expect(body.clientorderID).toBe('order-1');
  expect(body.cancelReason).toBe('customer request');
});
```

- [ ] **Step 7: Run tests and lint**

```powershell
npx vitest run src/tests/unit/pos/client.test.ts
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/callbacks.test.ts
npm run lint
```

Expected: PASS.

- [ ] **Step 8: Commit**

```powershell
git add src/app/api/pos/petpooja/menu/route.ts src/lib/pos/orderPush.ts src/lib/pos/riderPush.ts src/app/actions/orderActions.ts src/app/actions/riderActions.ts src/tests/unit/pos/client.test.ts src/tests/integration/pos/callbacks.test.ts
git commit -m "feat(pos): menu push, cancellation, and rider bridge"
```

---

## Task 13: Reconciliation cron

**Files:**
- Create: `src/app/api/cron/pos-reconcile/route.ts`
- Create: `src/tests/integration/pos/reconciliation.test.ts`
- Create/modify: `vercel.json`
- Modify: `scripts/verify-scheduler.mjs`

- [ ] **Step 1: Implement the cron**

`src/app/api/cron/pos-reconcile/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { checkCronAuth } from '@/lib/cronAuth';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';
import { getPosIntegration, listPosMappings } from '@/lib/pos/repository';
import { pushOrderToPos, cancelPosOrder } from '@/lib/pos/orderPush';
import { syncMenuForTenant } from '@/lib/pos/menuSync';
import { decryptCredentials } from '@/lib/pos/credentials';
import { createPetpoojaClient } from '@/lib/pos/petpoojaClient';

const MENU_STALE_MS = 15 * 60_000;

export async function GET(req: NextRequest) {
  if (!checkCronAuth(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const now = new Date().toISOString();
  const { data: due } = await supabaseAdmin.from('pos_order_map')
    .select('restaurant_id, order_id')
    .in('push_status', ['pending', 'failed'])
    .lte('next_attempt_at', now)
    .limit(25);

  let pushed = 0;
  for (const row of due ?? []) {
    const result = await pushOrderToPos(String(row.restaurant_id), String(row.order_id));
    if (result.ok) pushed++;
  }

  const { data: cancelled } = await supabaseAdmin.from('orders')
    .select('id, restaurant_id, cancel_reason')
    .eq('order_status', 'cancelled')
    .limit(25);
  for (const order of cancelled ?? []) {
    if (order.restaurant_id) await cancelPosOrder(String(order.restaurant_id), String(order.id), String(order.cancel_reason ?? 'cancelled'));
  }

  const { data: integrations } = await supabaseAdmin.from('pos_integrations')
    .select('*').eq('status', 'connected');
  let synced = 0;
  for (const integration of integrations ?? []) {
    const last = integration.last_menu_sync_at ? new Date(integration.last_menu_sync_at).getTime() : 0;
    if (Date.now() - last < MENU_STALE_MS) continue;
    try {
      const client = createPetpoojaClient(decryptCredentials(integration));
      await syncMenuForTenant(String(integration.restaurant_id), client, integration.external_restaurant_id);
      synced++;
    } catch {
      // Leave last_error for the admin page; next run retries.
    }
  }

  await recordCronHeartbeat('pos-reconcile');
  return NextResponse.json({ ok: true, pushed, cancelled: cancelled?.length ?? 0, synced });
}
```

Use the repo's real `checkCronAuth` / `recordCronHeartbeat` signatures; if `recordCronHeartbeat` takes no argument, match the existing cron routes.

- [ ] **Step 2: Add the schedule**

Create `vercel.json` (the imported repo has none) with the existing crons plus POS:

```json
{
  "crons": [
    { "path": "/api/cron/recover-refunds", "schedule": "*/10 * * * *" },
    { "path": "/api/cron/reconcile-payments", "schedule": "*/10 * * * *" },
    { "path": "/api/cron/pos-reconcile", "schedule": "*/10 * * * *" }
  ]
}
```

If the deploy target already injects a `vercel.json`, merge into that file instead of replacing it. Add `'/api/cron/pos-reconcile'` to the `for (const path of [...])` list in `scripts/verify-scheduler.mjs`.

- [ ] **Step 3: Write the reconciliation test**

`src/tests/integration/pos/reconciliation.test.ts`: seed a tenant, a `pos_order_map` row with `push_status='pending'` and `next_attempt_at` in the past, and a fake client; call the route's `GET` with the cron secret header. Assert the map becomes `pushed` and the fake saw one `save_order`. Also seed a cancelled order whose map is `pushed`; assert `cancel_order` was called once.

```ts
const res = await GET(new NextRequest('https://shop.test/api/cron/pos-reconcile', {
  headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
}));
expect(res.status).toBe(200);
const { data } = await supabaseAdmin.from('pos_order_map')
  .select('push_status, external_order_id').eq('order_id', orderId).single();
expect(data!.push_status).toBe('pushed');
expect(fake.saveOrderCalls).toHaveLength(1);
```

- [ ] **Step 4: Run tests and the scheduler gate**

```powershell
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos/reconciliation.test.ts
node scripts/verify-scheduler.mjs
```

Expected: PASS; scheduler lists all three crons.

- [ ] **Step 5: Commit**

```powershell
git add src/app/api/cron/pos-reconcile/route.ts src/tests/integration/pos/reconciliation.test.ts vercel.json scripts/verify-scheduler.mjs
git commit -m "feat(pos): reconcile pushes, cancels, and stale menus"
```

---

## Task 14: Admin settings and menu lock

**Files:**
- Create: `src/app/admin/settings/pos/page.tsx`
- Create: `src/components/admin/PosSettingsForm.tsx`
- Modify: `src/app/admin/menu/page.tsx`
- Modify: `src/app/actions/adminActions.ts`

- [ ] **Step 1: Add the settings page**

`src/app/admin/settings/pos/page.tsx`:

```tsx
import { getPosSettings } from '@/app/actions/posActions';
import { PosSettingsForm } from '@/components/admin/PosSettingsForm';

export default async function PosSettingsPage() {
  const result = await getPosSettings();
  if (!result.success) {
    return <p className="text-sm text-red-600">Could not load POS settings.</p>;
  }
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold">Petpooja POS</h1>
        <p className="text-sm text-muted-foreground">
          Connect this restaurant&apos;s own Petpooja outlet. Petpooja remains the menu master.
        </p>
      </header>
      <PosSettingsForm initial={result.data} />
    </main>
  );
}
```

- [ ] **Step 2: Add the form**

`src/components/admin/PosSettingsForm.tsx`:

```tsx
'use client';

import { useState, useTransition } from 'react';
import { connectPos, disconnectPos, syncPosMenu } from '@/app/actions/posActions';

interface Props {
  initial: {
    connected: boolean;
    status: string;
    restId: string | null;
    lastSyncAt: string | null;
    lastError: string | null;
    mappingCounts: Record<string, number>;
  };
}

export function PosSettingsForm({ initial }: Props) {
  const [appKey, setAppKey] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [restId, setRestId] = useState(initial.restId ?? '');
  const [connected, setConnected] = useState(initial.connected);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<{ success: boolean; error?: string }>, onSuccess?: () => void) {
    startTransition(async () => {
      const result = await action();
      if (result.success) onSuccess?.();
      setMessage(result.success ? 'Saved.' : (result.error ?? 'Request failed.'));
    });
  }

  if (connected) {
    return (
      <section className="space-y-4 rounded-lg border p-4">
        <p className="text-sm">
          Connected to outlet <strong>{restId}</strong>.
          {initial.lastSyncAt ? ` Last menu sync: ${new Date(initial.lastSyncAt).toLocaleString()}.` : ''}
        </p>
        {initial.lastError ? <p className="text-sm text-amber-700">{initial.lastError}</p> : null}
        <div className="flex gap-2">
          <button className="rounded border px-3 py-2 text-sm" disabled={pending}
            onClick={() => run(syncPosMenu)}>Sync menu now</button>
          <button className="rounded border border-red-300 px-3 py-2 text-sm text-red-700" disabled={pending}
            onClick={() => run(disconnectPos, () => setConnected(false))}>Disconnect</button>
        </div>
        {message ? <p className="text-sm">{message}</p> : null}
      </section>
    );
  }

  return (
    <form className="space-y-3 rounded-lg border p-4" onSubmit={(event) => {
      event.preventDefault();
      run(() => connectPos({ appKey, appSecret, accessToken, restId }), () => setConnected(true));
    }}>
      <p className="text-sm text-muted-foreground">
        Ask Petpooja support for the App Key, App Secret, Access Token, and restID for this outlet.
      </p>
      {[
        { label: 'App Key', value: appKey, set: setAppKey },
        { label: 'App Secret', value: appSecret, set: setAppSecret },
        { label: 'Access Token', value: accessToken, set: setAccessToken },
        { label: 'Restaurant ID (restID)', value: restId, set: setRestId },
      ].map((field) => (
        <label key={field.label} className="block text-sm">
          {field.label}
          <input className="mt-1 w-full rounded border px-3 py-2" value={field.value}
            onChange={(event) => field.set(event.target.value)} autoComplete="off" />
        </label>
      ))}
      <button className="rounded bg-black px-4 py-2 text-sm text-white" disabled={pending} type="submit">
        {pending ? 'Connecting…' : 'Connect Petpooja'}
      </button>
      {message ? <p className="text-sm">{message}</p> : null}
    </form>
  );
}
```

Add a `data-testid="pos-settings"` on the form and `data-testid="pos-rest-id"` on the restID input for the E2E spec.

- [ ] **Step 3: Lock the menu UI for POS tenants**

In `src/app/admin/menu/page.tsx` (server component), read `getPosSettings()` and pass `posManaged = settings.connected` to the existing menu client component. When true:

```tsx
<div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
  This menu is managed by Petpooja. Edit items in Petpooja and run “Sync menu now” in
  Settings → Petpooja POS.
</div>
```

Hide/disable Add Item, Edit, Delete, and availability toggles in that mode.

- [ ] **Step 4: Guard the server actions**

At the start of `addMenuItem`, `updateMenuItem`, and the availability toggles in `src/app/actions/adminActions.ts`, after the existing admin auth:

```ts
const tenant = await requireTenant();
const pos = await getPosIntegration(tenant.id);
if (pos && pos.status !== 'disabled') {
  return { success: false, error: 'This menu is managed by Petpooja. Edit it in the POS and sync.' };
}
```

Use P2's tenant-admin helper instead of `requireTenant` if that is the established pattern. Import `getPosIntegration` from `@/lib/pos/repository`.

- [ ] **Step 5: Verify in the browser**

Run `npm run dev`, open `http://localhost:3000/<slug>/admin/settings/pos`, and confirm:
- disconnected form shows four fields;
- wrong credentials show a readable error and create no row;
- after a successful connect, the menu page shows the lock notice.

- [ ] **Step 6: Commit**

```powershell
git add src/app/admin/settings/pos/page.tsx src/components/admin/PosSettingsForm.tsx src/app/admin/menu/page.tsx src/app/actions/adminActions.ts
git commit -m "feat(pos): admin connect form and Petpooja-managed menu lock"
```

---

## Task 15: Enforce the vendor boundary with a static gate

**Files:**
- Modify: `scripts/check-tenant-scoping.mjs`

- [ ] **Step 1: Add the POS rule**

In `scripts/check-tenant-scoping.mjs`, add:

```js
const POS_ALLOW = [
  /^src\/lib\/pos\//,
  /^src\/types\/pos\.ts$/,
  /^src\/app\/api\/pos\//,
  /^src\/app\/admin\/settings\/pos\//,
  /^src\/tests\//,
];
const POS_VENDOR_TOKENS = /(save_order|mapped_restaurant_menus|update_order_status|rider_status_update|app_secret|access_token)/;
const POS_TABLE_ACCESS = /from\(['"]pos_(integrations|menu_map|order_map|events)['"]\)/;

function isPosAllowed(relPath) {
  return POS_ALLOW.some((pattern) => pattern.test(relPath));
}
```

In the file-walk loop, for every `src/**/*.{ts,tsx}` file that is not allowed:

```js
const source = readFileSync(absPath, 'utf8');
if (POS_VENDOR_TOKENS.test(source)) {
  failures.push(`${relPath}: Petpooja vendor fields must stay in src/lib/pos or src/app/api/pos`);
}
if (POS_TABLE_ACCESS.test(source)) {
  failures.push(`${relPath}: access pos_* tables through src/lib/pos/repository.ts`);
}
```

Also add `src/` files to the walker if it currently scans only migrations. Do not scan Markdown docs, SQL, or tests.

- [ ] **Step 2: Run the gate**

```powershell
npm run verify:static
```

Expected: PASS on the finished tree. If it flags an existing file, move the vendor code behind `src/lib/pos` rather than widening the allowlist.

- [ ] **Step 3: Commit**

```powershell
git add scripts/check-tenant-scoping.mjs
git commit -m "chore(pos): gate vendor fields to the POS adapter"
```

---

## Task 16: Full A/B and verification coverage

**Files:**
- Extend: `src/tests/integration/pos/*.test.ts`
- Create: `src/tests/integration/pos/isolation.test.ts`

- [ ] **Step 1: Add the explicit isolation test**

`src/tests/integration/pos/isolation.test.ts` seeds A and B with different `restID`s, menus, and orders, then asserts each of these in one suite:

```ts
it('never leaks credentials, menus, mappings, orders, or status across tenants', async () => {
  // A sync, B sync; both have distinct external ids.
  // Assert every pos_* row for A has restaurant_id=A and every B row has B.
  // Push an A order; assert A map and A save_order call only.
  // Send B's callback body to A's path; assert 400 and no A change.
  // Send A's status to A; assert only A's order changes.
});
```

Use explicit `.eq('restaurant_id', ...)` assertions, not counts alone.

- [ ] **Step 2: Prove each VC**

| VC | Test |
|---|---|
| VC-1 connect encrypts creds | `connect.test.ts` |
| VC-2 bad creds/restID rejected | `connect.test.ts` + `client.test.ts` |
| VC-3 menu mirror/mapping | `menuSync.test.ts` |
| VC-4 Push Menu updates | `menuPush` case in `callbacks.test.ts` |
| VC-5 unmapped checkout blocked | `checkout.test.ts` |
| VC-6 `save_order` tenant-correct | `orderPush.test.ts` |
| VC-7 push idempotent | `orderPush.test.ts` |
| VC-8 callback tenant/replay safe | `callbacks.test.ts` |
| VC-9 no-callback manual status | `status.test.ts` + `posActions` test |
| VC-10 stock/store tenant-scoped | `callbacks.test.ts` |
| VC-11 cancel/refund | `client.test.ts` + `orderPush` cancel test |
| VC-12 totals reconcile | `orderPayload.test.ts` |
| VC-13 admin honest/read-only | `PosSettingsForm` render test + browser check |
| VC-14 no secret escape | `credentials.test.ts` + `connect.test.ts` |
| VC-15 A/B isolation | `isolation.test.ts` |
| VC-16 failure handling | `client.test.ts` + `orderPush` retry |
| VC-17 native regression | existing unit suite + `homeMenu` test |
| VC-18 real pilot | runbook, Task 17 |

If any row has no executable assertion, add it before moving on.

- [ ] **Step 3: Run the POS suites**

```powershell
npx vitest run src/tests/unit/pos
npx vitest run --config vitest.integration.config.ts src/tests/integration/pos
```

Expected: all pass. Do not weaken assertions to make a failing test green.

- [ ] **Step 4: Commit**

```powershell
git add src/tests/integration/pos
git commit -m "test(pos): A/B isolation and VC coverage"
```

---

## Task 17: E2E smoke, pilot runbook, and final verification

**Files:**
- Create: `src/tests/e2e/pos-smoke.spec.ts`
- Create: `docs/runbooks/petpooja-pilot.md`
- Modify: `.env.example` (add `APP_ENCRYPTION_KEY` and `NEXT_PUBLIC_APP_URL` if missing)

- [ ] **Step 1: Write the E2E smoke**

Intercept the fixed Petpooja hosts so the test never calls the vendor:

```ts
import { test, expect } from '@playwright/test';

test('POS connect, menu lock, and unmapped checkout block', async ({ page }) => {
  await page.route('**/mapped_restaurant_menus', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      success: '1',
      restaurants: [{ restaurantid: '1001', active: '1' }],
      categories: [{ categoryid: 'c1', categoryname: 'Pizza', active: '1' }],
      items: [{ itemid: 'i1', itemname: 'Margherita', price: '199', item_categoryid: 'c1', active: '1', in_stock: '2', item_tax: 't1' }],
      taxes: [{ taxid: 't1', taxname: 'GST', tax: '5', active: '1' }],
    }),
  }));
  await page.route('**/save_order', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: '1', restID: '1001', clientOrderID: 'e2e-order', orderID: 'POS-E2E-1' }),
  }));

  await page.goto('/pos-e2e/admin/settings/pos');
  await page.getByTestId('pos-rest-id').fill('1001');
  await page.getByLabel('App Key').fill('k');
  await page.getByLabel('App Secret').fill('s');
  await page.getByLabel('Access Token').fill('t');
  await page.getByRole('button', { name: 'Connect Petpooja' }).click();
  await expect(page.getByText(/Connected to outlet/)).toBeVisible();

  await page.goto('/pos-e2e/admin/menu');
  await expect(page.getByText(/managed by Petpooja/)).toBeVisible();
});
```

The spec uses a dedicated tenant with slug `pos-e2e`. Seed it in `beforeAll` with `slug: 'pos-e2e'`, `status: 'active'`, and an admin account that the existing E2E login helper can use; delete the tenant and its POS rows in `afterAll`. If the suite already seeds tenants, use its fixture helper with the same slug.

- [ ] **Step 2: Write the pilot runbook**

`docs/runbooks/petpooja-pilot.md` must contain:

1. **Before:** one real restaurant; Petpooja API access enabled; App Key/Secret/Access Token/restID from Petpooja support; public HTTPS deployment with `APP_ENCRYPTION_KEY`; Razorpay test mode.
2. **Connect:** open `/<slug>/admin/settings/pos`, enter credentials, confirm menu sync count and categories.
3. **Menu check:** compare 10 random items and prices against Petpooja; confirm an unmapped item cannot be added to the cart; confirm a mandatory-add-on item is absent.
4. **Order check:** place one COD order; confirm it appears in Petpooja with the website order ID; confirm status changes reflect back (or use manual status).
5. **Online check:** place one Razorpay test order; confirm no push before payment; confirm one push after capture.
6. **Cancel/stock/store:** cancel a test order; toggle one item out of stock and close the store; confirm the website follows.
7. **Isolation:** connect a second test tenant; confirm its menu/orders/callbacks never touch the first.
8. **Rollback:** disconnect POS; confirm the website stops showing POS items and native menu behavior returns.
9. **Evidence:** record order IDs, POS IDs, timestamps, screenshots, and any callback payloads in the pilot ticket.

- [ ] **Step 3: Run final verification**

```powershell
npm run lint
npm run verify:static
npm run test
npm run build
npm run test:e2e:smoke
```

Expected: all pass. Then run the POS integration suites and the E2E spec with `--workers=1`.

- [ ] **Step 4: Definition of done**

Done only when:
- Every VC-1..VC-18 has a passing executable check (VC-18 is the pilot record).
- `npm run verify:static` proves vendor fields and `pos_*` access are confined to the adapter.
- A real Petpooja outlet has completed the pilot checklist, including one COD, one online-paid, one cancel, one stock change, and one store close.
- Two tenants are connected simultaneously with no cross-tenant row or callback leak.

- [ ] **Step 5: Commit**

```powershell
git add src/tests/e2e/pos-smoke.spec.ts docs/runbooks/petpooja-pilot.md .env.example
git commit -m "test(pos): E2E smoke and pilot runbook"
```

---

## Appendix A: Exact vendor field names

These names must appear only in `src/lib/pos/**`, `src/types/pos.ts`, `src/app/api/pos/**`, and tests:

- Menu: `restaurantid`, `categoryid`, `categoryname`, `itemid`, `itemname`, `item_categoryid`, `in_stock`, `item_tax`, `variationid`, `addongroupid`, `addongroupitems`, `addonitemid`, `taxid`, `taxname`.
- Order: `Restaurant`, `Customer`, `Order`, `OrderItem`, `Tax`, `Discount`, `res_name`, `contact_information`, `restID`, `orderID`, `preorder_date`, `preorder_time`, `service_charge`, `sc_tax_amount`, `delivery_charges`, `dc_tax_percentage`, `dc_tax_amount`, `pc_tax_percentage`, `pc_tax_amount`, `order_type`, `advanced_order`, `payment_type`, `table_no`, `no_of_persons`, `discount_total`, `tax_total`, `discount_type`, `total`, `created_on`, `enable_delivery`, `callback_url`, `gst_liability`, `item_tax`, `item_discount`, `final_price`, `variation_name`, `variation_id`, `AddonItem`, `restaurant_liable_amt`.
- Callback: `status`, `cancel_reason`, `minimum_prep_time`, `minimum_delivery_time`, `rider_name`, `rider_phone_number`, `is_modified`.
- Stock/store: `inStock`, `itemID`, `store_status`, `turn_on_time`, `reason`.
- Credentials: `app_key`, `app_secret`, `access_token`.

No core table, server action, or UI component may use these names. Translate at the adapter boundary.

## Appendix B: Petpooja status map

| Petpooja | Local |
|---|---|
| `-1` | `cancelled` |
| `1`, `2`, `3` | `confirmed` |
| `4` | `out_for_delivery` |
| `5` | `ready` |
| `10` | `delivered` |
| anything else | ignore, record the event |

Callbacks are optional by decision Q10: if Petpooja does not deliver status, the admin uses `setManualOrderStatus`, and the reconcile cron retries pushes.





