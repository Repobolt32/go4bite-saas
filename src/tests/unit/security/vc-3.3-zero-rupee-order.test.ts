// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { validateOfferConfig } from '@/lib/offers';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn() }),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/tenant', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant')>('@/lib/tenant');
  return {
    ...actual,
    getTenantSlugFromHeaders: vi.fn().mockResolvedValue('test-slug'),
    requireTenant: vi.fn().mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      slug: 'test-slug',
      name: 'Test Restaurant',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    }),
  };
});

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: vi.fn().mockResolvedValue({ success: true, session: { phone: '9876543210', orderIds: [] } }),
  signCustomerSession: vi.fn().mockResolvedValue('token'),
  verifyAdminSession: vi.fn().mockResolvedValue({ success: false }),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2, durationSeconds: 300 }),
}));

vi.mock('@/lib/license', () => ({
  getLicenseState: vi.fn().mockResolvedValue('active'),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn().mockReturnValue({ allowed: true }),
}));

import { createOrder, type OrderInput } from '@/app/actions/orderActions';

describe('VC-3.3: Zero-rupee COD order guard & 100% offer rejection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_ENABLE_COD = 'true';
  });

  it('rejects 100% discount offer in validateOfferConfig', () => {
    const result = validateOfferConfig('discount_percent', { percent: 100 });
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/between 1 and 99|cannot be 100/i);
  });

  it('refuses to create a confirmed COD order when finalTotal <= 0', async () => {
    // Setup a 100% discount or 0 price item resulting in total <= 0
    mocks.mockFrom.mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.in = () => chain;
      chain.is = () => chain;
      chain.maybeSingle = () => {
        if (table === 'restaurants') return Promise.resolve({ data: { id: 'resto-1', restaurant_id: 'test', latitude: 12.9, longitude: 77.6 }, error: null });
        if (table === 'app_settings') return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 10, resto_lat: 12.9, resto_lng: 77.6 }, error: null });
        return Promise.resolve({ data: null, error: null });
      };
      chain.single = () => {
        if (table === 'restaurants') return Promise.resolve({ data: { id: 'resto-1', restaurant_id: 'test', latitude: 12.9, longitude: 77.6 }, error: null });
        if (table === 'restaurant_settings') return Promise.resolve({ data: { min_order_amount: 0, open_time: '00:00', close_time: '23:59' }, error: null });
        if (table === 'app_settings') return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 10, resto_lat: 12.9, resto_lng: 77.6 }, error: null });
        return Promise.resolve({ data: null, error: null });
      };
      chain.then = (resolve: (val: unknown) => void) => {
        if (table === 'menu_items') {
          return Promise.resolve({ data: [{ id: 'item-free', name: 'Free Water', price: 0, is_available: true }], error: null }).then(resolve);
        }
        if (table === 'offers') {
          return Promise.resolve({ data: [], error: null }).then(resolve);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve);
      };
      return chain;
    });

    const input: OrderInput = {
      customer_name: 'Attacker',
      customer_phone: '9876543210',
      delivery_address: '123 Street',
      payment_method: 'cod',
      items: [{ id: 'item-free', quantity: 1 }],
      lat: 12.91,
      lng: 77.61,
    };

    const res = await createOrder(input);

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/total must be greater than zero|invalid order total/i);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });
});
