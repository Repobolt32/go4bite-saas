import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_ID = '22222222-2222-4222-8222-222222222222';

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const auth = vi.hoisted(() => ({ verifyCustomerSession: vi.fn() }));
const rl = vi.hoisted(() => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));
const reval = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
const tenantMocks = vi.hoisted(() => ({
  getTenantSlugFromHeaders: vi.fn<() => Promise<string | null>>(async () => 'spice-garden'),
  requireTenant: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from, rpc: mocks.rpc } }));
vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: auth.verifyCustomerSession,
  verifyAdminSession: vi.fn(),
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
vi.mock('next/cache', () => ({ revalidatePath: reval.revalidatePath }));
vi.mock('next/headers', () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: rl.rateLimit }));

import { submitDishRatings } from '@/app/actions/ratingActions';
import { TenantResolutionError } from '@/lib/tenant';

const tenantA = {
  id: TENANT_A,
  slug: 'spice-garden',
  name: 'Spice Garden',
  status: 'active' as const,
  timezone: 'Asia/Kolkata',
  currency: 'INR',
};

let orders: Row[] = [];
let menuItems: Row[] = [];
let ratingRows: Row[] = [];
let upsertCalls: Array<{ table: string; rows: Row[]; onConflict?: string }> = [];
let selectCalls: Array<{ table: string; filters: Array<[string, unknown]> }> = [];

function fakeFrom(table: string) {
  const filters: Array<[string, unknown]> = [];
  let inFilter: { col: string; vals: unknown[] } | null = null;

  const resolveRows = () => {
    let rows: Row[] = [];
    if (table === 'orders') rows = orders;
    else if (table === 'menu_items') rows = menuItems;
    else if (table === 'dish_ratings') rows = ratingRows;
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
    maybeSingle: () => {
      selectCalls.push({ table, filters: [...filters] });
      return Promise.resolve({ data: resolveRows()[0] ?? null, error: null });
    },
    then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
      selectCalls.push({ table, filters: [...filters] });
      return Promise.resolve({ data: resolveRows(), error: null }).then(onF, onR);
    },
    upsert: (rows: Row | Row[], opts?: unknown) => {
      const list = Array.isArray(rows) ? rows : [rows];
      if (table === 'dish_ratings') {
        for (const row of list) {
          const idx = ratingRows.findIndex(
            (r) => r.order_id === row.order_id && r.menu_item_id === row.menu_item_id
          );
          if (idx >= 0) ratingRows[idx] = row;
          else ratingRows.push(row);
        }
      }
      upsertCalls.push({
        table,
        rows: list,
        onConflict: (opts as { onConflict?: string } | undefined)?.onConflict,
      });
      return Promise.resolve({ error: null });
    },
  };
  return builder;
}

beforeEach(() => {
  vi.clearAllMocks();
  orders = [
    {
      id: ORDER_ID,
      restaurant_id: TENANT_A,
      order_status: 'delivered',
      customer_phone: '99999',
      items: [{ id: ITEM_ID, name: 'Ordered Dish', quantity: 1 }],
      payment_status: 'paid',
      refund_status: 'none',
    },
  ];
  menuItems = [{ id: ITEM_ID, name: 'Ordered Dish', restaurant_id: TENANT_A }];
  ratingRows = [];
  upsertCalls = [];
  selectCalls = [];
  mocks.from.mockImplementation((table: string) => fakeFrom(table));
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  tenantMocks.getTenantSlugFromHeaders.mockResolvedValue('spice-garden');
  tenantMocks.requireTenant.mockResolvedValue(tenantA);
  rl.rateLimit.mockReturnValue({ allowed: true });
  auth.verifyCustomerSession.mockResolvedValue({
    success: true,
    session: { phone: '99999', orderIds: [ORDER_ID] },
  });
});

