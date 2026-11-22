# Per-Dish Ratings Implementation Plan (Spec Part A)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Verified-purchase per-dish ratings: only delivered orders can rate, one rating per ordered dish line, aggregate average shown to customers past a config-driven threshold, and an owner breakdown page.

**Architecture:** New `dish_ratings` table (service-role-only, one row per `(order_id, menu_item_id)`). A new `src/app/actions/ratingActions.ts` owns all reads/writes using `supabaseAdmin`; customer writes verify the `customer_session` and require `order_status = 'delivered'`. The display threshold is a new `app_settings.rating_display_threshold` column (default 3). Customer cards read an aggregate via a public, rate-limited action; the owner page reads a full breakdown via an admin action. No delivery/rider rating is touched — this measures food only.

**Tech Stack:** Supabase Postgres, Next.js Server Actions, TypeScript strict, Tailwind, Vitest + Testing Library.

## Global Constraints

- Server Actions return `{ success, data?, error? }`; every async path wrapped in try/catch.
- All mutations use `supabaseAdmin` (service_role); ownership enforced by session checks, not RLS.
- Idempotent resubmit: `upsert({ onConflict: 'order_id,menu_item_id' })`.
- **No restaurant-specific values** in code/migrations/tests; migrations stay neutral (no UUID literals, no brands). TEMPLATE-DRIFT gate must stay green.
- TypeScript strict — no `any`.
- v1 moderation decision (locked): **stars + optional text, no moderation, no report button** (report button deferred).
- Verification tier: **Tier 1** after each task; **Tier 2** (`npm run build`) once at the end.

**Migration naming:** `YYYYMMDDHHMMSS_name.sql`, appended after the latest migration `20261017000000`. Two new files below.

---

### Task 1: `dish_ratings` table migration

**Files:**
- Create: `supabase/migrations/20261018000000_create_dish_ratings.sql`
- Modify: `scripts/apply_migrations.mjs` (append to the `files` array)
- Test: `src/tests/unit/migrations/dishRatings.test.ts` (new)

**Interfaces:**
- Produces: table `public.dish_ratings(id, order_id, menu_item_id, rating, comment, created_at)` with unique `(order_id, menu_item_id)`.

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/migrations/dishRatings.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const sql = readFileSync(
  join(process.cwd(), 'supabase/migrations/20261018000000_create_dish_ratings.sql'),
  'utf8'
);

