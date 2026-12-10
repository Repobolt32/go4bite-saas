import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OrderInput } from '@/app/actions/orderActions';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ITEM_ID = '33333333-3333-4333-8333-333333333333';
const EXISTING_ORDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SHARED_KEY = 'shared-idempotency-key';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  cookieSet: vi.fn(),
}));

const credMocks = vi.hoisted(() => ({
  getDeploymentTenantId: vi.fn(async (): Promise<string | null> => '11111111-1111-4111-8111-111111111111'),
  resolveRazorpayCredentials: vi.fn(async () => ({
    keyId: 'rzp_test_unit',
    keySecret: 'test_secret',
    webhookSecret: 'whsec_test',
  })),
}));

const tenantMocks = vi.hoisted(() => ({
  getTenantSlugFromHeaders: vi.fn(async (): Promise<string | null> => null),
  requireTenant: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: vi.fn().mockResolvedValue({ success: false }),
  signCustomerSession: vi.fn().mockResolvedValue('signed-customer-jwt'),
  verifyAdminSession: vi.fn().mockResolvedValue({ success: false }),
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  PaymentTenantError: class PaymentTenantError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'PaymentTenantError';
    }
  },
  getDeploymentTenantId: credMocks.getDeploymentTenantId,
  resolveRazorpayCredentials: credMocks.resolveRazorpayCredentials,
}));

vi.mock('@/lib/tenant', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant')>('@/lib/tenant');
  return {
    ...actual,
    getTenantSlugFromHeaders: tenantMocks.getTenantSlugFromHeaders,
    requireTenant: tenantMocks.requireTenant,
  };
});

vi.mock('@/lib/license', () => ({
  getLicenseState: vi.fn().mockResolvedValue('active'),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
  getGoogleMapsRouteDataForAddress: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/restoLocation', () => ({
  getRestoCoordinatesFromDb: vi.fn().mockResolvedValue({ lat: 24.8, lng: 85.0 }),
}));

vi.mock('@/lib/deliveryFeeConfig', () => ({
  deliveryFeeConfigFromRow: vi.fn(() => ({})),
}));

vi.mock('@/lib/deliveryFee', () => ({
  calculateDeliveryFee: vi.fn(() => 35),
}));

vi.mock('@/lib/validation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/validation')>();
  return {
    ...actual,
    isWithinOperatingHours: vi.fn(() => true),
  };
});

vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue(new Headers()),
  cookies: vi.fn().mockResolvedValue({
    set: mocks.cookieSet,
    get: vi.fn(),
    delete: vi.fn(),
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

import { createOrder } from '@/app/actions/orderActions';

type Filter = { column: string; value: unknown };
let orderFilters: Filter[] = [];
let existingOrderLookupEnabled = false;

function ordersBuilder() {
  orderFilters = [];
  const chain = {
    eq(column: string, value: unknown) {
      orderFilters.push({ column, value });
      return chain;
    },
    maybeSingle: async () => {
      if (!existingOrderLookupEnabled) return { data: null, error: null };
      const tenant = orderFilters.find((f) => f.column === 'restaurant_id')?.value;
      const key = orderFilters.find((f) => f.column === 'idempotency_key')?.value;
      if (tenant === TENANT_A && key === SHARED_KEY) {
        return {
          data: { id: EXISTING_ORDER_ID, customer_name: 'Tenant A Customer', total_amount: 235 },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };
  return { select: () => chain };
}

function installDb() {
  mocks.mockFrom.mockImplementation((table: string) => {
    if (table === 'orders') return ordersBuilder();
    if (table === 'menu_items') {
      return {
        select: () => ({
          eq: () => ({
            in: () =>
              Promise.resolve({
                data: [{ id: ITEM_ID, price: 200, name: 'Paneer Bowl' }],
                error: null,
              }),
          }),
        }),
      };
    }
    if (table === 'offers') {
      return {
        select: () => ({
          eq: () => Promise.resolve({ data: [], error: null }),
        }),
      };
    }
    if (table === 'restaurant_settings' || table === 'restaurant_profile' || table === 'app_settings') {
      return {
        select: () => ({
          eq: () => ({
            single: () => Promise.resolve({ data: null, error: null }),
            maybeSingle: () => Promise.resolve({ data: null, error: null }),
          }),
        }),
      };
    }
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: null }),
          single: () => Promise.resolve({ data: null, error: null }),
        }),
      }),
    };
  });
}

