import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OrderInput } from '@/app/actions/orderActions';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  cookieSet: vi.fn(),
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
  PaymentTenantError: class PaymentTenantError extends Error {},
  getDeploymentTenantId: vi.fn().mockResolvedValue('11111111-1111-4111-8111-111111111111'),
  resolveRazorpayCredentials: vi.fn(),
}));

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
  deliveryFeeConfigFromRow: vi.fn(() => ({ perKmRate: 12 })),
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

const ITEM_ID = '33333333-3333-4333-8333-333333333333';

function installPermissiveDb() {
  mocks.mockFrom.mockImplementation((table: string) => {
    if (table === 'menu_items') {
      return {
        select: () => ({
          eq: () => ({
            in: () => Promise.resolve({ data: [{ id: ITEM_ID, price: 200, name: 'Paneer Bowl' }], error: null }),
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
      select: () => {
        const chain: Record<string, unknown> = {};
        chain.eq = () => chain;
        chain.in = () => Promise.resolve({ data: [], error: null });
        chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
        chain.single = () => Promise.resolve({ data: null, error: null });
        return chain;
      },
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
      quantity: 2,
    },
  ],
  total_amount: 435,
  payment_method: 'cod',
  lat: 24.81,
  lng: 85.01,
};

describe('Task 3.2 (unit): orderActions WhatsApp consent handling', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DELIVERY_CODE_SECRET = 'unit-delivery-code-secret-32chars!';
    process.env.PICKUP_OTP_SECRET = 'unit-pickup-secret-32chars!!!!!!!!';
    process.env.JWT_SECRET = 'unit-jwt-secret-32chars!!!!!!!!!!!';
    process.env.NEXT_PUBLIC_ENABLE_COD = 'true';
    installPermissiveDb();
    mocks.mockRpc.mockImplementation(async (_fn: string, args: { p_order: { id?: string } }) => ({
      data: args.p_order.id ?? 'fallback-id',
      error: null,
    }));
  });

  afterEach(() => {
    process.env = { ...prevEnv };
  });

  it('passes whatsapp_opt_in === true to create_order_with_items when input.whatsapp_opt_in === true', async () => {
    const result = await createOrder({ ...VALID_INPUT, whatsapp_opt_in: true });

    expect(result.success).toBe(true);
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    const [fnName, rpcArgs] = mocks.mockRpc.mock.calls[0];
    expect(fnName).toBe('create_order_with_items');
    expect(rpcArgs.p_order.whatsapp_opt_in).toBe(true);
  });

  it('passes whatsapp_opt_in === false to create_order_with_items when input.whatsapp_opt_in === false', async () => {
    const result = await createOrder({ ...VALID_INPUT, whatsapp_opt_in: false });

    expect(result.success).toBe(true);
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    const [fnName, rpcArgs] = mocks.mockRpc.mock.calls[0];
    expect(fnName).toBe('create_order_with_items');
    expect(rpcArgs.p_order.whatsapp_opt_in).toBe(false);
  });

  it('passes whatsapp_opt_in === false to create_order_with_items when input.whatsapp_opt_in is omitted', async () => {
    const inputWithoutConsent: OrderInput = { ...VALID_INPUT };
    delete inputWithoutConsent.whatsapp_opt_in;

    const result = await createOrder(inputWithoutConsent);

    expect(result.success).toBe(true);
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    const [fnName, rpcArgs] = mocks.mockRpc.mock.calls[0];
    expect(fnName).toBe('create_order_with_items');
    expect(rpcArgs.p_order.whatsapp_opt_in).toBe(false);
  });

  it('strictly coerces non-boolean truthy values to false', async () => {
    const truthyValues: unknown[] = ['true', 'yes', 1, {}, [], () => {}];

    for (const val of truthyValues) {
      mocks.mockRpc.mockClear();
      const result = await createOrder({
        ...VALID_INPUT,
        whatsapp_opt_in: val as boolean,
      });

      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
      const [fnName, rpcArgs] = mocks.mockRpc.mock.calls[0];
      expect(fnName).toBe('create_order_with_items');
      expect(rpcArgs.p_order.whatsapp_opt_in).toBe(false);
    }
  });

  it('verifies create_order_with_items is the only DB RPC called', async () => {
    await createOrder({ ...VALID_INPUT, whatsapp_opt_in: true });

    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(mocks.mockRpc).toHaveBeenCalledWith('create_order_with_items', expect.any(Object));
  });
});
