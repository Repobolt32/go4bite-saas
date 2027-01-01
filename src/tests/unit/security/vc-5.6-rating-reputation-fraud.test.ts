// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

const TENANT_A = '11111111-1111-4111-8111-111111111111';

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  verifyCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

const tenantMocks = vi.hoisted(() => ({
  getTenantSlugFromHeaders: vi.fn<() => Promise<string | null>>(async () => 'spice-garden'),
  requireTenant: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue({ get: () => null }),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: mocks.rpc },
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: mocks.verifyCustomerSession,
  verifyAdminSession: mocks.verifyAdminSession,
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

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

import { submitDishRatings } from '@/app/actions/ratingActions';
import { updateAppSettings } from '@/app/actions/settingsActions';

const ORDER_ID = '11111111-1111-1111-1111-111111111111';
const ITEM_ID = '33333333-3333-3333-3333-333333333333';
const PHONE = '9876543210';

const ITEMS = [{ id: ITEM_ID, name: 'Dish', price: 200, quantity: 1 }];

function orderRow(overrides: Record<string, unknown>) {
  return {
    id: ORDER_ID,
    restaurant_id: TENANT_A,
    order_status: 'delivered',
    customer_phone: PHONE,
    items: ITEMS,
    payment_status: 'paid',
    refund_status: 'none',
    total_amount: 200,
    ...overrides,
  };
}

let orders: Row[] = [];
let ratingRows: Row[] = [];
let upsertCalls: Array<{ table: string; rows: Row[] }> = [];

function fakeFrom(table: string) {
  const filters: Array<[string, unknown]> = [];
  let inFilter: { col: string; vals: unknown[] } | null = null;
  const resolveRows = () => {
    let rows: Row[] = [];
    if (table === 'orders') rows = orders;
    else if (table === 'menu_items') rows = [{ id: ITEM_ID, name: 'Dish', restaurant_id: TENANT_A }];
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
    maybeSingle: () => Promise.resolve({ data: resolveRows()[0] ?? null, error: null }),
    then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve({ data: resolveRows(), error: null }).then(onF, onR),
    upsert: (rows: Row | Row[]) => {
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
      upsertCalls.push({ table, rows: list });
      return Promise.resolve({ error: null });
    },
    update: () => ({ eq: () => Promise.resolve({ error: null }) }),
  };
  return builder;
}

function stubDb(order: Record<string, unknown>) {
  orders = [order];
}

const ratings = [{ menuItemId: ITEM_ID, rating: 5, comment: 'great' }];

describe('VC-5.6 rating reputation fraud', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    orders = [];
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
    mocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: PHONE, orderIds: [ORDER_ID] },
    });
    mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { id: 'admin' } });
  });

  it('rejects a rating for a delivered but refunded order', async () => {
    stubDb(orderRow({ refund_status: 'refunded' }));

    const res = await submitDishRatings(ORDER_ID, ratings);

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/refund|settled|completed/i);
    expect(upsertCalls).toEqual([]);
  });

  it('rejects a rating whose payment was refunded even if refund_status is stale', async () => {
    stubDb(orderRow({ refund_status: null, payment_status: 'refunded' }));

    const res = await submitDishRatings(ORDER_ID, ratings);

    expect(res.success).toBe(false);
    expect(upsertCalls).toEqual([]);
  });

  it('rejects a rating while a refund is pending', async () => {
    stubDb(orderRow({ refund_status: 'pending', payment_status: 'requires_refund' }));

    const res = await submitDishRatings(ORDER_ID, ratings);

    expect(res.success).toBe(false);
    expect(upsertCalls).toEqual([]);
  });

  it('rejects a rating for a cancelled order', async () => {
    stubDb(orderRow({ order_status: 'cancelled', refund_status: 'refunded' }));

    const res = await submitDishRatings(ORDER_ID, ratings);

    expect(res.success).toBe(false);
    expect(upsertCalls).toEqual([]);
  });

  it('still accepts a rating for a settled delivery', async () => {
    stubDb(orderRow({ refund_status: 'none', payment_status: 'paid' }));

    const res = await submitDishRatings(ORDER_ID, ratings);

    expect(res).toEqual({ success: true });
    expect(upsertCalls).toHaveLength(1);
    expect(ratingRows).toHaveLength(1);
    expect(ratingRows[0]).toMatchObject({ restaurant_id: TENANT_A, rating: 5 });
  });

  it('rejects an admin threshold below the configured minimum', async () => {
    stubDb(orderRow({}));

    const res = await updateAppSettings({ rating_display_threshold: 0 });

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/threshold/i);
  });
});
