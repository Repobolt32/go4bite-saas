import { it, expect, vi, beforeEach } from 'vitest';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_ID = '22222222-2222-4222-8222-222222222222';

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const auth = vi.hoisted(() => ({ verifyCustomerSession: vi.fn(), verifyAdminSession: vi.fn() }));
const tenantMocks = vi.hoisted(() => ({
  getTenantSlugFromHeaders: vi.fn<() => Promise<string | null>>(async () => 'spice-garden'),
  requireTenant: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from, rpc: mocks.rpc } }));
vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: auth.verifyCustomerSession,
  verifyAdminSession: auth.verifyAdminSession,
}));
vi.mock('@/lib/tenant', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant')>('@/lib/tenant');
  return {
    ...actual,
    getTenantSlugFromHeaders: tenantMocks.getTenantSlugFromHeaders,
    requireTenant: tenantMocks.requireTenant,
  };
});
vi.mock('@/lib/razorpayCredentials', () => ({
  getDeploymentTenantId: vi.fn(async () => null),
  PaymentTenantError: class PaymentTenantError extends Error {},
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));

import { submitDishRatings } from '@/app/actions/ratingActions';

let ratingRows: Row[] = [];
let upsertCalls: Array<{ rows: Row[]; onConflict?: string }> = [];

function fakeFrom(table: string) {
  const filters: Array<[string, unknown]> = [];
  let inFilter: { col: string; vals: unknown[] } | null = null;
  const resolveRows = () => {
    let rows: Row[] = [];
    if (table === 'orders') {
      rows = [
        {
          id: ORDER_ID,
          restaurant_id: TENANT_A,
          order_status: 'delivered',
          customer_phone: '99999',
          items: [{ id: ITEM_ID, name: 'Ordered Dish', quantity: 1 }],
        },
      ];
    } else if (table === 'menu_items') {
      rows = [{ id: ITEM_ID, name: 'Ordered Dish', restaurant_id: TENANT_A }];
    } else if (table === 'dish_ratings') {
      rows = ratingRows;
    }
    for (const [col, val] of filters) rows = rows.filter((r) => r[col] === val);
    if (inFilter) rows = rows.filter((r) => inFilter!.vals.includes(r[inFilter!.col]));
    return rows;
  };
  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (col: string, val: unknown) => {
      filters.push([col, val]);
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      inFilter = { col, vals };
      return builder;
    },
    maybeSingle: () => Promise.resolve({ data: resolveRows()[0] ?? null, error: null }),
    then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve({ data: resolveRows(), error: null }).then(onF, onR),
    upsert: (rows: Row | Row[], opts?: unknown) => {
      const list = Array.isArray(rows) ? rows : [rows];
      for (const row of list) {
        const idx = ratingRows.findIndex(
          (r) => r.order_id === row.order_id && r.menu_item_id === row.menu_item_id
        );
        if (idx >= 0) ratingRows[idx] = row;
        else ratingRows.push(row);
      }
      upsertCalls.push({ rows: list, onConflict: (opts as { onConflict?: string } | undefined)?.onConflict });
      return Promise.resolve({ error: null });
    },
  };
  return builder;
}

beforeEach(() => {
  vi.clearAllMocks();
  ratingRows = [];
  upsertCalls = [];
  mocks.from.mockImplementation((table: string) => fakeFrom(table));
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  tenantMocks.getTenantSlugFromHeaders.mockResolvedValue('spice-garden');
  tenantMocks.requireTenant.mockResolvedValue({
    id: TENANT_A,
    slug: 'spice-garden',
    name: 'Spice Garden',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  });
  auth.verifyCustomerSession.mockResolvedValue({
    success: true,
    session: { phone: '99999', orderIds: [ORDER_ID] },
  });
});

it('resubmit for the same order+dish targets the same unique key (idempotent, no duplicate)', async () => {
  await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 3 }]);
  await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);

  const [first, second] = upsertCalls;
  expect(first.onConflict).toBe('order_id,menu_item_id');
  expect(second.onConflict).toBe('order_id,menu_item_id');
  expect(first.rows[0]).toMatchObject({
    order_id: ORDER_ID,
    menu_item_id: ITEM_ID,
    rating: 3,
    restaurant_id: TENANT_A,
  });
  expect(second.rows[0]).toMatchObject({
    order_id: ORDER_ID,
    menu_item_id: ITEM_ID,
    rating: 5,
    restaurant_id: TENANT_A,
  });
  expect(ratingRows).toHaveLength(1);
  expect(ratingRows[0]).toMatchObject({ rating: 5, restaurant_id: TENANT_A });
});
