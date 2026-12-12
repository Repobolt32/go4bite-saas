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
import { decryptDeliveryCode, hashDeliveryCode } from '@/lib/deliveryCode';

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

describe('VC-4.1 (unit): createOrder binds a delivery handover code', () => {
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

  it('sends a server-generated UUID, delivery_code_required=true, matching hash/sealed copy, and returns no plaintext code', async () => {
    const result = await createOrder(VALID_INPUT);

    expect(result.success).toBe(true);
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    const [fnName, rpcArgs] = mocks.mockRpc.mock.calls[0];
    expect(fnName).toBe('create_order_with_items');

    const pOrder = rpcArgs.p_order as {
      id?: string;
      delivery_code_required?: boolean;
      delivery_code_hash?: string;
      delivery_code_encrypted?: string;
    };

    expect(pOrder.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(pOrder.delivery_code_required).toBe(true);
    expect(pOrder.delivery_code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(pOrder.delivery_code_encrypted).toMatch(/^v1\./);

    const extractedCode = decryptDeliveryCode(pOrder.delivery_code_encrypted);
    expect(extractedCode).toMatch(/^\d{6}$/);
    expect(pOrder.delivery_code_hash).toBe(hashDeliveryCode(extractedCode!, pOrder.id!));

    expect(result.data?.id).toBe(pOrder.id);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(extractedCode!);
    expect(serialized).not.toContain(pOrder.delivery_code_hash!);
    expect(serialized).not.toContain(pOrder.delivery_code_encrypted!);
  });

  it('uses the RPC-returned order id on idempotency replay without overwriting the original code', async () => {
    const existingOrderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    mocks.mockRpc.mockResolvedValueOnce({ data: existingOrderId, error: null });

    const result = await createOrder(VALID_INPUT);

    expect(result.success).toBe(true);
    expect(result.data?.id).toBe(existingOrderId);
    const pOrder = mocks.mockRpc.mock.calls[0][1].p_order as { id: string };
    expect(pOrder.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(pOrder.id).not.toBe(existingOrderId);
  });

  it('fails closed before any DB call when all delivery-code secrets are unset', async () => {
    delete process.env.DELIVERY_CODE_SECRET;
    delete process.env.PICKUP_OTP_SECRET;
    delete process.env.JWT_SECRET;

    const result = await createOrder(VALID_INPUT);

    expect(result).toEqual({ success: false, error: 'Server configuration error' });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });
});
