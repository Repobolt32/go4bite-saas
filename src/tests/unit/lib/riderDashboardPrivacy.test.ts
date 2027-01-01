import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  tenantSelect: vi.fn(),
  tenantDb: vi.fn(),
}));

function chain(result: unknown) {
  const p = Promise.resolve(result);
  const proxy: unknown = new Proxy(() => proxy, {
    get: (_t, prop) => {
      if (prop === 'then' || prop === 'catch') return p[prop as keyof Promise<unknown>].bind(p);
      return proxy;
    },
  });
  return proxy;
}

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from, rpc: vi.fn() } }));
vi.mock('@/lib/tenantDb', () => ({ tenantDb: mocks.tenantDb }));
vi.mock('@/lib/logger', () => ({ logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { sanitizeRiderActiveOrder, fetchPendingReturns } from '@/lib/riderDashboardRead';

const RIDER = '00000000-0000-0000-0000-000000000001';
const TENANT = '11111111-1111-4111-8111-111111111111';

describe('#214 rider dashboard customer privacy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('exposes customer phone only when out_for_delivery and pickup is verified', () => {
    const base = {
      id: 'o1',
      order_status: 'out_for_delivery',
      customer_phone: '+919999999999',
      customer_arrival_at: '2027-01-01T10:00:00.000Z',
      customer_call_attempt_count: 2,
      customer_unavailable_case: { id: 'c1', status: 'active' },
    };
    expect(sanitizeRiderActiveOrder({ ...base, pickup_otp_verified_at: '2027-01-01T09:55:00.000Z' }).customer_phone).toBe('+919999999999');
    expect('customer_phone' in sanitizeRiderActiveOrder(base)).toBe(false);
    expect('customer_phone' in sanitizeRiderActiveOrder({ ...base, pickup_otp_verified_at: null })).toBe(false);
  });

  it('omits customer phone for pre-pickup and terminal statuses', () => {
    for (const status of ['preparing', 'ready', 'delivered', 'cancelled']) {
      const out = sanitizeRiderActiveOrder({
        id: 'o1',
        order_status: status,
        customer_phone: '+919999999999',
        pickup_otp_verified_at: '2027-01-01T09:55:00.000Z',
      });
      expect('customer_phone' in out).toBe(false);
    }
  });

  it('keeps the #214 arrival, call ledger and case fields in the rider payload', () => {
    const out = sanitizeRiderActiveOrder({
      id: 'o1',
      order_status: 'out_for_delivery',
      pickup_otp_verified_at: '2027-01-01T09:55:00.000Z',
      customer_arrival_at: '2027-01-01T10:00:00.000Z',
      customer_arrival_lat: 12.9,
      customer_arrival_lng: 77.6,
      customer_call_attempt_count: 2,
      customer_call_last_attempt_at: '2027-01-01T10:01:00.000Z',
      customer_unavailable_case: { id: 'c1', status: 'active' },
    });
    expect(out.customer_arrival_at).toBe('2027-01-01T10:00:00.000Z');
    expect(out.customer_call_attempt_count).toBe(2);
    expect(out.customer_unavailable_case).toEqual({ id: 'c1', status: 'active' });
  });

  it('scopes pending returns to the assigned rider tenant and carries customer identity', async () => {
    mocks.from.mockReturnValue(
      chain({
        data: { rider_memberships: [{ id: 'm1', restaurant_id: TENANT, status: 'active' }] },
        error: null,
      }),
    );
    mocks.tenantDb.mockReturnValue({ select: mocks.tenantSelect });
    const eq2 = vi.fn().mockResolvedValue({
      data: [
        {
          id: 'r1',
          order_id: 'o1',
          created_at: '2027-01-01T10:00:00.000Z',
          orders: {
            friendly_id: 'F-200',
            customer_name: 'Asha',
            customer_phone: '+919999999999',
            delivery_address: '12 Main St',
            cancelled_by: 'customer_unreachable',
            cancel_reason: null,
          },
        },
      ],
      error: null,
    });
    const eq1 = vi.fn().mockReturnValue({ eq: eq2 });
    mocks.tenantSelect.mockReturnValue({ eq: eq1 });

    const rows = await fetchPendingReturns(RIDER);
    expect(mocks.tenantDb).toHaveBeenCalledWith(TENANT);
    expect(mocks.tenantSelect).toHaveBeenCalledWith(
      'order_returns',
      expect.stringContaining('orders('),
    );
    expect(eq1).toHaveBeenCalledWith('rider_id', RIDER);
    expect(eq2).toHaveBeenCalledWith('status', 'pending');
    expect(rows).toEqual([
      {
        returnId: 'r1',
        orderId: 'o1',
        createdAt: '2027-01-01T10:00:00.000Z',
        friendlyId: 'F-200',
        customerName: 'Asha',
        customerPhone: '+919999999999',
        deliveryAddress: '12 Main St',
        cancelledBy: 'customer_unreachable',
        cancelReason: null,
      },
    ]);
  });
});