describe('20261018000000_create_dish_ratings', () => {
  it('creates the table with rating + comment columns', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.dish_ratings/);
    expect(sql).toMatch(/rating INTEGER NOT NULL CHECK \(rating BETWEEN 1 AND 5\)/);
    expect(sql).toMatch(/comment TEXT/);
  });

  it('enforces one rating per ordered dish line', () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS idx_dish_ratings_order_item[\s\S]*\(order_id, menu_item_id\)/);
  });

  it('links order (cascade) and dish (set null) with service-role-only RLS', () => {
    expect(sql).toMatch(/order_id UUID NOT NULL REFERENCES public\.orders\(id\) ON DELETE CASCADE/);
    expect(sql).toMatch(/menu_item_id UUID REFERENCES public\.menu_items\(id\) ON DELETE SET NULL/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/TO service_role/);
  });

  it('is restaurant-neutral', () => {
    expect(sql).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sql).not.toMatch(/Gaya|go4bite|919876543210|98765 43210/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/migrations/dishRatings.test.ts`
Expected: FAIL — file not found.

- [ ] **Step 3: Write the migration**

Create `supabase/migrations/20261018000000_create_dish_ratings.sql`:

```sql
-- Per-dish ratings, verified purchases only (Spec Part A).
-- Restaurant-neutral: no seeds, no brand data. Service-role-only.
CREATE TABLE IF NOT EXISTS public.dish_ratings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  menu_item_id UUID REFERENCES public.menu_items(id) ON DELETE SET NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One rating per ordered dish line per order (idempotent resubmit target).
CREATE UNIQUE INDEX IF NOT EXISTS idx_dish_ratings_order_item
  ON public.dish_ratings(order_id, menu_item_id);

CREATE INDEX IF NOT EXISTS idx_dish_ratings_menu_item
  ON public.dish_ratings(menu_item_id);

ALTER TABLE public.dish_ratings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role manages dish_ratings" ON public.dish_ratings;
CREATE POLICY "Service role manages dish_ratings" ON public.dish_ratings
  FOR ALL TO service_role USING (true) WITH CHECK (true);
```

- [ ] **Step 4: Register the migration, then run tests to verify they pass**

Append to the `files` array in `scripts/apply_migrations.mjs` (after the `20261017000000_restaurant_profile_billing_settings.sql` entry, keeping chronological order):

```js
  'supabase/migrations/20261018000000_create_dish_ratings.sql',
```

`src/tests/unit/migrations/runnerCoverage.test.ts` fails unless every migration `>= 20260914000000` is listed in the runner, in sorted order.

Run: `npx vitest run src/tests/unit/migrations/dishRatings.test.ts src/tests/unit/migrations/runnerCoverage.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261018000000_create_dish_ratings.sql scripts/apply_migrations.mjs src/tests/unit/migrations/dishRatings.test.ts
git commit -m "feat(ratings): dish_ratings table migration"
```

---

### Task 2: Rating display threshold config + generated types

**Files:**
- Create: `supabase/migrations/20261018000100_add_rating_threshold.sql`
- Modify: `scripts/apply_migrations.mjs` (append to the `files` array)
- Modify: `src/types/database.types.ts:124-149` (app_settings)
- Test: `src/tests/unit/migrations/ratingThreshold.test.ts` (new)

**Interfaces:**
- Produces: `app_settings.rating_display_threshold: number` (default 3).

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/migrations/ratingThreshold.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const sql = readFileSync(
  join(process.cwd(), 'supabase/migrations/20261018000100_add_rating_threshold.sql'),
  'utf8'
);

describe('20261018000100_add_rating_threshold', () => {
  it('adds a non-null integer column defaulting to 3', () => {
    expect(sql).toMatch(/ALTER TABLE public\.app_settings/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS rating_display_threshold INTEGER NOT NULL DEFAULT 3/);
  });
  it('is restaurant-neutral', () => {
    expect(sql).not.toMatch(/Gaya|go4bite|919876543210|98765 43210/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/migrations/ratingThreshold.test.ts`
Expected: FAIL — file not found.

- [ ] **Step 3: Write the migration and update types**

Create `supabase/migrations/20261018000100_add_rating_threshold.sql`:

```sql
-- Minimum rating count before a dish average is shown to customers (Spec Part A).
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS rating_display_threshold INTEGER NOT NULL DEFAULT 3;
```

In `src/types/database.types.ts`, add `rating_display_threshold: number` to the `app_settings` `Row`, `Insert` (`rating_display_threshold?: number`), and `Update` (`rating_display_threshold?: number`) blocks (lines 124-149), keeping alphabetical-ish ordering.

- [ ] **Step 4: Register the migration, then run tests to verify they pass**

Append to the `files` array in `scripts/apply_migrations.mjs` (after the `20261018000000_create_dish_ratings.sql` entry just added, keeping chronological order):

```js
  'supabase/migrations/20261018000100_add_rating_threshold.sql',
```

Run: `npx vitest run src/tests/unit/migrations/ratingThreshold.test.ts src/tests/unit/migrations/runnerCoverage.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261018000100_add_rating_threshold.sql scripts/apply_migrations.mjs src/types/database.types.ts src/tests/unit/migrations/ratingThreshold.test.ts
git commit -m "feat(ratings): configurable rating display threshold"
```

---

### Task 3: Rating types + submit action

**Files:**
- Create: `src/types/ratings.ts`
- Create: `src/app/actions/ratingActions.ts`
- Test: `src/tests/unit/actions/submitDishRatings.test.ts` (new)

**Interfaces:**
- Produces:
  - `type DishRatingInput = { menuItemId: string; rating: number; comment?: string }`
  - `type DishRatingSummary = { average: number; count: number }`
  - `type DishRatingsMap = Record<string, DishRatingSummary>`
  - `type DishRatingRecent = { rating: number; comment: string | null; created_at: string }`
  - `type DishRatingBreakdownRow = { menuItemId: string; menuItemName: string | null; average: number; count: number; recent: DishRatingRecent[] }`
  - `submitDishRatings(orderId: string, ratings: DishRatingInput[]): Promise<{ success: boolean; error?: string }>`

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/actions/submitDishRatings.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const single = vi.fn();
  const eq = vi.fn(() => ({ single }));
  const select = vi.fn(() => ({ eq, single }));
  const upsert = vi.fn().mockResolvedValue({ error: null });
  const from = vi.fn(() => ({ select, upsert }));
  return { from, select, eq, single, upsert };
});
const auth = vi.hoisted(() => ({ verifyCustomerSession: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: auth.verifyCustomerSession,
  verifyAdminSession: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));

import { submitDishRatings } from '@/app/actions/ratingActions';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_ID = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.upsert.mockResolvedValue({ error: null });
  auth.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '99999', orderIds: [ORDER_ID] } });
  mocks.single.mockResolvedValue({ data: { id: ORDER_ID, order_status: 'delivered', customer_phone: '99999' }, error: null });
});

describe('submitDishRatings', () => {
  it('upserts ratings for a delivered order owned by the session', async () => {
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5, comment: 'Great' }]);
    expect(res.success).toBe(true);
    const [rows, opts] = mocks.upsert.mock.calls[0];
    expect(rows[0]).toMatchObject({ order_id: ORDER_ID, menu_item_id: ITEM_ID, rating: 5, comment: 'Great' });
    expect(opts).toEqual({ onConflict: 'order_id,menu_item_id' });
  });

  it('rejects when the order is not delivered', async () => {
    mocks.single.mockResolvedValue({ data: { id: ORDER_ID, order_status: 'out_for_delivery', customer_phone: '99999' }, error: null });
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);
    expect(res.success).toBe(false);
  });

  it('rejects when the session does not own the order', async () => {
    auth.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '11111', orderIds: [ORDER_ID] } });
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);
    expect(res.success).toBe(false);
  });

  it('rejects out-of-range stars', async () => {
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 6 }]);
    expect(res.success).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/actions/submitDishRatings.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement types + action**

Create `src/types/ratings.ts`:

```ts
export interface DishRatingInput {
  menuItemId: string;
  rating: number;
  comment?: string;
}

export interface DishRatingSummary {
  average: number;
  count: number;
}

export type DishRatingsMap = Record<string, DishRatingSummary>;

export interface DishRatingRecent {
  rating: number;
  comment: string | null;
  created_at: string;
}

export interface DishRatingBreakdownRow {
  menuItemId: string;
  menuItemName: string | null;
  average: number;
  count: number;
  recent: DishRatingRecent[];
}
```

Create `src/app/actions/ratingActions.ts`:

