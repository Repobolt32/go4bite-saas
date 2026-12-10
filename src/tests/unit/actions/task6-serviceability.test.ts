import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { OrderInput } from '@/app/actions/orderActions';
import { clearTripRouteCaches } from '@/lib/tripRouteCache';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockEq: vi.fn(),
  mockNeq: vi.fn(),
  mockIn: vi.fn(),
  mockInsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockMaybeSingle: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

const distanceMocks = vi.hoisted(() => ({
  getGoogleMapsRouteData: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
  signCustomerSession: authMocks.signCustomerSession,
  verifyAdminSession: authMocks.verifyAdminSession,
}));

vi.mock('jose', () => ({
  jwtVerify: vi.fn(() => Promise.resolve()),
}));

const credMocks = vi.hoisted(() => ({
  getDeploymentTenantId: vi.fn(async (): Promise<string | null> => '11111111-1111-4111-8111-111111111111'),
  resolveRazorpayCredentials: vi.fn(async () => ({
    keyId: 'rzp_test_unit',
    keySecret: 'test_secret',
    webhookSecret: 'whsec_test',
  })),
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  PaymentTenantError: class PaymentTenantError extends Error {
    constructor(m: string) {
      super(m);
      this.name = 'PaymentTenantError';
    }
  },
  getDeploymentTenantId: credMocks.getDeploymentTenantId,
  resolveRazorpayCredentials: credMocks.resolveRazorpayCredentials,
}));

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: vi.fn(async () => ({ orders: { create: vi.fn() } })),
}));

vi.mock('razorpay/dist/utils/razorpay-utils', () => ({
  validatePaymentVerification: vi.fn(() => true),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    set: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
  }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: distanceMocks.getGoogleMapsRouteData,
}));

import { createOrder } from '@/app/actions/orderActions';

describe('Task 6: Enforce serviceability server-side', () => {
  let currentTable = '';

  const validInput: OrderInput = {
    customer_name: 'Test User',
    customer_phone: '1234567890',
    delivery_address: '123 Test St',
    items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: 2 }],
    total_amount: 400,
    payment_method: 'online',
    lat: 24.79,
    lng: 85.01,
  } as unknown as OrderInput;

  const chain = {
    select: mocks.mockSelect,
    insert: mocks.mockInsert,
    update: mocks.mockUpdate,
    eq: mocks.mockEq,
    neq: mocks.mockNeq,
    in: mocks.mockIn,
    single: mocks.mockSingle,
    maybeSingle: mocks.mockMaybeSingle,
  };

  beforeEach(() => {
    clearTripRouteCaches();
    currentTable = '';
    mocks.mockFrom.mockReset();
    mocks.mockSelect.mockReset();
    mocks.mockInsert.mockReset();
    mocks.mockUpdate.mockReset();
    mocks.mockEq.mockReset();
    mocks.mockNeq.mockReset();
    mocks.mockIn.mockReset();
    mocks.mockSingle.mockReset();
    mocks.mockMaybeSingle.mockReset();
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    mocks.mockRpc.mockReset();
    distanceMocks.getGoogleMapsRouteData.mockReset();
    authMocks.verifyCustomerSession.mockReset();
    authMocks.signCustomerSession.mockReset();

    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '1234567890', orderIds: ['order-1'] } });
    authMocks.signCustomerSession.mockResolvedValue('mock-jwt-token');

    mocks.mockFrom.mockImplementation((table: string) => {
      currentTable = table;
      return chain;
    });
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockNeq.mockReturnValue(chain);

    mocks.mockEq.mockImplementation(() => {
      if (currentTable === 'offers') {
        return Promise.resolve({ data: [], error: null });
      }
      return chain;
    });

    mocks.mockIn.mockImplementation(() => {
      if (currentTable === 'menu_items') {
        return Promise.resolve({ data: [{ id: 'item1', price: 200 }], error: null });
      }
      return chain;
    });

    // Default: restaurant online, app_settings with delivery enabled and 10km radius
    mocks.mockSingle.mockImplementation(() => {
      if (currentTable === 'restaurant_settings') {
        return Promise.resolve({ data: { online_status: true }, error: null });
      }
      if (currentTable === 'app_settings') {
        return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 10 }, error: null });
      }
      return Promise.resolve({ data: { id: 'order-1' }, error: null });
    });

    mocks.mockRpc.mockResolvedValue({ data: 'order-1', error: null });
    distanceMocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 });
  });

  it('should reject order when delivery_enabled is false', async () => {
    mocks.mockSingle.mockImplementation(() => {
      if (currentTable === 'restaurant_settings') {
        return Promise.resolve({ data: { online_status: true }, error: null });
      }
      if (currentTable === 'app_settings') {
        return Promise.resolve({ data: { delivery_enabled: false, max_delivery_radius: 10 }, error: null });
      }
      return Promise.resolve({ data: { id: 'order-1' }, error: null });
    });

    const result = await createOrder(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Delivery is currently disabled. Please check back later.');
  });

  it('should reject order when distance exceeds max_delivery_radius', async () => {
    distanceMocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 15, durationSeconds: 900 });

    mocks.mockSingle.mockImplementation(() => {
      if (currentTable === 'restaurant_settings') {
        return Promise.resolve({ data: { online_status: true }, error: null });
      }
      if (currentTable === 'app_settings') {
        return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 10 }, error: null });
      }
      return Promise.resolve({ data: { id: 'order-1' }, error: null });
    });

    const result = await createOrder(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Delivery address is outside our service area.');
  });

  it('should reject order when distance is unknown (Google Maps route data cannot be retrieved)', async () => {
    distanceMocks.getGoogleMapsRouteData.mockResolvedValue(null);

    mocks.mockSingle.mockImplementation(() => {
      if (currentTable === 'restaurant_settings') {
        return Promise.resolve({ data: { online_status: true }, error: null });
      }
      if (currentTable === 'app_settings') {
        return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 5 }, error: null });
      }
      return Promise.resolve({ data: { id: 'order-1' }, error: null });
    });

    const result = await createOrder(validInput);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unable to calculate delivery route. Please try again.');
  });

  it('should succeed when delivery is enabled and distance is within radius', async () => {
    distanceMocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 3, durationSeconds: 300 });

    mocks.mockSingle.mockImplementation(() => {
      if (currentTable === 'restaurant_settings') {
        return Promise.resolve({ data: { online_status: true }, error: null });
      }
      if (currentTable === 'app_settings') {
        return Promise.resolve({ data: { delivery_enabled: true, max_delivery_radius: 10 }, error: null });
      }
      return Promise.resolve({ data: { id: 'order-1' }, error: null });
    });

    const result = await createOrder(validInput);
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe('order-1');
  });

  it('should degrade gracefully when app_settings row is missing (treat as enabled, no radius limit)', async () => {
    // This ensures existing tests without app_settings mocks don't break
    distanceMocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 50, durationSeconds: 3000 });

    mocks.mockSingle.mockImplementation(() => {
      if (currentTable === 'restaurant_settings') {
        return Promise.resolve({ data: { online_status: true }, error: null });
      }
      if (currentTable === 'app_settings') {
        return Promise.resolve({ data: null, error: { message: 'Row not found' } });
      }
      return Promise.resolve({ data: { id: 'order-1' }, error: null });
    });

    const result = await createOrder(validInput);
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe('order-1');
  });
});
