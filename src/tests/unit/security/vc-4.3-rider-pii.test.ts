import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('@/lib/auth', () => ({
  verifyRiderToken: vi.fn().mockResolvedValue({
    success: true,
    session: { id: 'rider-uuid-1', name: 'Test Rider', phone: '9999999999' },
  }),
}));

vi.mock('@/lib/restoCoordinates', () => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 12.92, lng: 77.62 }),
}));

vi.mock('@/lib/batchingConfig', () => ({
  isAutomaticBatchingEnabled: vi.fn().mockResolvedValue(true),
  batchingEnabledFromRow: vi.fn().mockReturnValue(true),
  DEFAULT_BATCHING_ENABLED: true,
}));

import { getOffersForRider } from '@/app/actions/riderActions.server';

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
      if (table === 'rider_offer_rejections') {
        // tenantDb adds a restaurant_id predicate before the rider predicate.
        const rejectionChain: Record<string, unknown> = { eq: () => rejectionChain };
        rejectionChain.then = (resolve: (v: unknown) => void) =>
          resolve({ data: [], error: null });
        return { select: () => rejectionChain };
      }
      if (table === 'riders') {
        return {
          select: () => ({
            eq: () => ({
              single: () => Promise.resolve({
                data: {
                  is_online: true,
                  is_active: true,
                  token_version: 0,
                  rider_memberships: [
                    {
                      id: 'membership-a',
                      restaurant_id: '11111111-1111-4111-8111-111111111111',
                      status: 'active',
                    },
                  ],
                },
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
      'rider_earning',
    ]);

    for (const key of Object.keys(offer)) {
      expect(allowedKeys.has(key)).toBe(true);
    }
  });
});