```ts
'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyCustomerSession } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import { logger } from '@/lib/logger';
import { isValidUUID } from '@/lib/validation';
import type { DishRatingInput } from '@/types/ratings';

export async function submitDishRatings(
  orderId: string,
  ratings: DishRatingInput[]
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order.' };
    if (!Array.isArray(ratings) || ratings.length === 0) {
      return { success: false, error: 'No ratings submitted.' };
    }
    for (const r of ratings) {
      if (!r || !isValidUUID(r.menuItemId)) return { success: false, error: 'Invalid dish.' };
      if (!Number.isInteger(r.rating) || r.rating < 1 || r.rating > 5) {
        return { success: false, error: 'Rating must be between 1 and 5 stars.' };
      }
      if (r.comment != null && (typeof r.comment !== 'string' || r.comment.length > 500)) {
        return { success: false, error: 'Comment must be 500 characters or fewer.' };
      }
    }

    const auth = await verifyCustomerSession();
    if (!auth.success || !auth.session) {
      return { success: false, error: 'Not authorized to rate this order.' };
    }

    const { data: order, error: orderError } = await supabaseAdmin
      .from('orders')
      .select('id, order_status, customer_phone')
      .eq('id', orderId)
      .single();

    if (orderError || !order) return { success: false, error: 'Order not found.' };
    if (order.customer_phone !== auth.session.phone || !(auth.session.orderIds ?? []).includes(orderId)) {
      return { success: false, error: 'Not authorized to rate this order.' };
    }
    if (order.order_status !== 'delivered') {
      return { success: false, error: 'You can rate dishes only after delivery.' };
    }

    const rows = ratings.map((r) => ({
      order_id: orderId,
      menu_item_id: r.menuItemId,
      rating: r.rating,
      comment: r.comment && r.comment.trim() ? r.comment.trim() : null,
    }));

    const { error } = await supabaseAdmin
      .from('dish_ratings')
      .upsert(rows, { onConflict: 'order_id,menu_item_id' });

    if (error) {
      logger.error('[submitDishRatings] upsert failed:', error);
      return { success: false, error: 'Could not save your rating.' };
    }

    revalidatePath(`/track/order/${orderId}`);
    return { success: true };
  } catch (err) {
    logger.error('[submitDishRatings] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/actions/submitDishRatings.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/types/ratings.ts src/app/actions/ratingActions.ts src/tests/unit/actions/submitDishRatings.test.ts
git commit -m "feat(ratings): submitDishRatings action with ownership + delivered guard"
```

---

### Task 4: Read actions (customer summary, order prefill, admin breakdown)

**Files:**
- Modify: `src/app/actions/ratingActions.ts`
- Test: `src/tests/unit/actions/dishRatingReads.test.ts` (new)

**Interfaces:**
- Produces:
  - `getOrderRatings(orderId: string): Promise<{ success: boolean; data?: DishRatingInput[]; error?: string }>`
  - `getDishRatingSummary(): Promise<{ success: boolean; data?: { threshold: number; ratings: DishRatingsMap }; error?: string }>`
  - `getDishRatingBreakdown(): Promise<{ success: boolean; data?: DishRatingBreakdownRow[]; error?: string }>`

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/actions/dishRatingReads.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  // Chain supports .select().eq().single() and .select().eq() (list)
  const single = vi.fn();
  const eq = vi.fn();
  const select = vi.fn();
  const from = vi.fn();
  return { from, select, eq, single };
});
const auth = vi.hoisted(() => ({ verifyCustomerSession: vi.fn(), verifyAdminSession: vi.fn() }));
const rl = vi.hoisted(() => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: auth.verifyCustomerSession,
  verifyAdminSession: auth.verifyAdminSession,
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: rl.rateLimit }));
vi.mock('next/headers', () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));

import { getDishRatingSummary, getDishRatingBreakdown } from '@/app/actions/ratingActions';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getDishRatingSummary', () => {
  it('only returns dishes at/above the threshold, averaged', async () => {
    // app_settings read -> threshold 3 ; dish_ratings read -> 4 rows across 2 dishes
    mocks.from.mockImplementation((table: string) => {
      if (table === 'app_settings') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rating_display_threshold: 3 }, error: null }) }) }) };
      }
      return {
        select: () => ({
          // getDishRatingSummary awaits `.select(...)` directly
          then: (resolve: (v: unknown) => void) => resolve({
            data: [
              { menu_item_id: 'a', rating: 4 },
              { menu_item_id: 'a', rating: 5 },
              { menu_item_id: 'a', rating: 3 },
              { menu_item_id: 'b', rating: 5 },
            ],
            error: null,
          }),
        }),
      };
    });

    const res = await getDishRatingSummary();
    expect(res.success).toBe(true);
    expect(res.data?.threshold).toBe(3);
    expect(res.data?.ratings['a']).toEqual({ average: 4, count: 3 });
    expect(res.data?.ratings['b']).toBeUndefined(); // below threshold
  });
});

