import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ORDER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  verifyCustomerSession: vi.fn(),
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
  getTenantSlugFromHeaders: vi.fn(),
  requireTenant: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: mocks.rpc },
}));
vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: mocks.verifyCustomerSession,
  signCustomerSession: vi.fn(),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/lib/tenant', () => {
  class TenantResolutionError extends Error {}
  return {
    getTenantSlugFromHeaders: mocks.getTenantSlugFromHeaders,
    requireTenant: mocks.requireTenant,
    TenantResolutionError,
  };
});
vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: vi.fn(async () => ({ kind: 'apex' })),
  resolveOrderTenant: vi.fn(),
  resolveOrderTenantId: vi.fn(),
}));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ set: vi.fn(), get: vi.fn(), delete: vi.fn() })),
}));

import { getOrderTrackingData } from '@/app/actions/trackActions';

interface SelectCall {
  table: string;
  columns: string;
}

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_A,
    friendly_id: 'GO-1',
    customer_name: 'Test Customer',
    customer_phone: '9876543210',
    delivery_address: 'Test Street',
    items: [{ name: 'Bowl', price: 200, quantity: 1 }],
    total_amount: 200,
    payment_method: 'cod',
    payment_status: 'pending',
    order_status: 'out_for_delivery',
    lat: 24.79,
    lng: 85.01,
    created_at: '2026-10-12T11:00:00.000Z',
    paid_at: null,
    rider_id: 'rider-1',
    restaurant_id: TENANT_A,
    ...overrides,
  };
}

function installDb(
  order: Record<string, unknown> | null,
  rider: Record<string, unknown> | null,
  selects: SelectCall[]
) {
  mocks.from.mockImplementation((table: string) => {
    const builder: Record<string, unknown> = {};
    builder.select = (columns: string) => {
      selects.push({ table, columns });
      return builder;
    };
    builder.eq = () => builder;
    builder.single = async () => ({ data: table === 'orders' ? order : rider, error: null });
    return builder;
  });
}

describe('getOrderTrackingData — rider identity and tenant scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
    mocks.rpc.mockResolvedValue({ data: '2026-10-12T12:00:00.000Z', error: null });
    mocks.getTenantSlugFromHeaders.mockResolvedValue(null);
    mocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '', orderIds: [ORDER_A], phoneVerified: false },
    });
  });

  it('returns the formatted rider name and location for an assigned rider', async () => {
    const selects: SelectCall[] = [];
    installDb(makeOrder(), {
      name: 'Ravi Kumar',
      current_location: { lat: 24.7, lng: 85.0 },
      location_updated_at: '2026-10-12T11:59:00.000Z',
    }, selects);

    const res = await getOrderTrackingData(ORDER_A);

    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.riderName).toBe('Ravi K.');
    expect(res.riderLocation).toMatchObject({
      success: true,
      riderId: 'rider-1',
      location: { lat: 24.7, lng: 85.0 },
    });

    const riderSelect = selects.find((s) => s.table === 'riders');
    expect(riderSelect?.columns).toContain('name');
    const orderSelect = selects.find((s) => s.table === 'orders');
    expect(orderSelect?.columns).toContain('paid_at');
  });

  it('keeps a single-word rider name as-is', async () => {
    const selects: SelectCall[] = [];
    installDb(makeOrder(), {
      name: 'Ravi',
      current_location: { lat: 24.7, lng: 85.0 },
      location_updated_at: '2026-10-12T11:59:00.000Z',
    }, selects);

    const res = await getOrderTrackingData(ORDER_A);

    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.riderName).toBe('Ravi');
  });

  it('returns the rider name for delivered orders but no live location', async () => {
    const selects: SelectCall[] = [];
    installDb(makeOrder({ order_status: 'delivered' }), {
      name: 'Ravi Kumar',
      current_location: { lat: 24.7, lng: 85.0 },
      location_updated_at: '2026-10-12T11:59:00.000Z',
    }, selects);

    const res = await getOrderTrackingData(ORDER_A);

    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.riderName).toBe('Ravi K.');
    expect(res.riderLocation).toBeNull();
  });

  it('fails closed for an order outside the path tenant without querying riders', async () => {
    const selects: SelectCall[] = [];
    mocks.getTenantSlugFromHeaders.mockResolvedValue('tenant-a');
    mocks.requireTenant.mockResolvedValue({
      id: TENANT_A,
      slug: 'tenant-a',
      name: 'Tenant A',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
    installDb(makeOrder({ restaurant_id: TENANT_B }), {
      name: 'Ravi Kumar',
      current_location: { lat: 24.7, lng: 85.0 },
      location_updated_at: '2026-10-12T11:59:00.000Z',
    }, selects);

    const res = await getOrderTrackingData(ORDER_A);

    expect(res).toEqual({ success: false, reason: 'not_found' });
    expect(selects.some((s) => s.table === 'riders')).toBe(false);
  });

  it('returns riderName null when the rider row has no name', async () => {
    const selects: SelectCall[] = [];
    installDb(makeOrder(), {
      name: null,
      current_location: null,
      location_updated_at: null,
    }, selects);

    const res = await getOrderTrackingData(ORDER_A);

    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.riderName).toBeNull();
    expect(res.riderLocation).toMatchObject({ success: true, location: null });
  });
});
