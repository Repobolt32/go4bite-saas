// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsRouteDataForAddress: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn() }),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'tenant-a',
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: vi.fn().mockResolvedValue({ success: true, session: { phone: '9876543210', orderIds: [] } }),
  signCustomerSession: vi.fn().mockResolvedValue('token'),
  verifyAdminSession: vi.fn().mockResolvedValue({ success: false }),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: mocks.getGoogleMapsRouteData,
  getGoogleMapsRouteDataForAddress: mocks.getGoogleMapsRouteDataForAddress,
}));

vi.mock('@/lib/license', () => ({
  getLicenseState: vi.fn().mockResolvedValue('active'),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn().mockReturnValue({ allowed: true }),
}));

import { quoteOrder, type OrderInput } from '@/app/actions/orderActions';

function stubDb() {
  mocks.mockFrom.mockImplementation((table: string) => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.in = () => chain;
    chain.is = () => chain;
    chain.maybeSingle = () => {
      if (table === 'restaurant_settings_v2') {
        return Promise.resolve({
          data: {
            delivery_enabled: true,
            max_delivery_radius: 25,
            min_order_amount: 0,
            open_time: null,
            close_time: null,
          },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    };
    chain.single = () => {
      if (table === 'app_settings') {
        return Promise.resolve({
          data: {
            delivery_fee_upto_2_km: 30,
            delivery_fee_upto_3_km: 35,
            delivery_fee_upto_5_km: 45,
            delivery_fee_after_5_base: 15,
            delivery_fee_after_5_per_km: 7,
          },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    };
    chain.then = (resolve: (val: unknown) => void) => {
      if (table === 'menu_items') {
        return Promise.resolve({ data: [{ id: 'item-1', name: 'Dish', price: 200, is_available: true }], error: null }).then(resolve);
      }
      return Promise.resolve({ data: [], error: null }).then(resolve);
    };
    return chain;
  });
}

const input: OrderInput = {
  customer_name: 'Attacker',
  customer_phone: '9876543210',
  delivery_address: '15 km away address, Test City',
  payment_method: 'cod',
  items: [{ id: 'item-1', quantity: 1 }],
  lat: 24.8001, // ~20 m from the restaurant (proximity-override zone)
  lng: 85.0,
};

describe('VC-5.1: delivery fee follows the verified address, not a spoofed pin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubDb();
  });

  it('prices from the verified address distance when the pin is at the restaurant but the address is 15 km away', async () => {
    // Pin triggers the 0.01 km proximity override (₹30 slab)…
    mocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 0.01, durationSeconds: 60, polyline: null });
    // …but the typed address is really 15 km away.
    mocks.getGoogleMapsRouteDataForAddress.mockResolvedValue({ distanceKm: 15, durationSeconds: 1800, polyline: 'abc' });

    const res = await quoteOrder(input);

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.distance_km).toBeCloseTo(15, 5);
      // 15 + ceil(15)*7 = 120, never the ₹30 cheat slab.
      expect(res.data.delivery_fee).toBe(120);
    }
  });

  it('keeps the cheap fee when the address genuinely corroborates the pin', async () => {
    mocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 0.01, durationSeconds: 60, polyline: null });
    mocks.getGoogleMapsRouteDataForAddress.mockResolvedValue({ distanceKm: 0.02, durationSeconds: 60, polyline: null });

    const res = await quoteOrder(input);

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.delivery_fee).toBe(30);
    }
  });

  it('fails closed when a suspiciously cheap pin cannot be verified against the address', async () => {
    mocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 0.01, durationSeconds: 60, polyline: null });
    mocks.getGoogleMapsRouteDataForAddress.mockResolvedValue(null);

    const res = await quoteOrder(input);

    expect(res.success).toBe(false);
    if (!res.success) expect(res.error).toMatch(/verif/i);
  });
});