const VALID_INPUT: OrderInput = {
  customer_name: 'Asha',
  customer_phone: '9876543210',
  delivery_address: '42 Garden Road, Test City',
  items: [
    {
      id: ITEM_ID,
      name: 'Paneer Bowl',
      price: 200,
      category: 'Main Course',
      tags: [],
      is_available: true,
      quantity: 1,
    },
  ],
  total_amount: 235,
  payment_method: 'cod',
  lat: 24.81,
  lng: 85.01,
};

describe('S1-01: createOrder tenant ownership', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DELIVERY_CODE_SECRET = 'unit-delivery-code-secret-32chars!';
    process.env.PICKUP_OTP_SECRET = 'unit-pickup-secret-32chars!!!!!!!!';
    process.env.JWT_SECRET = 'unit-jwt-secret-32chars!!!!!!!!!!!';
    process.env.NEXT_PUBLIC_ENABLE_COD = 'true';
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-bridge';

    existingOrderLookupEnabled = false;
    tenantMocks.getTenantSlugFromHeaders.mockResolvedValue(null);
    credMocks.getDeploymentTenantId.mockResolvedValue(TENANT_A);
    installDb();
    mocks.mockRpc.mockImplementation(async (_fn: string, args: { p_order: { id?: string } }) => ({
      data: args.p_order.id ?? 'fallback-id',
      error: null,
    }));
  });

  afterEach(() => {
    process.env = { ...prevEnv };
  });

  it('refuses order creation when no tenant can be resolved', async () => {
    tenantMocks.getTenantSlugFromHeaders.mockResolvedValue(null);
    credMocks.getDeploymentTenantId.mockResolvedValue(null);

    const result = await createOrder(VALID_INPUT);

    expect(result.success).toBe(false);
    expect(result.error).toContain('restaurant could not be resolved');
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('refuses a payload restaurant_id that disagrees with the request tenant', async () => {
    const result = await createOrder({
      ...VALID_INPUT,
      restaurant_id: TENANT_B,
    } as OrderInput & { restaurant_id: string });

    expect(result.success).toBe(false);
    expect(result.error).toContain('does not match the request tenant');
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('refuses a malformed payload restaurant_id', async () => {
    const result = await createOrder({
      ...VALID_INPUT,
      restaurant_id: 42,
    } as unknown as OrderInput);

    expect(result.success).toBe(false);
    expect(result.error).toContain('Invalid restaurant in order payload');
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('passes the server tenant as p_restaurant_id and never puts it in p_order', async () => {
    const result = await createOrder(VALID_INPUT);

    expect(result.success).toBe(true);
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    const [fnName, rpcArgs] = mocks.mockRpc.mock.calls[0];
    expect(fnName).toBe('create_order_with_items');
    expect(rpcArgs.p_restaurant_id).toBe(TENANT_A);
    expect(rpcArgs.p_order.restaurant_id).toBeUndefined();
  });

  it('does not replay tenant A\'s idempotency key into tenant B', async () => {
    tenantMocks.getTenantSlugFromHeaders.mockResolvedValue(null);
    credMocks.getDeploymentTenantId.mockResolvedValue(TENANT_B);
    existingOrderLookupEnabled = true;

    const result = await createOrder({ ...VALID_INPUT, idempotency_key: SHARED_KEY });

    expect(result.success).toBe(true);
    // Tenant B must create its own order instead of returning tenant A's row.
    expect(result.data?.id).not.toBe(EXISTING_ORDER_ID);
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(mocks.mockRpc.mock.calls[0][1].p_restaurant_id).toBe(TENANT_B);
    // The pre-check asked the DB for (restaurant_id, idempotency_key), in that order.
    expect(orderFilters.map((f) => f.column)).toEqual(['restaurant_id', 'idempotency_key']);
    expect(orderFilters[0].value).toBe(TENANT_B);
  });

  it('replays an existing order within the same tenant', async () => {
    credMocks.getDeploymentTenantId.mockResolvedValue(TENANT_A);
    existingOrderLookupEnabled = true;

    const result = await createOrder({ ...VALID_INPUT, idempotency_key: SHARED_KEY });

    expect(result.success).toBe(true);
    expect(result.data?.id).toBe(EXISTING_ORDER_ID);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });
});
