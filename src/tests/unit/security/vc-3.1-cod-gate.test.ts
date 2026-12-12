import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { OrderInput } from '@/app/actions/orderActions';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockEq: vi.fn(),
  mockIn: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  codEnabled: true,
  prepaidOnly: false,
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn(),
    set: vi.fn(),
  }),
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
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

vi.mock('@/lib/license', () => ({
  enforceLicense: vi.fn().mockResolvedValue({ allowed: true }),
  getLicenseState: vi.fn().mockResolvedValue({ state: 'valid' }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn().mockReturnValue({ allowed: true }),
}));

/**
 * S3: COD is a per-tenant policy read from `restaurant_settings_v2`, and a
 * prepaid-only phone is refused per tenant. The old build-time env gate is
 * gone; the server action enforces the same rules the checkout bootstrap
 * displays.
 */
describe('S3: tenant COD and prepaid-only gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.codEnabled = true;
    mocks.prepaidOnly = false;

    mocks.mockFrom.mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.in = () => chain;
      chain.is = () => chain;
      chain.maybeSingle = () => {
        if (table === 'restaurants') return Promise.resolve({ data: { id: 'resto-1', restaurant_id: 'test-resto', latitude: 12.9, longitude: 77.6 }, error: null });
        if (table === 'app_settings') return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 10, resto_lat: 12.9, resto_lng: 77.6 }, error: null });
        if (table === 'restaurant_settings_v2') return Promise.resolve({ data: { cod_enabled: mocks.codEnabled }, error: null });
        if (table === 'customers') return Promise.resolve({ data: { prepaid_only: mocks.prepaidOnly }, error: null });
        return Promise.resolve({ data: null, error: null });
      };
      chain.single = () => {
        if (table === 'restaurants') return Promise.resolve({ data: { id: 'resto-1', restaurant_id: 'test-resto', latitude: 12.9, longitude: 77.6 }, error: null });
        if (table === 'restaurant_settings') return Promise.resolve({ data: { min_order_amount: 0, open_time: '00:00', close_time: '23:59' }, error: null });
        if (table === 'app_settings') return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 10, resto_lat: 12.9, resto_lng: 77.6 }, error: null });
        return Promise.resolve({ data: null, error: null });
      };
      chain.then = (resolve: (val: unknown) => void) => {
        if (table === 'menu_items') {
          return Promise.resolve({ data: [{ id: 'item-1', name: 'Burger', price: 200, is_available: true }], error: null }).then(resolve);
        }
        if (table === 'offers') {
          return Promise.resolve({ data: [], error: null }).then(resolve);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve);
      };
      return chain;
    });

    mocks.mockRpc.mockResolvedValue({
      data: [{ id: 'order-123', friendly_id: 'ORD-123' }],
      error: null,
    });
  });

  const input: OrderInput = {
    customer_name: 'Test Customer',
    customer_phone: '9876543210',
    delivery_address: '123 Test St, Bangalore',
    payment_method: 'cod',
    items: [{ id: 'item-1', quantity: 1 }],
    lat: 12.91,
    lng: 77.61,
  };

  it('rejects COD when the path tenant disables it, without creating the order', async () => {
    mocks.codEnabled = false;
    const { createOrder } = await import('@/app/actions/orderActions');

    const res = await createOrder(input);

    expect(res.success).toBe(false);
    expect(res.error?.toLowerCase()).toContain('cash on delivery is not available');
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('allows COD when the path tenant enables it', async () => {
    mocks.codEnabled = true;
    const { createOrder } = await import('@/app/actions/orderActions');

    const res = await createOrder(input);

    expect(res.success).toBe(true);
    expect(mocks.mockRpc).toHaveBeenCalledWith(
      'create_order_with_items',
      expect.objectContaining({
        p_order: expect.objectContaining({
          payment_method: 'cod',
          order_status: 'confirmed',
        }),
      }),
    );
  });

  it('refuses COD for a prepaid-only phone at that tenant', async () => {
    mocks.prepaidOnly = true;
    const { createOrder } = await import('@/app/actions/orderActions');

    const res = await createOrder(input);

    expect(res.success).toBe(false);
    expect(res.error?.toLowerCase()).toContain('not available for this phone');
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('still allows an online order for a prepaid-only phone', async () => {
    mocks.prepaidOnly = true;
    const { createOrder } = await import('@/app/actions/orderActions');

    const res = await createOrder({ ...input, payment_method: 'online' });

    expect(res.success).toBe(true);
    expect(mocks.mockRpc).toHaveBeenCalledWith(
      'create_order_with_items',
      expect.objectContaining({
        p_order: expect.objectContaining({ payment_method: 'online', order_status: 'created' }),
      }),
    );
  });
});
