import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ORDER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORDER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

const tenantMocks = vi.hoisted(() => ({
  getRequestTenant: vi.fn(),
  resolveReadTenant: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from, rpc: vi.fn() } }));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.verifyAdminSession,
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
}));
vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: tenantMocks.getRequestTenant,
  resolveReadTenant: tenantMocks.resolveReadTenant,
  resolveOrderTenant: vi.fn(),
  resolveOrderTenantId: vi.fn(),
}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ set: vi.fn(), get: vi.fn(), delete: vi.fn() })),
}));

import { getOrdersForOwner, getConfirmedOrders } from '@/app/actions/ownerActions';
import { getAdminOrderById, getTodayCancelledOrders } from '@/app/actions/adminActions';

interface Row {
  id: string;
  restaurant_id: string;
  order_status: string;
  customer_name: string;
  customer_phone: string;
  total_amount: number;
  created_at: string;
  payment_method: string;
  payment_status: string;
  paid_at: string | null;
  items: unknown;
  friendly_id: string;
}

const RELEASED_AT = new Date(Date.now() - 60_000).toISOString();

const ROWS: Row[] = [
  {
    id: ORDER_A,
    restaurant_id: TENANT_A,
    order_status: 'confirmed',
    customer_name: 'A Customer',
    customer_phone: '9876543210',
    total_amount: 200,
    created_at: RELEASED_AT,
    payment_method: 'cod',
    payment_status: 'pending',
    paid_at: null,
    items: [],
    friendly_id: 'A-1',
  },
  {
    id: ORDER_B,
    restaurant_id: TENANT_B,
    order_status: 'confirmed',
    customer_name: 'B Customer',
    customer_phone: '9876543210',
    total_amount: 300,
    created_at: RELEASED_AT,
    payment_method: 'cod',
    payment_status: 'pending',
    paid_at: null,
    items: [],
    friendly_id: 'B-1',
  },
];

let filters: Array<{ column: string; value: unknown }>;

function matchingRows(): Row[] {
  return ROWS.filter((row) =>
    filters.every((filter) => {
      if (filter.column === 'restaurant_id') return row.restaurant_id === filter.value;
      if (filter.column === 'id') return row.id === filter.value;
      return true;
    })
  );
}

function installDb() {
  mocks.from.mockImplementation(() => {
    filters = [];
    const builder = {
      select: () => builder,
      is: () => builder,
      not: () => builder,
      gte: () => builder,
      lte: () => builder,
      or: () => builder,
      order: () => builder,
      limit: () => builder,
      eq: (column: string, value: unknown) => {
        filters.push({ column, value });
        return builder;
      },
      single: async () => {
        const rows = matchingRows();
        return rows.length > 0
          ? { data: rows[0], error: null }
          : { data: null, error: { code: 'PGRST116', message: 'not found' } };
      },
      then: (resolve: (value: unknown) => void) =>
        Promise.resolve({ data: matchingRows(), error: null }).then(resolve),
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
  tenantMocks.resolveReadTenant.mockResolvedValue({
    ok: true,
    tenantId,
    source: 'path',
  });
}

describe('S1-02: owner order reads are tenant-scoped', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    filters = [];
    tenantMocks.getRequestTenant.mockReset();
    tenantMocks.resolveReadTenant.mockReset();
    pathTenant(TENANT_A, 'tenant-a');
    mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    installDb();
  });

  it('lists only the path tenant orders in the owner dashboard', async () => {
    const result = await getOrdersForOwner();

    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as Row[]).map((row) => row.id)).toEqual([ORDER_A]);
    }
    expect(filters).toContainEqual({ column: 'restaurant_id', value: TENANT_A });
  });

  it('returns only the path tenant confirmed orders for the bell', async () => {
    const result = await getConfirmedOrders();

    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as Row[]).map((row) => row.id)).toEqual([ORDER_A]);
    }
    expect(filters).toContainEqual({ column: 'restaurant_id', value: TENANT_A });
  });

  it('treats a tenant B order id as not found in tenant A admin reads', async () => {
    expect(await getAdminOrderById(ORDER_B)).toBeNull();
  });

  it('returns a tenant A order by id in tenant A admin reads', async () => {
    const order = await getAdminOrderById(ORDER_A);
    expect(order?.id).toBe(ORDER_A);
  });

  it('lists only the path tenant cancelled orders today', async () => {
    const result = await getTodayCancelledOrders();

    expect(result.map((row) => row.id)).toEqual([ORDER_A]);
    expect(filters).toContainEqual({ column: 'restaurant_id', value: TENANT_A });
  });

  it('fails closed when the path tenant cannot be resolved', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'invalid', error: 'Unknown restaurant' });
    tenantMocks.resolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'invalid-slug',
      error: 'Unknown restaurant',
    });

    const list = await getOrdersForOwner();
    expect(list.success).toBe(false);
    expect(await getConfirmedOrders()).toMatchObject({ success: false });
    expect(await getAdminOrderById(ORDER_A)).toBeNull();
    expect(await getTodayCancelledOrders()).toEqual([]);
  });

  it('fails closed on apex without a bridge tenant and never queries unscoped', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'apex' });
    tenantMocks.resolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'no-bridge-tenant',
      error: 'Unknown restaurant',
    });

    expect(await getOrdersForOwner()).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(await getConfirmedOrders()).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(await getAdminOrderById(ORDER_A)).toBeNull();
    expect(await getTodayCancelledOrders()).toEqual([]);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('scopes apex reads to the configured deployment bridge tenant', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'apex' });
    tenantMocks.resolveReadTenant.mockResolvedValue({
      ok: true,
      tenantId: TENANT_B,
      source: 'bridge',
    });

    const result = await getOrdersForOwner();
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as Row[]).map((row) => row.id)).toEqual([ORDER_B]);
    }
    expect(filters).toContainEqual({ column: 'restaurant_id', value: TENANT_B });

    expect((await getConfirmedOrders()).success).toBe(true);
    expect(filters).toContainEqual({ column: 'restaurant_id', value: TENANT_B });

    expect((await getAdminOrderById(ORDER_A))).toBeNull();
    expect((await getAdminOrderById(ORDER_B))?.id).toBe(ORDER_B);

    expect((await getTodayCancelledOrders()).map((row) => row.id)).toEqual([ORDER_B]);
    expect(filters).toContainEqual({ column: 'restaurant_id', value: TENANT_B });
  });
});
