import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OrderInput } from '@/app/actions/orderActions';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockEq: vi.fn(),
  mockIn: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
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

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: vi.fn().mockResolvedValue({ success: true, session: { phone: '9876543210', orderIds: [] } }),
  signCustomerSession: vi.fn().mockResolvedValue('token'),
  verifyAdminSession: vi.fn().mockResolvedValue({ success: false }),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

vi.mock('@/lib/license', () => ({
  enforceLicense: vi.fn().mockResolvedValue({ allowed: true }),
  getLicenseState: vi.fn().mockResolvedValue({ state: 'valid' }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn().mockReturnValue({ allowed: true }),
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: vi.fn(async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

describe('VC-3.1: Server-side COD Gate', () => {
  const originalEnv = process.env.NEXT_PUBLIC_ENABLE_COD;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.NEXT_PUBLIC_ENABLE_COD;

    mocks.mockFrom.mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.in = () => chain;
      chain.is = () => chain;
      chain.maybeSingle = () => {
        if (table === 'restaurants') return Promise.resolve({ data: { id: 'resto-1', restaurant_id: 'test-resto' }, error: null });
        if (table === 'app_settings') return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 10, resto_lat: 12.9, resto_lng: 77.6 }, error: null });
        return Promise.resolve({ data: null, error: null });
      };
      chain.single = () => {
        if (table === 'restaurants') return Promise.resolve({ data: { id: 'resto-1', restaurant_id: 'test-resto' }, error: null });
        if (table === 'restaurant_settings') return Promise.resolve({ data: { min_order_amount: 0, open_time: '00:00', close_time: '23:59' }, error: null });
        if (table === 'app_settings') return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 10, resto_lat: 12.9, resto_lng: 77.6 }, error: null });
        return Promise.resolve({ data: null, error: null });
      };
      // For Promise.all on queries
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
      data: 'order-123',
      error: null,
    });
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.NEXT_PUBLIC_ENABLE_COD = originalEnv;
    } else {
      delete process.env.NEXT_PUBLIC_ENABLE_COD;
    }
  });

  it('rejects COD order when NEXT_PUBLIC_ENABLE_COD is unset or false', async () => {
    const { createOrder } = await import('@/app/actions/orderActions');

    const input: OrderInput = {
      customer_name: 'Test Customer',
      customer_phone: '9876543210',
      delivery_address: '123 Test St, Bangalore',
      payment_method: 'cod',
      items: [{ id: 'item-1', quantity: 1 }],
      lat: 12.91,
      lng: 77.61,
    };

    process.env.NEXT_PUBLIC_ENABLE_COD = 'false';
    const res = await createOrder(input);

    expect(res.success).toBe(false);
    expect(res.error?.toLowerCase()).toContain('cash on delivery unavailable');
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('allows COD order when NEXT_PUBLIC_ENABLE_COD is true', async () => {
    const { createOrder } = await import('@/app/actions/orderActions');

    const input: OrderInput = {
      customer_name: 'Test Customer',
      customer_phone: '9876543210',
      delivery_address: '123 Test St, Bangalore',
      payment_method: 'cod',
      items: [{ id: 'item-1', quantity: 1 }],
      lat: 12.91,
      lng: 77.61,
    };

    process.env.NEXT_PUBLIC_ENABLE_COD = 'true';
    const res = await createOrder(input);

    expect(res.success).toBe(true);
    expect(mocks.mockRpc).toHaveBeenCalledWith(
      'create_order_with_items',
      expect.objectContaining({
        p_order: expect.objectContaining({
          payment_method: 'cod',
          order_status: 'confirmed',
        }),
      })
    );
  });
});
