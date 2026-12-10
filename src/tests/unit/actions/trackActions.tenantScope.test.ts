/**
 * S1-02: customer read paths are scoped by the path/order tenant. An order id
 * from tenant B is "not found" under tenant A for the cancel preview, the phone
 * order list and the single-order read.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ORDER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORDER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PHONE = '9876543210';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rateLimit: vi.fn(),
}));

const tenantMocks = vi.hoisted(() => ({
  getTenantSlugFromHeaders: vi.fn(async (): Promise<string | null> => 'tenant-a'),
  requireTenant: vi.fn(async () => ({
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'tenant-a',
    name: 'Tenant A',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  })),
  resolveBridgeTenant: vi.fn(async () => null),
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from },
}));

vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rateLimit }));

vi.mock('@/lib/tenant', () => ({
  getTenantSlugFromHeaders: tenantMocks.getTenantSlugFromHeaders,
  requireTenant: tenantMocks.requireTenant,
  resolveBridgeTenant: tenantMocks.resolveBridgeTenant,
  TenantResolutionError: tenantMocks.TenantResolutionError,
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: vi.fn(async () => ({
    success: true,
    session: { phone: '', orderIds: [ORDER_A, ORDER_B], phoneVerified: false },
  })),
}));

vi.mock('@/lib/orderSettings', () => ({
  loadCancellationFee: vi.fn(async () => 0),
}));

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
}));

import { getCancelPreview, getOrderById, getOrdersByPhone } from '@/app/actions/trackActions';

type Filter = { column: string; value: unknown };

function makeOrdersChain(options: {
  rows: Array<Record<string, unknown>>;
  filters: Filter[];
}) {
  const chain: Record<string, unknown> = {};
  const filterRows = () =>
    options.rows.filter((row) =>
      options.filters.every((f) => row[f.column] === f.value)
    );

  chain.select = vi.fn(() => chain);
  chain.eq = vi.fn((column: string, value: unknown) => {
    options.filters.push({ column, value });
    return chain;
  });
  chain.in = vi.fn(() => chain);
  chain.order = vi.fn(() => chain);
  chain.limit = vi.fn(async () => ({ data: filterRows(), error: null }));
  chain.single = vi.fn(async () => {
    const rows = filterRows();
    return rows.length === 1
      ? { data: rows[0], error: null }
      : { data: null, error: { code: 'PGRST116', message: '0 rows' } };
  });
  chain.maybeSingle = vi.fn(async () => ({ data: filterRows()[0] ?? null, error: null }));
  return chain;
}

function installOrders(rows: Array<Record<string, unknown>>) {
  const filters: Filter[] = [];
  mocks.from.mockImplementation((table: string) => {
    if (table === 'orders') return makeOrdersChain({ rows, filters });
    return makeOrdersChain({ rows: [], filters: [] });
  });
  return filters;
}

const orderRow = (id: string, tenantId: string): Record<string, unknown> => ({
  id,
  restaurant_id: tenantId,
  customer_phone: PHONE,
  order_status: 'confirmed',
  payment_method: 'online',
  payment_status: 'paid',
  total_amount: 250,
  items: [{ name: 'Thali', quantity: 1, price: 200 }],
  delivery_fee: 50,
  discount_amount: 0,
  created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
  rider_id: null,
});

describe('S1-02: customer reads are tenant-scoped', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
    tenantMocks.getTenantSlugFromHeaders.mockResolvedValue('tenant-a');
    tenantMocks.requireTenant.mockResolvedValue({
      id: TENANT_A,
      slug: 'tenant-a',
      name: 'Tenant A',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
    tenantMocks.resolveBridgeTenant.mockResolvedValue(null);
  });

  it('cancel preview treats tenant B order as not found under tenant A', async () => {
    installOrders([orderRow(ORDER_B, TENANT_B)]);

    const res = await getCancelPreview(ORDER_B);

    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toBe('Order not found');
  });

  it('cancel preview still works for an order owned by the path tenant', async () => {
    installOrders([orderRow(ORDER_A, TENANT_A)]);

    const res = await getCancelPreview(ORDER_A);

    expect(res.success).toBe(true);
  });

  it('phone order list filters by the path tenant', async () => {
    const filters = installOrders([
      orderRow(ORDER_A, TENANT_A),
      orderRow(ORDER_B, TENANT_B),
    ]);

    const orders = await getOrdersByPhone(PHONE);

    expect(filters).toContainEqual({ column: 'restaurant_id', value: TENANT_A });
    expect(orders.map((order) => order.id)).toEqual([ORDER_A]);
  });

  it('single-order read treats tenant B order as not found under tenant A', async () => {
    installOrders([orderRow(ORDER_B, TENANT_B)]);

    const res = await getOrderById(ORDER_B);

    expect(res.success).toBe(false);
    if (!res.success) expect(res.reason).toBe('not_found');
  });

  it('single-order read returns an order owned by the path tenant', async () => {
    installOrders([orderRow(ORDER_A, TENANT_A)]);

    const res = await getOrderById(ORDER_A);

    expect(res.success).toBe(true);
  });

  it('fails closed for an unknown path tenant', async () => {
    const { TenantResolutionError } = tenantMocks;
    tenantMocks.requireTenant.mockRejectedValue(
      new TenantResolutionError('Unknown restaurant: tenant-a')
    );
    installOrders([orderRow(ORDER_A, TENANT_A)]);

    const preview = await getCancelPreview(ORDER_A);
    expect(preview.success).toBe(false);

    const orders = await getOrdersByPhone(PHONE);
    expect(orders).toEqual([]);
  });
});