describe('submitDishRatings', () => {
  it('upserts ratings for a delivered order owned by the tenant and persists restaurant_id', async () => {
    const res = await submitDishRatings(ORDER_ID, [
      { menuItemId: ITEM_ID, rating: 5, comment: 'Great' },
    ]);

    expect(res.success).toBe(true);
    const [call] = upsertCalls;
    expect(call.table).toBe('dish_ratings');
    expect(call.onConflict).toBe('order_id,menu_item_id');
    expect(ratingRows).toHaveLength(1);
    expect(ratingRows[0]).toMatchObject({
      order_id: ORDER_ID,
      menu_item_id: ITEM_ID,
      rating: 5,
      comment: 'Great',
      restaurant_id: TENANT_A,
    });
    const orderRead = selectCalls.find((c) => c.table === 'orders');
    expect(orderRead?.filters).toContainEqual(['restaurant_id', TENANT_A]);
    const menuRead = selectCalls.find((c) => c.table === 'menu_items');
    expect(menuRead?.filters).toContainEqual(['restaurant_id', TENANT_A]);
  });

  it('rejects an order that belongs to another tenant', async () => {
    orders[0] = { ...orders[0], restaurant_id: TENANT_B };

    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not found/i);
    expect(upsertCalls).toEqual([]);
    expect(ratingRows).toEqual([]);
  });

  it('rejects a dish that is not owned by the tenant', async () => {
    menuItems = [{ id: ITEM_ID, name: 'Ordered Dish', restaurant_id: TENANT_B }];

    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/dish/i);
    expect(upsertCalls).toEqual([]);
    expect(ratingRows).toEqual([]);
  });

  it('fails closed when the slug tenant cannot be resolved', async () => {
    tenantMocks.requireTenant.mockRejectedValue(new TenantResolutionError('Unknown restaurant: nope'));

    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);

    expect(res.success).toBe(false);
    expect(selectCalls).toEqual([]);
    expect(upsertCalls).toEqual([]);
  });

  it('rejects when the order is not delivered', async () => {
    orders[0] = { ...orders[0], order_status: 'out_for_delivery' };
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);
    expect(res.success).toBe(false);
  });

  it('rejects when the session does not own the order', async () => {
    auth.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '11111', orderIds: [ORDER_ID], phoneVerified: true },
    });
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);
    expect(res.success).toBe(false);
  });

  it('rejects out-of-range stars', async () => {
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 6 }]);
    expect(res.success).toBe(false);
  });

  it('rejects a rating for a dish that is not part of the order', async () => {
    const OTHER_ITEM = '33333333-3333-4333-8333-333333333333';
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: OTHER_ITEM, rating: 5 }]);
    expect(res.success).toBe(false);
    expect(upsertCalls).toEqual([]);
  });

  it('rejects duplicate dishes within a single submission', async () => {
    const res = await submitDishRatings(ORDER_ID, [
      { menuItemId: ITEM_ID, rating: 5 },
      { menuItemId: ITEM_ID, rating: 3 },
    ]);
    expect(res.success).toBe(false);
    expect(upsertCalls).toEqual([]);
  });

  it('throttles repeated submissions', async () => {
    rl.rateLimit.mockReturnValueOnce({ allowed: false, retryAfter: 30 });
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/too many/i);
    expect(upsertCalls).toEqual([]);
  });

  it('revalidates the menu so the new rating badges appear', async () => {
    await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);
    expect(reval.revalidatePath).toHaveBeenCalledWith('/');
    expect(reval.revalidatePath).toHaveBeenCalledWith(`/track/order/${ORDER_ID}`);
    expect(reval.revalidatePath).toHaveBeenCalledWith('/admin/menu');
  });

  it('neutralizes markup in the stored comment', async () => {
    await submitDishRatings(ORDER_ID, [
      { menuItemId: ITEM_ID, rating: 5, comment: '<script>alert(1)</script>' },
    ]);
    expect(ratingRows[0].comment).not.toMatch(/[<>]/);
  });
});
