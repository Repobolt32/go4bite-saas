import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

const TENANT = '33333333-3333-4333-8333-333333333333';

vi.mock('@/lib/auth', () => ({
  verifyRiderToken: vi.fn().mockResolvedValue({
    success: true,
    session: { id: 'rider-uuid-1', name: 'Test Rider', phone: '9999999999', restaurantId: TENANT },
  }),
}));

vi.mock('@/lib/tenant', () => ({
  getTenantSlugFromHeaders: vi.fn(async () => null),
  resolveTenantBySlug: vi.fn(async () => null),
  resolveRiderTenantId: vi.fn(async () => TENANT),
  requireTenantId: vi.fn(async () => TENANT),
}));

vi.mock('@/lib/restoCoordinates', () => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 12.92, lng: 77.62 }),
}));

describe('VC-4.3: Rider PII Over-collection in getOffersForRider', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') {
        const orderChain: Record<string, unknown> = {};
        orderChain.select = () => orderChain;
        orderChain.eq = () => orderChain;
        orderChain.is = () => orderChain;
        orderChain.in = () => orderChain;
        orderChain.not = () => orderChain;
        orderChain.limit = () => Promise.resolve({ data: [], error: null });
        orderChain.order = () => Promise.resolve({
          data: [
            {
              id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
              customer_name: 'Alice Victim',
              customer_phone: '9876543210',
              delivery_address: 'Flat 402, Secret Apartments, Bangalore',
              items: [{ id: 'dish-1', name: 'Biryani', quantity: 2, price: 300 }],
              notes: 'Leave at back door',
              razorpay_order_id: 'order_secret_123',
              razorpay_payment_id: 'pay_secret_456',
              order_status: 'ready',
              rider_id: null,
              lat: 12.93,
              lng: 77.63,
              distance_km: 3.5,
              duration_seconds: 600,
              prep_deadline: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
              created_at: new Date().toISOString(),
              rapido_booked_at: null,
            },
          ],
          error: null,
        });
        return orderChain;
      }
      if (table === 'rider_offer_rejections' || table === 'order_returns') {
        // tenantDb prepends .eq('restaurant_id', …) before the action's filters.
        const chain: Record<string, unknown> = {};
        chain.select = () => chain;
        chain.eq = () => chain;
        chain.in = () => chain;
        chain.not = () => chain;
        chain.order = () => chain;
        chain.limit = () => chain;
        chain.then = (resolve: (v: unknown) => void) =>
          Promise.resolve({ data: [], error: null }).then(resolve);
        return chain;
      }
      if (table === 'riders') {
        return {
          select: () => ({
            eq: () => ({
              single: () => Promise.resolve({
                data: { is_online: true, is_active: true, token_version: 0 },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            single: () => Promise.resolve({ data: null, error: null }),
          }),
        }),
      };
    });
  });

  it('projects only offer-card allowlist fields and strips all customer PII pre-acceptance', async () => {
    const { getOffersForRider } = await import('@/app/actions/riderActions.server');

    const res = await getOffersForRider('valid-token');

    expect(res.success).toBe(true);
    expect(res.data).toBeDefined();
    expect(res.data!.length).toBeGreaterThan(0);

    const offer = res.data![0] as Record<string, unknown>;

    // Assert that sensitive PII fields are NOT present
    expect(offer).not.toHaveProperty('customer_name');
    expect(offer).not.toHaveProperty('customer_phone');
    expect(offer).not.toHaveProperty('delivery_address');
    expect(offer).not.toHaveProperty('items');
    expect(offer).not.toHaveProperty('notes');
    expect(offer).not.toHaveProperty('razorpay_order_id');
    expect(offer).not.toHaveProperty('razorpay_payment_id');

    // Assert that only allowed offer-card fields are present
    const allowedKeys = new Set([
      'id',
      'distance_km',
      'duration_seconds',
      'order_status',
      'prep_deadline',
      'created_at',
      'lat',
      'lng',
      'pickup_area',
      'rider_id',
    ]);

    for (const key of Object.keys(offer)) {
      expect(allowedKeys.has(key)).toBe(true);
    }
  });
});
