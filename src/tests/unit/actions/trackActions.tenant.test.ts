import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ORDER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORDER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  verifyCustomerSession: vi.fn(),
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

const tenantMocks = vi.hoisted(() => ({
  getRequestTenant: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: mocks.verifyCustomerSession,
  signCustomerSession: vi.fn(),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: tenantMocks.getRequestTenant,
  resolveReadTenant: vi.fn(async () => ({ ok: false, kind: 'no-bridge-tenant', error: 'Unknown restaurant' })),
  resolveOrderTenant: vi.fn(),
  resolveOrderTenantId: vi.fn(),
}));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ set: vi.fn(), get: vi.fn(), delete: vi.fn() })),
}));

import {
  getCancelPreview,
  getOrderById,
  getOrdersByPhone,
  getRecentOrdersForSession,
} from '@/app/actions/trackActions';

interface Row {
  id: string;
  restaurant_id: string;
  customer_phone: string;
  order_status: string;
  total_amount: number;
  payment_method: string;
  payment_status: string;
  created_at: string;
  items: unknown;
  friendly_id: string;
}

const ROWS: Row[] = [
  {
    id: ORDER_A,
    restaurant_id: TENANT_A,
    customer_phone: '9876543210',
    order_status: 'confirmed',
    total_amount: 200,
    payment_method: 'online',
    payment_status: 'paid',
    created_at: '2026-01-01T00:00:00.000Z',
    items: [],
    friendly_id: 'A-1',
  },
  {
    id: ORDER_B,
    restaurant_id: TENANT_B,
    customer_phone: '9876543210',
    order_status: 'confirmed',
    total_amount: 300,
    payment_method: 'online',
    payment_status: 'paid',
    created_at: '2026-01-02T00:00:00.000Z',
    items: [],
    friendly_id: 'B-1',
  },
];

let filters: Array<{ column: string; value: unknown }>;

function matchingRows(): Row[] {
  return ROWS.filter((row) =>
    filters.every((f) => {
      if (f.column === 'id') {
        if (Array.isArray(f.value)) return (f.value as string[]).includes(row.id);
        return row.id === f.value;
      }
      if (f.column === 'restaurant_id') return row.restaurant_id === f.value;
      if (f.column === 'customer_phone') return row.customer_phone === f.value;
      return true;
    })
  );
}

function installDb() {
  mocks.from.mockImplementation(() => {
    filters = [];
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        filters.push({ column, value });
        return builder;
      },
      in: (column: string, value: unknown) => {
        filters.push({ column, value });
        return builder;
      },
      order: () => builder,
      limit: async () => ({ data: matchingRows(), error: null }),
      single: async () => {
        const rows = matchingRows();
        return rows.length > 0
          ? { data: rows[0], error: null }
          : { data: null, error: { code: 'PGRST116', message: 'not found' } };
      },
      maybeSingle: async () => {
        const rows = matchingRows();
        return { data: rows[0] ?? null, error: null };
      },
    };
    return builder;
  });
}

function pathTenant(tenantId: string, slug: string) {
  tenantMocks.getRequestTenant.mockResolvedValue({
    kind: 'path',
    tenant: {
      id: tenantId,
      slug,
      name: slug,
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    },
  });
}

describe('S1-02: customer order reads are tenant-scoped', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    filters = [];
    tenantMocks.getRequestTenant.mockReset();
    mocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '9876543210', orderIds: [ORDER_A, ORDER_B] },
    });
    mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
    installDb();
  });

  it('does not list tenant B orders on tenant A storefront for the same phone', async () => {
    pathTenant(TENANT_A, 'tenant-a');

    const result = await getOrdersByPhone('9876543210');

    expect(result.map((order) => order.id)).toEqual([ORDER_A]);
    expect(filters).toContainEqual({ column: 'restaurant_id', value: TENANT_A });
  });

  it('does not show tenant B orders in tenant A recent orders', async () => {
    pathTenant(TENANT_A, 'tenant-a');

    const result = await getRecentOrdersForSession();

    expect(result.map((order) => order.id)).toEqual([ORDER_A]);
    expect(filters).toContainEqual({ column: 'restaurant_id', value: TENANT_A });
  });

  it('treats an order id from tenant B as not found under tenant A', async () => {
    pathTenant(TENANT_A, 'tenant-a');

    const result = await getOrderById(ORDER_B);

    expect(result).toEqual({ success: false, reason: 'not_found' });
  });

  it('returns the order when it belongs to the path tenant', async () => {
    pathTenant(TENANT_B, 'tenant-b');

    const result = await getOrderById(ORDER_B);

    expect(result.success).toBe(true);
    if (result.success) expect(result.order.id).toBe(ORDER_B);
  });

  it('treats a tenant B cancel preview as not found under tenant A', async () => {
    pathTenant(TENANT_A, 'tenant-a');

    const result = await getCancelPreview(ORDER_B);

    expect(result).toEqual({ success: false, error: 'Order not found' });
  });

  it('allows a cancel preview within the same tenant', async () => {
    pathTenant(TENANT_A, 'tenant-a');

    const result = await getCancelPreview(ORDER_A);

    expect(result.success).toBe(true);
  });

  it('fails closed when a slug-routed request cannot resolve its tenant', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'invalid', error: 'Unknown restaurant' });

    expect(await getOrdersByPhone('9876543210')).toEqual([]);
    expect(await getRecentOrdersForSession()).toEqual([]);
    expect(await getOrderById(ORDER_A)).toEqual({ success: false, reason: 'not_found' });
    expect(await getCancelPreview(ORDER_A)).toEqual({
      success: false,
      error: 'Order not found',
    });
  });

  it('keeps the apex deployment bridge unscoped (legacy single-tenant)', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'apex' });

    const result = await getOrdersByPhone('9876543210');

    expect(result.map((order) => order.id)).toEqual([ORDER_A, ORDER_B]);
    expect(filters).not.toContainEqual(
      expect.objectContaining({ column: 'restaurant_id' })
    );
  });
});
