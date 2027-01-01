import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const auth = vi.hoisted(() => ({ verifyCustomerSession: vi.fn(), verifyAdminSession: vi.fn() }));
const rl = vi.hoisted(() => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));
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
vi.mock('@/lib/rateLimit', () => ({ rateLimit: rl.rateLimit }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));

import {
  getDishRatingSummary,
  getDishRatingBreakdown,
  updateRatingDisplayThreshold,
} from '@/app/actions/ratingActions';
import { TenantResolutionError } from '@/lib/tenant';

const tenantA = {
  id: TENANT_A,
  slug: 'spice-garden',
  name: 'Spice Garden',
  status: 'active' as const,
  timezone: 'Asia/Kolkata',
  currency: 'INR',
};
const tenantB = { ...tenantA, id: TENANT_B, slug: 'other-place', name: 'Other Place' };

let settingsByTenant: Record<string, Row | null> = {};
let menuByTenant: Record<string, Row[]> = {};
let statsByTenant: Record<string, Row[]> = {};
let rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
let tableReads: Array<{ table: string; filters: Record<string, unknown> }> = [];
let upserts: Array<{ table: string; rows: Row[]; onConflict?: string }> = [];

function makeBuilder(table: string) {
  const filters: Record<string, unknown> = {};
  let inFilter: { col: string; vals: unknown[] } | null = null;

  const rowsFor = () => {
    if (table === 'menu_items') {
      let rows = menuByTenant[String(filters.restaurant_id)] ?? [];
      if (inFilter) rows = rows.filter((r) => inFilter!.vals.includes(r[inFilter!.col]));
      return rows;
    }
    return [];
  };

  const record = () => {
    tableReads.push({ table, filters: { ...filters } });
  };

  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (col: string, val: unknown) => {
      filters[col] = val;
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      inFilter = { col, vals };
      return builder;
    },
    maybeSingle: () => {
      record();
      if (table === 'restaurant_settings_v2') {
        return Promise.resolve({
          data: settingsByTenant[String(filters.restaurant_id)] ?? null,
          error: null,
        });
      }
      return Promise.resolve({ data: rowsFor()[0] ?? null, error: null });
    },
    then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) => {
      record();
      if (table === 'restaurant_settings_v2') {
        return Promise.resolve({
          data: settingsByTenant[String(filters.restaurant_id)] ?? null,
          error: null,
        }).then(onFulfilled, onRejected);
      }
      return Promise.resolve({ data: rowsFor(), error: null }).then(onFulfilled, onRejected);
    },
    upsert: (rows: Row | Row[], opts?: unknown) => {
      const list = Array.isArray(rows) ? rows : [rows];
      upserts.push({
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
  settingsByTenant = {};
  menuByTenant = {};
  statsByTenant = {};
  rpcCalls = [];
  tableReads = [];
  upserts = [];
  mocks.from.mockImplementation((table: string) => makeBuilder(table));
  mocks.rpc.mockImplementation((name: string, args: Record<string, unknown>) => {
    rpcCalls.push({ name, args });
    return Promise.resolve({ data: statsByTenant[String(args.p_restaurant_id)] ?? [], error: null });
  });
  tenantMocks.getTenantSlugFromHeaders.mockResolvedValue('spice-garden');
  tenantMocks.requireTenant.mockResolvedValue(tenantA);
  auth.verifyAdminSession.mockResolvedValue({ success: true });
  auth.verifyCustomerSession.mockResolvedValue({ success: true });
});

describe('getDishRatingSummary', () => {
  it('reads the tenant threshold and uses the single aggregate RPC for the tenant', async () => {
    settingsByTenant[TENANT_A] = { rating_display_threshold: 4 };
    statsByTenant[TENANT_A] = [
      { menu_item_id: 'item-1', average: '4.5', rating_count: 6 },
      { menu_item_id: 'item-2', average: 4, rating_count: 4 },
    ];

    const res = await getDishRatingSummary();

    expect(res).toEqual({
      success: true,
      data: {
        threshold: 4,
        ratings: {
          'item-1': { average: 4.5, count: 6 },
          'item-2': { average: 4, count: 4 },
        },
      },
    });
    expect(rpcCalls).toEqual([
      { name: 'get_dish_rating_stats', args: { p_restaurant_id: TENANT_A, p_min_count: 4 } },
    ]);
    expect(tableReads.some((r) => r.table === 'app_settings')).toBe(false);
    expect(tableReads.find((r) => r.table === 'restaurant_settings_v2')?.filters).toEqual({
      restaurant_id: TENANT_A,
    });
  });

  it('clamps the tenant threshold to 1..50 and defaults a missing row to 3', async () => {
    const cases: Array<[Row | null, number]> = [
      [{ rating_display_threshold: 99 }, 50],
      [{ rating_display_threshold: 51 }, 50],
      [{ rating_display_threshold: 0 }, 1],
      [{ rating_display_threshold: -3 }, 1],
      [{ rating_display_threshold: 7 }, 7],
      [{}, 3],
      [null, 3],
    ];

    for (const [settings, expected] of cases) {
      settingsByTenant[TENANT_A] = settings;
      rpcCalls = [];
      const res = await getDishRatingSummary();
      expect(res.success).toBe(true);
      expect(res.data?.threshold).toBe(expected);
      expect(rpcCalls).toEqual([
        { name: 'get_dish_rating_stats', args: { p_restaurant_id: TENANT_A, p_min_count: expected } },
      ]);
    }
  });

  it('fails closed when the slug tenant cannot be resolved', async () => {
    tenantMocks.requireTenant.mockRejectedValue(new TenantResolutionError('Unknown restaurant: nope'));

    const res = await getDishRatingSummary();

    expect(res.success).toBe(false);
    expect(rpcCalls).toEqual([]);
  });

  it('only queries the request tenant when another tenant has ratings', async () => {
    settingsByTenant[TENANT_B] = { rating_display_threshold: 3 };
    statsByTenant[TENANT_B] = [{ menu_item_id: 'item-b', average: 2, rating_count: 9 }];
    statsByTenant[TENANT_A] = [{ menu_item_id: 'item-a', average: 5, rating_count: 3 }];
    tenantMocks.requireTenant.mockResolvedValue(tenantB);

    const res = await getDishRatingSummary();

    expect(res.success).toBe(true);
    expect(res.data?.ratings).toEqual({ 'item-b': { average: 2, count: 9 } });
    expect(rpcCalls).toEqual([
      { name: 'get_dish_rating_stats', args: { p_restaurant_id: TENANT_B, p_min_count: 3 } },
    ]);
  });
});

describe('getDishRatingBreakdown', () => {
  it('requires an admin session', async () => {
    auth.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    const res = await getDishRatingBreakdown();

    expect(res.success).toBe(false);
    expect(rpcCalls).toEqual([]);
  });

  it('uses the same tenant-scoped aggregate RPC and returns average and count only', async () => {
    settingsByTenant[TENANT_A] = { rating_display_threshold: 3 };
    statsByTenant[TENANT_A] = [
      { menu_item_id: 'dish-1', average: '4.8', rating_count: 5 },
      { menu_item_id: 'dish-2', average: '3.5', rating_count: 12 },
      { menu_item_id: 'dish-gone', average: 4, rating_count: 3 },
    ];
    menuByTenant[TENANT_A] = [
      { id: 'dish-1', name: 'Paneer Tikka' },
      { id: 'dish-2', name: 'Dal Makhani' },
    ];
    menuByTenant[TENANT_B] = [{ id: 'dish-other', name: 'Other Tenant Dish' }];

    const res = await getDishRatingBreakdown();

    expect(res.success).toBe(true);
    expect(res.threshold).toBe(3);
    expect(res.data).toEqual([
      { menuItemId: 'dish-2', menuItemName: 'Dal Makhani', average: 3.5, count: 12 },
      { menuItemId: 'dish-1', menuItemName: 'Paneer Tikka', average: 4.8, count: 5 },
      { menuItemId: 'dish-gone', menuItemName: null, average: 4, count: 3 },
    ]);
    for (const row of res.data ?? []) {
      expect(Object.keys(row).sort()).toEqual(['average', 'count', 'menuItemId', 'menuItemName']);
    }
    expect(JSON.stringify(res.data)).not.toContain('Other Tenant');
    expect(rpcCalls).toEqual([
      { name: 'get_dish_rating_stats', args: { p_restaurant_id: TENANT_A, p_min_count: 3 } },
    ]);
    expect(tableReads.find((r) => r.table === 'menu_items')?.filters).toEqual({
      restaurant_id: TENANT_A,
    });
  });

  it('fails closed for an invalid or apex (no tenant) request', async () => {
    tenantMocks.requireTenant.mockRejectedValue(new TenantResolutionError('Unknown restaurant: nope'));
    let res = await getDishRatingBreakdown();
    expect(res.success).toBe(false);
    expect(rpcCalls).toEqual([]);

    tenantMocks.getTenantSlugFromHeaders.mockResolvedValueOnce(null);
    res = await getDishRatingBreakdown();
    expect(res.success).toBe(false);
    expect(rpcCalls).toEqual([]);
  });
});

describe('updateRatingDisplayThreshold', () => {
  it('requires an admin session', async () => {
    auth.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    const res = await updateRatingDisplayThreshold(5);

    expect(res.success).toBe(false);
    expect(upserts).toEqual([]);
  });

  it('rejects out-of-range or non-integer thresholds', async () => {
    for (const bad of [0, 51, -1, 2.5, Number.NaN]) {
      const res = await updateRatingDisplayThreshold(bad);
      expect(res.success).toBe(false);
    }
    expect(upserts).toEqual([]);
  });

  it('writes the threshold to the tenant restaurant_settings_v2 row', async () => {
    const res = await updateRatingDisplayThreshold(7);

    expect(res.success).toBe(true);
    expect(upserts).toEqual([
      {
        table: 'restaurant_settings_v2',
        rows: [
          {
            restaurant_id: TENANT_A,
            rating_display_threshold: 7,
            updated_at: expect.any(String),
          },
        ],
        onConflict: 'restaurant_id',
      },
    ]);
  });

  it('fails closed when the tenant is invalid or apex', async () => {
    tenantMocks.requireTenant.mockRejectedValue(new TenantResolutionError('Unknown restaurant: nope'));
    let res = await updateRatingDisplayThreshold(5);
    expect(res.success).toBe(false);
    expect(upserts).toEqual([]);

    tenantMocks.getTenantSlugFromHeaders.mockResolvedValueOnce(null);
    res = await updateRatingDisplayThreshold(5);
    expect(res.success).toBe(false);
    expect(upserts).toEqual([]);
  });
});
