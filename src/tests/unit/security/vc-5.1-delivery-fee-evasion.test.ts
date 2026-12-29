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

// Apex deployment bridge: this suite is about route pricing, not tenant
// resolution. The bridge tenant has its own coordinates below.
vi.mock('@/lib/requestTenant', () => ({
  resolveOrderTenant: vi.fn(async () => ({ tenantId: 'tenant-A', source: 'bridge' })),
  resolveReadTenant: vi.fn(async () => ({ ok: true, tenantId: 'tenant-A', source: 'bridge' })),
  resolveOrderTenantId: vi.fn(async () => 'tenant-A'),
  getRequestTenant: vi.fn(async () => ({ kind: 'apex' })),
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: vi.fn().mockResolvedValue({ success: true, session: { phone: '9876543210', orderIds: [] } }),
  signCustomerSession: vi.fn().mockResolvedValue('token'),
  verifyAdminSession: vi.fn().mockResolvedValue({ success: false }),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: mocks.getGoogleMapsRouteData,
  getGoogleMapsRouteDataForAddress: mocks.getGoogleMapsRouteDataForAddress,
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
      if (table === 'restaurants') {
        return Promise.resolve({ data: { latitude: 24.79, longitude: 85.0 }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    };
    chain.single = () => {
      if (table === 'restaurant_settings') {
        return Promise.resolve({ data: { min_order_amount: 0, open_time: '00:00', close_time: '23:59' }, error: null });
      }
      if (table === 'app_settings') {
        return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 25 }, error: null });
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
    // Pin triggers the 0.01 km proximity override (₹20 floor)…
    mocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 0.01, durationSeconds: 60, polyline: null });
    // …but the typed address is really 15 km away.
    mocks.getGoogleMapsRouteDataForAddress.mockResolvedValue({ distanceKm: 15, durationSeconds: 1800, polyline: 'abc' });

    const res = await quoteOrder(input);

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.distance_km).toBeCloseTo(15, 5);
      // ceil(15) × ₹12 = 180, never the ₹20 proximity-pin cheat.
      expect(res.data.delivery_fee).toBe(180);
    }
  });

  it('keeps the cheap fee when the address genuinely corroborates the pin', async () => {
    mocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 0.01, durationSeconds: 60, polyline: null });
    mocks.getGoogleMapsRouteDataForAddress.mockResolvedValue({ distanceKm: 0.02, durationSeconds: 60, polyline: null });

    const res = await quoteOrder(input);

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.delivery_fee).toBe(20);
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