describe('getDishRatingBreakdown', () => {
  it('requires an admin session', async () => {
    auth.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const res = await getDishRatingBreakdown();
    expect(res.success).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/actions/dishRatingReads.test.ts`
Expected: FAIL — exports missing.

- [ ] **Step 3: Implement the reads**

Append to `src/app/actions/ratingActions.ts` (add imports: `verifyAdminSession`, `headers`, `getClientIp`, `rateLimit`, and the extra types):

```ts
import { verifyAdminSession } from '@/lib/auth';
import { headers } from 'next/headers';
import { getClientIp } from '@/lib/clientIp';
import { rateLimit } from '@/lib/rateLimit';
import type {
  DishRatingInput, DishRatingsMap, DishRatingBreakdownRow, DishRatingRecent,
} from '@/types/ratings';

const DEFAULT_RATING_THRESHOLD = 3;

export async function getOrderRatings(
  orderId: string
): Promise<{ success: boolean; data?: DishRatingInput[]; error?: string }> {
  try {
    if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order.' };
    const auth = await verifyCustomerSession();
    if (!auth.success || !auth.session) return { success: false, error: 'Unauthorized' };

    const { data: order } = await supabaseAdmin
      .from('orders').select('id, customer_phone').eq('id', orderId).single();
    if (!order || order.customer_phone !== auth.session.phone || !(auth.session.orderIds ?? []).includes(orderId)) {
      return { success: false, error: 'Unauthorized' };
    }

    const { data, error } = await supabaseAdmin
      .from('dish_ratings').select('menu_item_id, rating, comment').eq('order_id', orderId);
    if (error) return { success: false, error: error.message };

    const mapped: DishRatingInput[] = (data ?? [])
      .filter((r) => r.menu_item_id)
      .map((r) => ({ menuItemId: r.menu_item_id as string, rating: r.rating, comment: r.comment ?? undefined }));
    return { success: true, data: mapped };
  } catch (err) {
    logger.error('[getOrderRatings] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

export async function getDishRatingSummary(): Promise<{
  success: boolean; data?: { threshold: number; ratings: DishRatingsMap }; error?: string;
}> {
  try {
    const ip = getClientIp(await headers());
    if (!rateLimit(`dish_ratings_${ip}`, 30).allowed) {
      return { success: false, error: 'Too many requests — slow down.' };
    }

    const { data: settings } = await supabaseAdmin
      .from('app_settings').select('rating_display_threshold').eq('id', 'global').single();
    const threshold = Number(settings?.rating_display_threshold ?? DEFAULT_RATING_THRESHOLD);

    const { data, error } = await supabaseAdmin.from('dish_ratings').select('menu_item_id, rating');
    if (error) return { success: false, error: error.message };

    const agg = new Map<string, { sum: number; count: number }>();
    for (const r of data ?? []) {
      if (!r.menu_item_id) continue;
      const cur = agg.get(r.menu_item_id) ?? { sum: 0, count: 0 };
      cur.sum += r.rating;
      cur.count += 1;
      agg.set(r.menu_item_id, cur);
    }

    const ratings: DishRatingsMap = {};
    for (const [menuItemId, v] of agg) {
      if (v.count < threshold) continue;
      ratings[menuItemId] = { average: Math.round((v.sum / v.count) * 10) / 10, count: v.count };
    }
    return { success: true, data: { threshold, ratings } };
  } catch (err) {
    logger.error('[getDishRatingSummary] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

export async function getDishRatingBreakdown(): Promise<{
  success: boolean; data?: DishRatingBreakdownRow[]; error?: string;
}> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error };

    const { data, error } = await supabaseAdmin
      .from('dish_ratings').select('menu_item_id, rating, comment, created_at');
    if (error) return { success: false, error: error.message };

    const { data: items } = await supabaseAdmin.from('menu_items').select('id, name');
    const nameMap = new Map((items ?? []).map((i) => [i.id, i.name]));

    const groups = new Map<string, { sum: number; count: number; recent: DishRatingRecent[] }>();
    for (const r of data ?? []) {
      const key = r.menu_item_id ?? '';
      const g = groups.get(key) ?? { sum: 0, count: 0, recent: [] };
      g.sum += r.rating;
      g.count += 1;
      g.recent.push({ rating: r.rating, comment: r.comment, created_at: r.created_at });
      groups.set(key, g);
    }

    const rows: DishRatingBreakdownRow[] = [];
    for (const [menuItemId, g] of groups) {
      g.recent.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      rows.push({
        menuItemId,
        menuItemName: menuItemId ? (nameMap.get(menuItemId) ?? null) : null,
        average: Math.round((g.sum / g.count) * 10) / 10,
        count: g.count,
        recent: g.recent.slice(0, 3),
      });
    }
    rows.sort((a, b) => b.count - a.count);
    return { success: true, data: rows };
  } catch (err) {
    logger.error('[getDishRatingBreakdown] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/actions/dishRatingReads.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/ratingActions.ts src/tests/unit/actions/dishRatingReads.test.ts
git commit -m "feat(ratings): summary, prefill, and admin breakdown reads"
```

---

### Task 5: Threshold in `updateAppSettings`

**Files:**
- Modify: `src/app/actions/settingsActions.ts:36-47`
- Test: `src/tests/unit/actions/settingsActions.test.ts` (append)

**Interfaces:**
- Produces: `updateAppSettings({ max_delivery_radius?, delivery_enabled?, rating_display_threshold? })`.

- [ ] **Step 1: Write the failing test**

Append to `src/tests/unit/actions/settingsActions.test.ts` (reuse its existing mock harness):

```ts
it('rejects an out-of-range rating_display_threshold', async () => {
  const res = await updateAppSettings({ rating_display_threshold: 0 });
  expect(res.success).toBe(false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/actions/settingsActions.test.ts`
Expected: FAIL — threshold `0` is currently ignored and the update reports success.

- [ ] **Step 3: Implement**

In `src/app/actions/settingsActions.ts`, extend the `updates` param type with `rating_display_threshold?: number;` and add a validation branch after the `max_delivery_radius` block (line 47):

```ts
  if (updates.rating_display_threshold !== undefined) {
    if (
      !Number.isInteger(updates.rating_display_threshold) ||
      updates.rating_display_threshold < 1 ||
      updates.rating_display_threshold > 50
    ) {
      return { success: false, error: 'Rating threshold must be a whole number between 1 and 50.' };
    }
  }
```

The existing `.update({ ...updates, updated_at })` already persists the new field.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/actions/settingsActions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/settingsActions.ts src/tests/unit/actions/settingsActions.test.ts
git commit -m "feat(ratings): allow updating rating_display_threshold"
```

---

### Task 6: Customer rating prompt on the order page

**Files:**
- Create: `src/components/DishRatingPrompt.tsx`
- Modify: `src/app/track/order/[id]/page.tsx:6-12,261-268`
- Test: `src/tests/unit/components/DishRatingPrompt.test.tsx` (new)

**Interfaces:**
- Consumes: `submitDishRatings`, `getOrderRatings`.
- Produces: `DishRatingPrompt` props `{ orderId: string; items: { id: string; name: string }[] }`.

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/components/DishRatingPrompt.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getOrderRatings: vi.fn().mockResolvedValue({ success: true, data: [] }),
  submitDishRatings: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('@/app/actions/ratingActions', () => mocks);

import DishRatingPrompt from '@/components/DishRatingPrompt';

const ITEM = '22222222-2222-4222-8222-222222222222';

beforeEach(() => vi.clearAllMocks());

describe('DishRatingPrompt', () => {
  it('submits the selected star rating for a dish', async () => {
    render(<DishRatingPrompt orderId="o1" items={[{ id: ITEM, name: 'Paneer Tikka' }]} />);
    fireEvent.click(await screen.findByRole('button', { name: /rate paneer tikka 4 stars/i }));
    fireEvent.click(screen.getByRole('button', { name: /submit rating/i }));
    await waitFor(() =>
      expect(mocks.submitDishRatings).toHaveBeenCalledWith('o1', [
        { menuItemId: ITEM, rating: 4, comment: undefined },
      ])
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/components/DishRatingPrompt.test.tsx`
Expected: FAIL — component not found.

- [ ] **Step 3: Implement the component**

Create `src/components/DishRatingPrompt.tsx`:

```tsx
'use client';

import { useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import { submitDishRatings, getOrderRatings } from '@/app/actions/ratingActions';

interface DishRatingPromptProps {
  orderId: string;
  items: { id: string; name: string }[];
}

export default function DishRatingPrompt({ orderId, items }: DishRatingPromptProps) {
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getOrderRatings(orderId).then((res) => {
      if (cancelled || !res.success || !res.data) return;
      const r: Record<string, number> = {};
      const c: Record<string, string> = {};
      for (const row of res.data) {
        r[row.menuItemId] = row.rating;
        if (row.comment) c[row.menuItemId] = row.comment;
      }
      setRatings(r);
      setComments(c);
      if (res.data.length > 0) setDone(true);
    });
    return () => { cancelled = true; };
  }, [orderId]);

  if (items.length === 0) return null;

  const handleSubmit = async () => {
    const payload = items
      .filter((i) => ratings[i.id] >= 1)
      .map((i) => ({ menuItemId: i.id, rating: ratings[i.id], comment: comments[i.id]?.trim() || undefined }));
    if (payload.length === 0) {
      setError('Tap stars for at least one dish.');
      return;
    }
    setSubmitting(true);
    setError(null);
    const res = await submitDishRatings(orderId, payload);
    setSubmitting(false);
    if (res.success) setDone(true);
    else setError(res.error ?? 'Could not save your rating.');
  };

  return (
    <div className="mt-6 bg-white p-5 sm:p-8 rounded-bento shadow-xl shadow-gray-200 border border-gray-100" data-testid="dish-rating-prompt">
      <h3 className="font-heading text-xl font-bold text-gray-900 mb-1">Rate your dishes</h3>
      <p className="text-sm text-gray-400 mb-6">How was the food? Your feedback helps others.</p>

      {done ? (
        <p className="text-emerald-600 font-bold">Thanks for rating!</p>
      ) : (
        <>
          <div className="space-y-6">
            {items.map((item) => (
              <div key={item.id}>
                <p className="font-bold text-gray-900 mb-2">{item.name}</p>
                <div className="flex items-center gap-1 mb-2">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      aria-label={`Rate ${item.name} ${n} stars`}
                      onClick={() => setRatings((prev) => ({ ...prev, [item.id]: n }))}
                      className="p-1"
                    >
                      <Star size={24} className={ratings[item.id] >= n ? 'fill-amber-400 text-amber-400' : 'text-gray-300'} />
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  maxLength={200}
                  placeholder="Add a short note (optional)"
                  value={comments[item.id] ?? ''}
                  onChange={(e) => setComments((prev) => ({ ...prev, [item.id]: e.target.value }))}
                  aria-label={`Comment for ${item.name}`}
                  className="w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
                />
              </div>
            ))}
          </div>

          {error && <p className="mt-4 text-sm text-red-500 font-bold">{error}</p>}

          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            aria-label="Submit rating"
            className="mt-6 rounded-store-pill bg-primary px-6 py-3 text-sm font-bold text-white disabled:opacity-50"
          >
            {submitting ? 'Saving…' : 'Submit rating'}
          </button>
        </>
      )}
    </div>
  );
}
```

- [ ] **Step 4: Wire into the order page**

In `src/app/track/order/[id]/page.tsx`:
1. Import: `import DishRatingPrompt from '@/components/DishRatingPrompt';`
2. After the "Delivery Note" block (ends line 267), still inside `<TrackerSheet>`:
```tsx
          {order.order_status === 'delivered' && (
            <DishRatingPrompt
              orderId={order.id}
              items={order.items
                .filter((i): i is typeof i & { id: string } => typeof i.id === 'string')
                .map((i) => ({ id: i.id, name: i.name }))}
            />
          )}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/components/DishRatingPrompt.test.tsx`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/components/DishRatingPrompt.tsx src/app/track/order/[id]/page.tsx src/tests/unit/components/DishRatingPrompt.test.tsx
git commit -m "feat(ratings): post-delivery dish rating prompt"
```

---

### Task 7: Aggregate stars on customer dish cards

**Files:**
- Create: `src/hooks/useDishRatings.ts`
- Modify: `src/components/MenuItemCard.tsx:1-17,72-76`
- Modify: `src/components/MenuView.tsx:1-49`
- Modify: `src/components/HomeFeed.tsx`
- Modify: `src/app/page.tsx:3-81`
- Test: `src/components/MenuItemCard.test.tsx` (append)

**Interfaces:**
- Produces: `useDishRatings(): DishRatingsMap`; `MenuItemCard` new optional prop `rating?: DishRatingSummary`.
- Produces: `MenuView`/`HomeFeed` new prop `ratings?: DishRatingsMap`.

- [ ] **Step 1: Write the failing test**

Append to `src/components/MenuItemCard.test.tsx`:

```tsx
  it('shows the aggregate rating badge when a summary is provided', () => {
    render(
      <MenuItemCard item={mockItem} quantity={0} onAdd={() => {}} onRemove={() => {}} rating={{ average: 4.5, count: 12 }} />
    );
    expect(screen.getByTestId('dish-rating')).toHaveTextContent('4.5 (12)');
  });

  it('omits the rating badge when no summary is provided', () => {
    render(<MenuItemCard item={mockItem} quantity={0} onAdd={() => {}} onRemove={() => {}} />);
    expect(screen.queryByTestId('dish-rating')).not.toBeInTheDocument();
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/MenuItemCard.test.tsx`
Expected: FAIL — `rating` prop not supported.

- [ ] **Step 3: Implement**

Create `src/hooks/useDishRatings.ts`:

```ts
'use client';

import { useEffect, useState } from 'react';
import { getDishRatingSummary } from '@/app/actions/ratingActions';
import type { DishRatingsMap } from '@/types/ratings';

export function useDishRatings(): DishRatingsMap {
  const [ratings, setRatings] = useState<DishRatingsMap>({});
  useEffect(() => {
    let cancelled = false;
    getDishRatingSummary().then((res) => {
      if (!cancelled && res.success && res.data) setRatings(res.data.ratings);
    });
    return () => { cancelled = true; };
  }, []);
  return ratings;
}
```

In `MenuItemCard.tsx`:
1. Add `Star` to the `lucide-react` import; import `DishRatingSummary` from `@/types/ratings`.
2. Extend props:
```ts
interface MenuItemCardProps {
  item: MenuItem;
  quantity: number;
  onAdd: () => void;
  onRemove: () => void;
  rating?: DishRatingSummary;
}
```
and destructure `rating`.
3. In the price row (inside the `flex flex-wrap items-center gap-3` div, after the price span at line 76):
```tsx
          {rating && (
            <span data-testid="dish-rating" className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-600">
              <Star size={12} className="fill-amber-500 text-amber-500" aria-hidden="true" />
              {rating.average.toFixed(1)} ({rating.count})
            </span>
          )}
```

In `MenuView.tsx`: import `DishRatingsMap`; add `ratings?: DishRatingsMap` to props; pass `rating={ratings?.[item.id]}` to `MenuItemCard`.

In `HomeFeed.tsx`: same — add `ratings?: DishRatingsMap` prop and pass `rating={ratings?.[item.id]}`.

In `src/app/page.tsx`: `import { useDishRatings } from '@/hooks/useDishRatings';`, add `const dishRatings = useDishRatings();`, and pass `ratings={dishRatings}` to both `<HomeFeed>` and `<MenuView>`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/components/MenuItemCard.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/hooks/useDishRatings.ts src/components/MenuItemCard.tsx src/components/MenuView.tsx src/components/HomeFeed.tsx src/app/page.tsx src/components/MenuItemCard.test.tsx
git commit -m "feat(ratings): show aggregate dish rating on customer cards"
```

---

### Task 8: Owner ratings breakdown page + nav

**Files:**
- Create: `src/components/admin/DishRatingsPanel.tsx`
- Create: `src/app/admin/ratings/page.tsx`
- Modify: `src/app/admin/layout.tsx:357-365` (nav array; add `Star` import if missing)
- Test: `src/tests/unit/components/DishRatingsPanel.test.tsx` (new)

**Interfaces:**
- Consumes: `getDishRatingBreakdown()`; `updateAppSettings({ rating_display_threshold })`.
- Produces: `DishRatingsPanel` props `{ rows: DishRatingBreakdownRow[]; threshold: number }`.

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/components/DishRatingsPanel.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/app/actions/settingsActions', () => ({ updateAppSettings: vi.fn() }));
vi.mock('@/components/ui/ToastProvider', () => ({ useToast: () => ({ push: vi.fn() }) }));

import DishRatingsPanel from '@/components/admin/DishRatingsPanel';

describe('DishRatingsPanel', () => {
  it('renders per-dish average, count, and recent comment', () => {
    render(
      <DishRatingsPanel
        threshold={3}
        rows={[{
          menuItemId: 'a', menuItemName: 'Paneer Tikka', average: 4.5, count: 12,
          recent: [{ rating: 5, comment: 'Delicious', created_at: '2026-05-01T10:00:00Z' }],
        }]}
      />
    );
    expect(screen.getByText('Paneer Tikka')).toBeInTheDocument();
    expect(screen.getByText(/4\.5/)).toBeInTheDocument();
    expect(screen.getByText(/Delicious/)).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/components/DishRatingsPanel.test.tsx`
Expected: FAIL — component not found.

- [ ] **Step 3: Implement the panel, page, and nav**

Create `src/components/admin/DishRatingsPanel.tsx`:

```tsx
'use client';

import { useState } from 'react';
import { Star } from 'lucide-react';
import { useToast } from '@/components/ui/ToastProvider';
import { updateAppSettings } from '@/app/actions/settingsActions';
import type { DishRatingBreakdownRow } from '@/types/ratings';

interface DishRatingsPanelProps {
  rows: DishRatingBreakdownRow[];
  threshold: number;
}

export default function DishRatingsPanel({ rows, threshold }: DishRatingsPanelProps) {
  const { push } = useToast();
  const [value, setValue] = useState(String(threshold));
  const [saving, setSaving] = useState(false);

  const saveThreshold = async () => {
    setSaving(true);
    const res = await updateAppSettings({ rating_display_threshold: Number(value) });
    setSaving(false);
    if (res.success) push('Threshold saved.', 'success');
    else push(res.error ?? 'Failed to save threshold', 'error');
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-gray-100 bg-white p-6">
        <h2 className="text-sm font-black uppercase tracking-widest text-gray-500">Display Threshold</h2>
        <p className="mt-1 text-xs text-gray-500">Minimum ratings before a dish average is shown to customers.</p>
        <div className="mt-3 flex items-center gap-2">
          <input
            aria-label="Rating display threshold"
            type="number"
            min={1}
            max={50}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="w-24 rounded-xl border border-gray-200 px-3 py-2 text-sm"
          />
          <button
            type="button"
            onClick={saveThreshold}
            disabled={saving}
            className="rounded-xl bg-blue-500 px-5 py-2 text-[10px] font-black uppercase tracking-widest text-white hover:bg-blue-600 disabled:opacity-50"
          >
            Save
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-gray-100 bg-white p-6">
        <h2 className="text-sm font-black uppercase tracking-widest text-gray-500">Dish Ratings</h2>
        {rows.length === 0 ? (
          <p className="mt-4 text-sm text-gray-400">No ratings yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-gray-50">
            {rows.map((row) => (
              <li key={row.menuItemId} className="py-4">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-gray-900">{row.menuItemName ?? 'Deleted dish'}</span>
                  <span className="inline-flex items-center gap-1 text-sm font-bold text-amber-600">
                    <Star size={14} className="fill-amber-500 text-amber-500" />
                    {row.average.toFixed(1)} ({row.count})
                  </span>
                </div>
                {row.recent.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {row.recent.map((r, i) => (
                      <li key={i} className="text-xs text-gray-500">
                        {r.rating}★ {r.comment ? `“${r.comment}”` : <em>no comment</em>}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
```

Create `src/app/admin/ratings/page.tsx`:

```tsx
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { getDishRatingBreakdown } from '@/app/actions/ratingActions';
import DishRatingsPanel from '@/components/admin/DishRatingsPanel';

export const dynamic = 'force-dynamic';

export default async function AdminRatingsPage() {
  const auth = await verifyAdminSession();
  if (!auth.success) {
    return (
      <div className="p-8 bg-red-50 text-red-500 rounded-2xl border border-red-100">
        <h2 className="font-bold mb-2">Access Denied</h2>
        <p>You must be logged in as an admin to view this page.</p>
      </div>
    );
  }

  const breakdown = await getDishRatingBreakdown();
  const { data: settings } = await supabaseAdmin
    .from('app_settings')
    .select('rating_display_threshold')
    .eq('id', 'global')
    .single();
  const threshold = Number(settings?.rating_display_threshold ?? 3);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-heading text-3xl font-bold tracking-tight text-slate-900">Dish Ratings</h1>
        <p className="text-slate-500 font-medium tracking-wide">See how each dish is rated by customers.</p>
      </div>
      <DishRatingsPanel rows={breakdown.success ? breakdown.data ?? [] : []} threshold={threshold} />
    </div>
  );
}
```

In `src/app/admin/layout.tsx`, add to the nav array (line 357-365) after `'Menu Editor'`:
```ts
    { name: 'Ratings', icon: Star, href: '/admin/ratings' },
```
and add `Star` to the `lucide-react` import if it is not already imported.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/components/DishRatingsPanel.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/admin/DishRatingsPanel.tsx src/app/admin/ratings/page.tsx src/app/admin/layout.tsx src/tests/unit/components/DishRatingsPanel.test.tsx
git commit -m "feat(ratings): owner breakdown page and nav"
```

---

## Self-Review

**Spec coverage (Part A):**
- "Only delivered orders can be rated" → `submitDishRatings` `order_status === 'delivered'` guard (Task 3, tested). ✅
- "Rate only what was ordered" → prompt builds from `order.items` (Task 6). ✅
- "One rating per order item, uniqueness enforced, idempotent resubmit" → unique index + `upsert` `onConflict` (Tasks 1, 3). ✅
- "Aggregate average per dish only past a config-driven threshold; badge" → `rating_display_threshold` + `getDishRatingSummary` + card badge (Tasks 2, 4, 7). ✅
- "Owner display: per-dish average + count + recent text" → `getDishRatingBreakdown` + `/admin/ratings` (Tasks 4, 8). ✅
- "Measures food only, separate from delivery/rider rating" → no rider/order rating touched. ✅
- "Server validates order ownership + delivered status" → Task 3. ✅
- Edge cases: multiple quantity → one line (UI keys by `menuItemId`) ✅; deleted/renamed dish → `ON DELETE SET NULL` + `menuItemName ?? 'Deleted dish'` ✅; v1 stars + optional text, no moderation ✅.

**Type consistency:** `DishRatingInput`/`DishRatingsMap`/`DishRatingBreakdownRow` (Tasks 3-4) are reused verbatim by Tasks 6-8. `getDishRatingSummary` return shape (`{ threshold, ratings }`) matches `useDishRatings` (Task 7). `updateAppSettings.rating_display_threshold` (Task 5) matches the panel call (Task 8). All action names match their mocks.

**Note on migration tests:** the `dish_ratings` unique index is on `(order_id, menu_item_id)`; because `menu_item_id` is nullable, rows for a deleted dish (NULL) are not de-duplicated by the index — acceptable v1 edge case (matches the `ON DELETE SET NULL` survival requirement).

---

## Verification Criteria (for a `/goal` session)

Success is **behavioral**, not build-green. Each row is a business rule from Spec Part A and the test that proves it. A `/goal` session is done only when every row passes.

| # | Business rule (spec) | Proving test | Command |
|---|----------------------|--------------|---------|
| A1 | Only an order the customer owns **and** that is `delivered` can be rated | `src/tests/unit/actions/submitDishRatings.test.ts` | `npx vitest run src/tests/unit/actions/submitDishRatings.test.ts` |
| A2 | Stars outside 1-5 are rejected | `src/tests/unit/actions/submitDishRatings.test.ts` | (same file) |
| A3 | Resubmitting for the same order+dish upserts (no duplicate row), idempotent | `src/tests/unit/actions/submitDishRatings.idempotency.test.ts` (Task 9) | `npx vitest run src/tests/unit/actions/submitDishRatings.idempotency.test.ts` |
| A4 | A dish average is hidden below the threshold and shown at/above it | `src/tests/unit/actions/dishRatingReads.test.ts` | `npx vitest run src/tests/unit/actions/dishRatingReads.test.ts` |
| A5 | A deleted/renamed dish survives (rating kept, shown as "Deleted dish") | `src/tests/unit/components/DishRatingsPanel.test.tsx` (Task 9 extends it) | `npx vitest run src/tests/unit/components/DishRatingsPanel.test.tsx` |
| A6 | The breakdown requires an admin session | `src/tests/unit/actions/dishRatingReads.test.ts` | (same file) |

`/goal` successCriteria (paste-ready):

> Customers can rate only the dishes in their own delivered orders, one rating per dish line, idempotent on resubmit; a dish's average is hidden until the config-driven threshold is met, then shown to customers; the owner sees per-dish average + count + recent comments; ratings survive dish deletion. Proven by tests A1-A6 passing.

---

### Task 9: Behavioral verification — idempotent resubmit + deleted-dish survival

**Files:**
- Test: `src/tests/unit/actions/submitDishRatings.idempotency.test.ts` (new)
- Modify: `src/tests/unit/components/DishRatingsPanel.test.tsx` (append)

**Interfaces:**
- Consumes: `submitDishRatings`; `DishRatingsPanel`.

- [ ] **Step 1: Write the idempotency test**

Create `src/tests/unit/actions/submitDishRatings.idempotency.test.ts` — reuse the mock harness from `submitDishRatings.test.ts`, and assert the resubmit targets the same key:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const single = vi.fn();
  const eq = vi.fn(() => ({ single }));
  const select = vi.fn(() => ({ eq, single }));
  const upsert = vi.fn().mockResolvedValue({ error: null });
  return { from: vi.fn(() => ({ select, upsert })), single, upsert };
});
const auth = vi.hoisted(() => ({ verifyCustomerSession: vi.fn(), verifyAdminSession: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: auth.verifyCustomerSession,
  verifyAdminSession: auth.verifyAdminSession,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { submitDishRatings } from '@/app/actions/ratingActions';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_ID = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.upsert.mockResolvedValue({ error: null });
  auth.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '99999', orderIds: [ORDER_ID] } });
  mocks.single.mockResolvedValue({ data: { id: ORDER_ID, order_status: 'delivered', customer_phone: '99999' }, error: null });
});

it('resubmit for the same order+dish targets the same unique key (idempotent, no duplicate)', async () => {
  await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 3 }]);
  await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);

  const [firstRows, firstOpts] = mocks.upsert.mock.calls[0];
  const [secondRows, secondOpts] = mocks.upsert.mock.calls[1];
  expect(firstOpts).toEqual({ onConflict: 'order_id,menu_item_id' });
  expect(secondOpts).toEqual({ onConflict: 'order_id,menu_item_id' });
  expect((firstRows as Array<Record<string, unknown>>)[0]).toMatchObject({ order_id: ORDER_ID, menu_item_id: ITEM_ID });
  expect((secondRows as Array<Record<string, unknown>>)[0]).toMatchObject({ order_id: ORDER_ID, menu_item_id: ITEM_ID, rating: 5 });
});
```

- [ ] **Step 2: Extend the panel test for deleted dishes**

Append to `src/tests/unit/components/DishRatingsPanel.test.tsx`:

```tsx
  it('shows a fallback label for a deleted dish', () => {
    render(
      <DishRatingsPanel
        threshold={3}
        rows={[{ menuItemId: '', menuItemName: null, average: 4, count: 5, recent: [] }]}
      />
    );
    expect(screen.getByText(/deleted dish/i)).toBeInTheDocument();
  });
```

- [ ] **Step 3: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/submitDishRatings.idempotency.test.ts src/tests/unit/components/DishRatingsPanel.test.tsx`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/tests/unit/actions/submitDishRatings.idempotency.test.ts src/tests/unit/components/DishRatingsPanel.test.tsx
git commit -m "test(ratings): idempotent resubmit + deleted-dish survival (A3, A5)"
```

---

## Goal Runner — Aggregate Command

```bash
npm run lint && npx vitest run \
  src/tests/unit/actions/submitDishRatings.test.ts \
  src/tests/unit/actions/submitDishRatings.idempotency.test.ts \
  src/tests/unit/actions/dishRatingReads.test.ts \
  src/tests/unit/components/DishRatingsPanel.test.tsx \
  src/tests/unit/components/DishRatingPrompt.test.tsx \
  src/tests/unit/actions/settingsActions.test.ts \
  src/tests/unit/migrations/dishRatings.test.ts \
  src/tests/unit/migrations/ratingThreshold.test.ts \
  src/tests/unit/migrations/runnerCoverage.test.ts
```
