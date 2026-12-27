import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { OrderInput } from '@/app/actions/orderActions';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockEq: vi.fn(),
  mockNeq: vi.fn(),
  mockIn: vi.fn(),
  mockIs: vi.fn(),
  mockInsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

const rzpMocks = vi.hoisted(() => ({
  razorpayOrdersCreate: vi.fn(() => Promise.resolve({ id: 'rzp_test_order_123' })),
  razorpayOrdersFetch: vi.fn(() => Promise.resolve({ id: 'rzp_test_order_123', amount: 40000 })),
  razorpayPaymentsFetch: vi.fn(() =>
    Promise.resolve({ id: 'pay_test_abc', status: 'captured', amount: 40000, amount_refunded: 0 })
  ),
  validatePaymentVerification: vi.fn(() => true),
}));

const distanceMocks = vi.hoisted(() => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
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
  getDeploymentTenantId: vi.fn(async (): Promise<string | null> => null),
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

vi.mock('@/lib/tenant', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant')>('@/lib/tenant');
  return {
    ...actual,
    getTenantSlugFromHeaders: tenantMocks.getTenantSlugFromHeaders,
    requireTenant: tenantMocks.requireTenant,
  };
});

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
  getRazorpayClient: vi.fn(async () => ({
    orders: {
      create: rzpMocks.razorpayOrdersCreate,
      fetch: rzpMocks.razorpayOrdersFetch,
    },
    payments: { fetch: rzpMocks.razorpayPaymentsFetch },
  })),
}));

vi.mock('razorpay/dist/utils/razorpay-utils', () => ({
  validatePaymentVerification: rzpMocks.validatePaymentVerification,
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

const refundMocks = vi.hoisted(() => ({
  executeRefund: vi.fn(),
}));

vi.mock('@/lib/refundExecution', () => ({
  executeRefund: refundMocks.executeRefund,
  loadRazorpayClient: vi.fn(),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  initiateRefund: vi.fn().mockResolvedValue({ success: true }),
}));

import { getRazorpayClient } from '@/lib/razorpay'; // module is vi.mock'd above
import {
  createOrder,
  generateRazorpayOrder,
  verifyPaymentSignature,
  cancelOrder,
  updateRefundStatus,
} from '@/app/actions/orderActions';
import { PaymentTenantError } from '@/lib/razorpayCredentials';
import { TenantResolutionError } from '@/lib/tenant';

describe('orderActions', () => {
  let currentTable = '';
  const validInput = {
    customer_name: 'Test User',
    customer_phone: '1234567890',
    delivery_address: '123 Test St',
    items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: 2 }],
    total_amount: 400,
    payment_method: 'online' as const,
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
    is: mocks.mockIs,
    single: mocks.mockSingle,
    maybeSingle: mocks.mockMaybeSingle,
  };

  beforeEach(() => {
    currentTable = '';
    // Reset all mocks to prevent leak pollution across tests
    mocks.mockFrom.mockReset();
    mocks.mockSelect.mockReset();
    mocks.mockInsert.mockReset();
    mocks.mockUpdate.mockReset();
    mocks.mockEq.mockReset();
    mocks.mockNeq.mockReset();
    mocks.mockIn.mockReset();
    mocks.mockIs.mockReset();
    mocks.mockSingle.mockReset();
    mocks.mockMaybeSingle.mockReset();
    mocks.mockMaybeSingle.mockImplementation(() =>
      currentTable === 'restaurants'
        ? Promise.resolve({ data: { latitude: 24.79, longitude: 85.01 }, error: null })
        : Promise.resolve({ data: null, error: null })
    );
    mocks.mockRpc.mockReset();
    rzpMocks.razorpayOrdersCreate.mockReset();
    rzpMocks.razorpayOrdersFetch.mockReset();
    rzpMocks.validatePaymentVerification.mockReset();
    rzpMocks.razorpayPaymentsFetch.mockReset();
    rzpMocks.razorpayPaymentsFetch.mockResolvedValue({ id: 'pay_test_abc', status: 'captured', amount: 40000, amount_refunded: 0 });
    credMocks.resolveRazorpayCredentials.mockReset();
    credMocks.resolveRazorpayCredentials.mockResolvedValue({ keyId: 'rzp_test_unit', keySecret: 'test_secret', webhookSecret: 'whsec_test' });
    credMocks.getDeploymentTenantId.mockReset();
    credMocks.getDeploymentTenantId.mockResolvedValue('tenant-A');
    tenantMocks.getTenantSlugFromHeaders.mockReset();
    tenantMocks.getTenantSlugFromHeaders.mockResolvedValue(null);
    tenantMocks.requireTenant.mockReset();
    vi.mocked(getRazorpayClient).mockReset();
    vi.mocked(getRazorpayClient).mockResolvedValue({ orders: { create: rzpMocks.razorpayOrdersCreate, fetch: rzpMocks.razorpayOrdersFetch }, payments: { fetch: rzpMocks.razorpayPaymentsFetch } } as unknown as Awaited<ReturnType<typeof getRazorpayClient>>);
    distanceMocks.getGoogleMapsRouteData.mockReset();
    distanceMocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 });
    authMocks.verifyCustomerSession.mockReset();
    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '1234567890', orderIds: ['order-1'] } });
    authMocks.signCustomerSession.mockReset();
    authMocks.signCustomerSession.mockResolvedValue('mock-jwt-token-customer');
    refundMocks.executeRefund.mockReset();
    refundMocks.executeRefund.mockResolvedValue({ success: true, data: { status: 'refunded' } });

    mocks.mockFrom.mockImplementation((table) => {
      currentTable = table;
      return chain;
    });
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockNeq.mockReturnValue(chain);
    mocks.mockIs.mockReturnValue(chain);

    mocks.mockEq.mockImplementation(() => {
      if (currentTable === 'offers') {
        return Promise.resolve({
          data: [],
          error: null,
        });
      }
      return chain;
    });

    mocks.mockIn.mockImplementation(() => {
      if (currentTable === 'menu_items') {
        return Promise.resolve({ data: [{ id: 'item1', price: 200, name: 'Pizza' }], error: null });
      }
      return chain;
    });

    // Default stable leaf-node return values
    mocks.mockSingle.mockResolvedValue({
      data: {
        id: 'order-1',
        online_status: true,
        payment_status: 'pending',
        total_amount: 400,
        razorpay_order_id: null,
        customer_phone: '1234567890',
        order_status: 'confirmed',
      },
      error: null,
    });
    mocks.mockRpc.mockResolvedValue({ data: 'order-1', error: null });
    rzpMocks.razorpayOrdersCreate.mockResolvedValue({ id: 'rzp_test_order_123' });
    rzpMocks.razorpayOrdersFetch.mockResolvedValue({ id: 'rzp_test_order_123', amount: 40000 });
    rzpMocks.validatePaymentVerification.mockReturnValue(true);
  });

  describe('createOrder', () => {
    it('should create order successfully for online payment', async () => {
      const result = await createOrder(validInput);
      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      if (result.data) {
        expect(result.data.id).toBe('order-1');
      }
    });

    it('should reject order with missing fields', async () => {
      const result = await createOrder({ ...validInput, customer_name: '' });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Name must be at least 2 characters.');
    });

    it('should reject order with empty items', async () => {
      const result = await createOrder({ ...validInput, items: [] });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid menu items');
    });

    it('HUNT-H01: should reject order with invalid phone format', async () => {
      const result = await createOrder({ ...validInput, customer_phone: '123' });
      expect(result.success).toBe(false);
      expect(result.error).toContain('phone');
    });

    it('HUNT-H02: should reject order with blank or whitespace delivery address', async () => {
      const result = await createOrder({ ...validInput, delivery_address: '    ' });
      expect(result.success).toBe(false);
      expect(result.error).toContain('address');
    });

    it('HUNT-H03: should reject order with NaN, float, or invalid quantity', async () => {
      const result = await createOrder({
        ...validInput,
        items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: NaN }],
      });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid quantity');
    });

    it('HUNT-H04: should reject order with invalid or NaN delivery coordinates', async () => {
      const result = await createOrder({
        ...validInput,
        lat: NaN,
        lng: 85.01,
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain('coordinates');
    });

    it('should always validate prices from DB even with test item IDs', async () => {
      // CRITICAL: E2E_MODE must not bypass DB price validation
      process.env.E2E_MODE = 'true';
      mocks.mockIn.mockResolvedValueOnce({
        data: [], // DB returns empty â€” test item ID '1' not found in real menu
        error: null,
      });

      const result = await createOrder({
        ...validInput,
        items: [{ id: '1', name: 'Test Burger', price: 1, quantity: 2 }],
      });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid menu items: Test Burger');
    });

    it('F18: orders.items snapshot uses DB name/price, not client-supplied values', async () => {
      mocks.mockIn.mockResolvedValueOnce({
        data: [{ id: 'item1', price: 200, name: 'DB Menu Pizza' }],
        error: null,
      });

      const result = await createOrder({
        ...validInput,
        items: [{ id: 'item1', name: 'TAMPERED NAME', price: 999999, quantity: 1 }],
      });

      expect(result.success).toBe(true);
      const rpcPayload = mocks.mockRpc.mock.calls[0][1];
      expect(rpcPayload.p_order.items).toEqual([
        expect.objectContaining({ name: 'DB Menu Pizza', price: 200, quantity: 1 }),
      ]);
      expect(rpcPayload.p_items[0].price_at_order).toBe(200);
    });

    it('should return error on DB failure', async () => {
      mocks.mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'DB error' } });

      const result = await createOrder(validInput);
      expect(result.success).toBe(false);
      expect(result.error).toBe('DB error');
    });

    it('should set COD orders as confirmed immediately', async () => {
      await createOrder({ ...validInput, payment_method: 'cod' });
      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.order_status).toBe('confirmed');
    });

    it('should set customer_session cookie on successful order creation', async () => {
      mocks.mockRpc.mockResolvedValue({ data: 'test-order-id-123', error: null });
      const mockSet = vi.fn();
      const { cookies } = await import('next/headers');
      vi.mocked(cookies).mockResolvedValue({
        set: mockSet,
        get: vi.fn(),
        delete: vi.fn(),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);

      const result = await createOrder(validInput);

      expect(result.success).toBe(true);
      expect(result.data?.id).toBe('test-order-id-123');
      // S4-05: the new session is bound to the order's restaurant.
      expect(authMocks.signCustomerSession).toHaveBeenCalledWith(
        '',
        ['test-order-id-123'],
        false,
        undefined,
        'tenant-A'
      );
      expect(authMocks.signCustomerSession).toHaveBeenCalledTimes(1);
      expect(mockSet).toHaveBeenCalledWith(
        'customer_session',
        'mock-jwt-token-customer',
        {
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          maxAge: 60 * 60 * 24 * 7,
          path: '/',
        }
      );
    });

    it('should set online payment orders as created (pending payment)', async () => {
      await createOrder({ ...validInput, payment_method: 'online' });
      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.order_status).toBe('created');
    });

    it('should apply discount_percent offer to order total', async () => {
      mocks.mockEq.mockImplementation(() => {
        if (currentTable === 'offers') {
          // offers.eq('active', true) â†’ resolve with offer data
          return Promise.resolve({
            data: [{ id: 'offer-d1', type: 'discount_percent', config: { percent: 10, max_amount: 50 }, active: true, start_time: null, end_time: null }],
            error: null,
          });
        }
        // restaurant_settings.eq('id', 1) â†’ return chain for .single()
        return chain;
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);

      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.discount_amount).toBe(40);
      expect(rpcCall.p_order.applied_offers).toEqual([
        { id: 'offer-d1', type: 'discount_percent', config: { percent: 10, max_amount: 50 } },
      ]);
    });

    it('should cap discount at max_amount', async () => {
      mocks.mockEq.mockImplementation(() => {
        if (currentTable === 'offers') {
          return Promise.resolve({
            data: [{ id: 'offer-d2', type: 'discount_percent', config: { percent: 20, max_amount: 50 }, active: true, start_time: null, end_time: null }],
            error: null,
          });
        }
        return chain;
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);

      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.discount_amount).toBe(50);
    });

    it('should cap discount at subtotal (cannot exceed order total)', async () => {
      mocks.mockEq.mockImplementation(() => {
        if (currentTable === 'offers') {
          return Promise.resolve({
            data: [{ id: 'offer-d3', type: 'discount_percent', config: { percent: 50, max_amount: 999 }, active: true, start_time: null, end_time: null }],
            error: null,
          });
        }
        return chain;
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);

      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.discount_amount).toBe(200);
    });

    it('S2-02: ignores a free_delivery offer and keeps the tenant fee', async () => {
      mocks.mockEq.mockImplementation(() => {
        if (currentTable === 'offers') {
          return Promise.resolve({
            data: [{ id: 'offer-f1', type: 'free_delivery', config: { threshold: 200 }, active: true, start_time: null, end_time: null }],
            error: null,
          });
        }
        return chain;
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);

      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      // 2.5 km at the default ₹12/started-km => 3 × 12 = 36; never zeroed.
      expect(rpcCall.p_order.delivery_fee).toBe(36);
    });

    it('S2-02: drops any legacy free_delivery offer regardless of threshold', async () => {
      mocks.mockEq.mockImplementation(() => {
        if (currentTable === 'offers') {
          return Promise.resolve({
            data: [{ id: 'offer-f2', type: 'free_delivery', config: { threshold: 500 }, active: true, start_time: null, end_time: null }],
            error: null,
          });
        }
        return chain;
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);

      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.delivery_fee).toBe(36);
    });

    it('should not apply expired offers', async () => {
      mocks.mockEq.mockImplementation(() => {
        if (currentTable === 'offers') {
          return Promise.resolve({
            data: [{ id: 'offer-exp', type: 'discount_percent', config: { percent: 50 }, active: true, start_time: '2020-01-01T00:00:00Z', end_time: '2020-12-31T23:59:59Z' }],
            error: null,
          });
        }
        return chain;
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);

      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.discount_amount).toBe(0);
      expect(rpcCall.p_order.applied_offers).toBeNull();
    });

    it('should handle no active offers gracefully', async () => {
      mocks.mockEq.mockImplementation(() => {
        if (currentTable === 'offers') {
          return Promise.resolve({ data: [], error: null });
        }
        return chain;
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);

      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.discount_amount).toBe(0);
      expect(rpcCall.p_order.delivery_fee).toBe(36);
      expect(rpcCall.p_order.applied_offers).toBeNull();
    });

    it('applies the discount but never the free_delivery offer', async () => {
      mocks.mockEq.mockImplementation(() => {
        if (currentTable === 'offers') {
          return Promise.resolve({
            data: [
              { id: 'offer-d', type: 'discount_percent', config: { percent: 10 }, active: true, start_time: null, end_time: null },
              { id: 'offer-f', type: 'free_delivery', config: { threshold: 200 }, active: true, start_time: null, end_time: null },
            ],
            error: null,
          });
        }
        return chain;
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);

      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.discount_amount).toBe(40);
      expect(rpcCall.p_order.delivery_fee).toBe(36);
      expect(rpcCall.p_order.applied_offers).toHaveLength(1);
    });

    it('passes the deployment tenant as p_restaurant_id (VC-5: env resolves)', async () => {
      credMocks.getDeploymentTenantId.mockResolvedValueOnce('tenant-A');
      const result = await createOrder(validInput);
      expect(result.success).toBe(true);
      const rpcArgs = mocks.mockRpc.mock.calls[0][1];
      expect(rpcArgs.p_restaurant_id).toBe('tenant-A');
      // Tenant identity never travels inside the order payload.
      expect(rpcArgs.p_order.restaurant_id).toBeUndefined();
    });

    it('refuses to create an order when no tenant resolves (S1-01)', async () => {
      credMocks.getDeploymentTenantId.mockResolvedValueOnce(null);
      const result = await createOrder(validInput);
      expect(result.success).toBe(false);
      expect(result.error).toContain('restaurant could not be resolved');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('rejects a payload restaurant_id that disagrees with the request tenant (S1-01)', async () => {
      const result = await createOrder({
        ...validInput,
        restaurant_id: 'tenant-B',
      } as OrderInput & { restaurant_id: string });
      expect(result.success).toBe(false);
      expect(result.error).toContain('does not match the request tenant');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('accepts a matching payload restaurant_id but still stamps the server tenant', async () => {
      const result = await createOrder({
        ...validInput,
        restaurant_id: 'tenant-A',
      } as OrderInput & { restaurant_id: string });
      expect(result.success).toBe(true);
      const rpcArgs = mocks.mockRpc.mock.calls[0][1];
      expect(rpcArgs.p_restaurant_id).toBe('tenant-A');
      expect(rpcArgs.p_order.restaurant_id).toBeUndefined();
    });

    it('fails with an actionable error when env set but no restaurants row (VC-5)', async () => {
      credMocks.getDeploymentTenantId.mockRejectedValueOnce(
        new PaymentTenantError(
          'NEXT_PUBLIC_RESTO_ID=resto-x has no matching restaurants row. Run docs/clone-config.sql step 3.'
        )
      );
      const result = await createOrder(validInput);
      expect(result.success).toBe(false);
      expect(result.error).toContain('clone-config.sql step 3');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('prefers path-resolved tenant over NEXT_PUBLIC_RESTO_ID bridge when slug header is present', async () => {
      tenantMocks.getTenantSlugFromHeaders.mockResolvedValueOnce('resto-b');
      tenantMocks.requireTenant.mockResolvedValueOnce({
        id: 'tenant-B',
        slug: 'resto-b',
        name: 'Resto B',
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      });
      credMocks.getDeploymentTenantId.mockResolvedValueOnce('tenant-A');

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);
      expect(mocks.mockRpc.mock.calls[0][1].p_restaurant_id).toBe('tenant-B');
      expect(credMocks.getDeploymentTenantId).not.toHaveBeenCalled();
    });

    it('fails closed when path slug header is invalid or suspended without falling back to bridge', async () => {
      tenantMocks.getTenantSlugFromHeaders.mockResolvedValueOnce('suspended-slug');
      tenantMocks.requireTenant.mockRejectedValueOnce(
        new TenantResolutionError('Restaurant unavailable: suspended-slug')
      );
      credMocks.getDeploymentTenantId.mockResolvedValueOnce('tenant-A');

      const result = await createOrder(validInput);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Restaurant unavailable');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
      expect(credMocks.getDeploymentTenantId).not.toHaveBeenCalled();
    });

    it('stores the checkout route polyline on the new order (trip start will skip its Google call)', async () => {
      distanceMocks.getGoogleMapsRouteData.mockResolvedValueOnce({
        distanceKm: 2.5,
        durationSeconds: 300,
        polyline: 'ENC_CHECKOUT',
      });

      const result = await createOrder({ ...validInput, lat: 24.791, lng: 85.011 });

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ route_polyline: 'ENC_CHECKOUT' });
    });

    it('skips the polyline store when Google returned none (proximity/failure) â€” dispatch fallback stays authoritative', async () => {
      distanceMocks.getGoogleMapsRouteData.mockResolvedValueOnce({
        distanceKm: 2.5,
        durationSeconds: 300,
      });

      const result = await createOrder({ ...validInput, lat: 24.792, lng: 85.012 });

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });
  });

  describe('generateRazorpayOrder', () => {
    it('should return error if order not found', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'Not found' } });

      const result = await generateRazorpayOrder('nonexistent-id');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order not found');
    });

    it('should return error if order already paid', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', payment_status: 'paid', total_amount: 400 },
        error: null,
      });

      const result = await generateRazorpayOrder('order-1');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order already paid');
    });

    it('refuses to create a payment for a cancelled order', async () => {
      authMocks.verifyCustomerSession.mockResolvedValueOnce({
        success: true,
        session: { phone: '1234567890', orderIds: ['order-1'] },
      });
      mocks.mockSingle.mockResolvedValueOnce({
        data: {
          id: 'order-1',
          order_status: 'cancelled',
          payment_status: 'pending',
          payment_method: 'online',
          customer_phone: '1234567890',
        },
        error: null,
      });

      const result = await generateRazorpayOrder('order-1');

      expect(result.success).toBe(false);
      expect(result.error).toBe('This order has been cancelled');
      expect(rzpMocks.razorpayOrdersCreate).not.toHaveBeenCalled();
    });

    it('should reuse existing razorpay_order_id (idempotency)', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', payment_status: 'pending', total_amount: 400, razorpay_order_id: 'rzp_existing', customer_phone: '1234567890' },
        error: null,
      });

      const result = await generateRazorpayOrder('order-1');
      expect(result.success).toBe(true);
      expect(result.razorpayOrderId).toBe('rzp_existing');
    });

    it('BUG-032: idempotent hit returns RP-held amount, not drifted DB total', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        // Admin edited total_amount to 400 AFTER RP order was created holding 350
        data: { id: 'order-1', payment_status: 'pending', total_amount: 400, razorpay_order_id: 'rzp_existing', customer_phone: '1234567890' },
        error: null,
      });
      rzpMocks.razorpayOrdersFetch.mockResolvedValueOnce({ id: 'rzp_existing', amount: 35000 });

      const result = await generateRazorpayOrder('order-1');
      expect(result.success).toBe(true);
      expect(result.razorpayOrderId).toBe('rzp_existing');
      expect(result.amount).toBe(35000);
    });

    it('BUG-032: idempotent hit fails cleanly when RP fetch fails', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', payment_status: 'pending', total_amount: 400, razorpay_order_id: 'rzp_existing', customer_phone: '1234567890' },
        error: null,
      });
      rzpMocks.razorpayOrdersFetch.mockRejectedValueOnce(new Error('RP API down'));

      const result = await generateRazorpayOrder('order-1');
      expect(result.success).toBe(false);
    });

    it('BUG-032: RP amount returned as number even when SDK hands back a string', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', payment_status: 'pending', total_amount: 400, razorpay_order_id: 'rzp_existing', customer_phone: '1234567890' },
        error: null,
      });
      rzpMocks.razorpayOrdersFetch.mockResolvedValueOnce({ id: 'rzp_test_order_123', amount: '35000' });

      const result = await generateRazorpayOrder('order-1');
      expect(result.success).toBe(true);
      expect(result.amount).toBe(35000);
      expect(typeof result.amount).toBe('number');
    });

    it('BUG-032: idempotent hit fails cleanly when RP amount is not a usable number', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', payment_status: 'pending', total_amount: 400, razorpay_order_id: 'rzp_existing', customer_phone: '1234567890' },
        error: null,
      });
      rzpMocks.razorpayOrdersFetch.mockResolvedValueOnce({ id: 'rzp_test_order_123', amount: 'abc' });

      const result = await generateRazorpayOrder('order-1');
      expect(result.success).toBe(false);
    });

    it('should return error when Razorpay API call fails', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', payment_status: 'pending', total_amount: 400, razorpay_order_id: null, customer_phone: '1234567890' },
        error: null,
      });
      rzpMocks.razorpayOrdersCreate.mockRejectedValueOnce(new Error('Razorpay API down'));

      const result = await generateRazorpayOrder('order-1');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Failed to generate payment link');
    });

    it('BUG-037: fails when the DB trace update fails (RP order created)', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', payment_status: 'pending', total_amount: 400, razorpay_order_id: null, customer_phone: '1234567890' },
        error: null,
      });
      rzpMocks.razorpayOrdersCreate.mockResolvedValueOnce({ id: 'rzp_new_order_123' });
      
      // First eq call is select query (returns chain), second eq is update query (returns DB failure)
      mocks.mockEq
        .mockReturnValueOnce(chain)
        .mockResolvedValueOnce({ error: { message: 'DB trace failed' } });

      const result = await generateRazorpayOrder('order-1');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Failed to generate payment link');
    });

    it('should compute correct amount in paise', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: { id: 'order-1', payment_status: 'pending', total_amount: 250.50, razorpay_order_id: null, customer_phone: '1234567890' },
          error: null,
        })
        .mockResolvedValueOnce({ data: { razorpay_order_id: 'rzp_new_order' }, error: null });
      rzpMocks.razorpayOrdersCreate.mockResolvedValueOnce({ id: 'rzp_new_order' });
      mocks.mockEq.mockReturnValue(chain);

      const result = await generateRazorpayOrder('order-1');
      expect(result.success).toBe(true);
      expect(result.amount).toBe(25050);
      expect(rzpMocks.razorpayOrdersCreate).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 25050, currency: 'INR' })
      );
    });

    it('VC-3.5: derives RP amount from the same half-up paise as the DB (₹1.005 → 101, not the truncated 100)', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: { id: 'order-1', payment_status: 'pending', total_amount: 1.005, razorpay_order_id: null, customer_phone: '1234567890' },
          error: null,
        })
        .mockResolvedValueOnce({ data: { razorpay_order_id: 'rzp_new_order' }, error: null });
      rzpMocks.razorpayOrdersCreate.mockResolvedValueOnce({ id: 'rzp_new_order' });
      mocks.mockEq.mockReturnValue(chain);

      const result = await generateRazorpayOrder('order-1');
      expect(result.success).toBe(true);
      expect(result.amount).toBe(101);
      expect(rzpMocks.razorpayOrdersCreate).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 101, currency: 'INR' })
      );
    });

    it('returns the tenant keyId on the fresh-create path (VC-7)', async () => {
      const res = await generateRazorpayOrder('order-1');
      expect(res.success).toBe(true);
      expect(res.keyId).toBe('rzp_test_unit');
    });

    it('returns the tenant keyId on the idempotent-reuse path (VC-7)', async () => {
      rzpMocks.razorpayOrdersFetch.mockResolvedValueOnce({
        id: 'order_rzp_1',
        amount: 40000,
        status: 'created',
      });
      mocks.mockSingle.mockImplementationOnce(async () => ({
        data: {
          id: 'order-1',
          online_status: true,
          payment_status: 'pending',
          total_amount: 400,
          razorpay_order_id: 'order_rzp_1',
          customer_phone: '1234567890',
          order_status: 'confirmed',
          restaurant_id: 'tenant-9',
        },
        error: null,
      }));
      const res = await generateRazorpayOrder('order-1');
      expect(res.success).toBe(true);
      expect(res.razorpayOrderId).toBe('order_rzp_1');
      expect(res.keyId).toBe('rzp_test_unit');
    });

    it('resolves credentials + client with the DB order row tenant (VC-7)', async () => {
      mocks.mockSingle.mockImplementationOnce(async () => ({
        data: {
          id: 'order-1',
          online_status: true,
          payment_status: 'pending',
          total_amount: 400,
          razorpay_order_id: null,
          customer_phone: '1234567890',
          order_status: 'confirmed',
          restaurant_id: 'tenant-9',
        },
        error: null,
      }));
      const res = await generateRazorpayOrder('order-1');
      expect(res.success).toBe(true);
      expect(credMocks.resolveRazorpayCredentials).toHaveBeenCalledWith('tenant-9');
      expect(vi.mocked(getRazorpayClient)).toHaveBeenCalledWith('tenant-9');
    });

    it('fails loudly with an actionable error when the order has no tenant (VC-18)', async () => {
      mocks.mockSingle.mockImplementationOnce(async () => ({
        data: {
          id: 'order-1',
          online_status: true,
          payment_status: 'pending',
          total_amount: 400,
          razorpay_order_id: null,
          customer_phone: '1234567890',
          order_status: 'confirmed',
          restaurant_id: null,
        },
        error: null,
      }));
      credMocks.resolveRazorpayCredentials.mockRejectedValueOnce(
        new PaymentTenantError(
          'Payment tenant not configured. Set NEXT_PUBLIC_RESTO_ID and run docs/clone-config.sql step 3.'
        )
      );
      const res = await generateRazorpayOrder('order-1');
      expect(res.success).toBe(false);
      expect(res.error).toContain('Payment tenant not configured');
      expect(rzpMocks.razorpayOrdersCreate).not.toHaveBeenCalled();
    });
  });

  describe('verifyPaymentSignature', () => {
    const mockCallback = {
      razorpay_order_id: 'rzp_order_123',
      razorpay_payment_id: 'pay_test_abc',
      razorpay_signature: 'sig_123',
    };

    it('should verify payment and update DB', async () => {
      const ORIGINAL_E2E = process.env.E2E_MODE;
      process.env.E2E_MODE = 'true';

      try {
        mocks.mockSingle
          .mockResolvedValueOnce({ data: { id: 'order-1', payment_status: 'pending', total_amount: 400, customer_phone: '1234567890' }, error: null })
          .mockResolvedValueOnce({ data: { id: 'order-1' }, error: null });

        const result = await verifyPaymentSignature(mockCallback);
        expect(result.success).toBe(true);
      } finally {
        process.env.E2E_MODE = ORIGINAL_E2E;
      }
    });

    it('should reject invalid signature', async () => {
      rzpMocks.validatePaymentVerification.mockReturnValue(false);

      process.env.E2E_MODE = 'false';

      const result = await verifyPaymentSignature(mockCallback);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Signature verification failed.');
    });

    it("S1-03: verifies the callback with the order tenant's key secret", async () => {
      process.env.E2E_MODE = 'false';
      mocks.mockSingle.mockResolvedValueOnce({
        data: {
          id: 'order-1',
          payment_status: 'pending',
          total_amount: 400,
          customer_phone: '1234567890',
          restaurant_id: 'tenant-B',
          razorpay_payment_id: null,
        },
        error: null,
      });
      credMocks.resolveRazorpayCredentials.mockResolvedValueOnce({
        keyId: 'rzp_test_b',
        keySecret: 'tenant_b_secret',
        webhookSecret: 'whsec_b',
      });
      // A signature made with another tenant's keys fails verification.
      rzpMocks.validatePaymentVerification.mockReturnValue(false);

      const result = await verifyPaymentSignature(mockCallback);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Signature verification failed.');
      expect(credMocks.resolveRazorpayCredentials).toHaveBeenCalledWith('tenant-B');
      expect(rzpMocks.validatePaymentVerification).toHaveBeenCalledWith(
        { order_id: 'rzp_order_123', payment_id: 'pay_test_abc' },
        'sig_123',
        'tenant_b_secret'
      );
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('should never bypass signature verification for pay_test_ IDs', async () => {
      // CRITICAL: E2E_MODE must not bypass real signature verification
      process.env.E2E_MODE = 'true';
      process.env.NODE_ENV = 'development'; // not production
      rzpMocks.validatePaymentVerification.mockReturnValue(false);

      const testCallback = {
        razorpay_order_id: 'rzp_order_123',
        razorpay_payment_id: 'pay_test_abc',
        razorpay_signature: 'invalid_sig',
      };

      const result = await verifyPaymentSignature(testCallback);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Signature verification failed.');
    });

    it('should be idempotent for already paid orders', async () => {
      const ORIGINAL_E2E = process.env.E2E_MODE;
      process.env.E2E_MODE = 'true';

      try {
        mocks.mockSingle.mockResolvedValueOnce({
          data: { id: 'order-1', payment_status: 'paid', customer_phone: '1234567890' },
          error: null,
        });

        const result = await verifyPaymentSignature(mockCallback);
        expect(result.success).toBe(true);
        expect(result.message).toBe('Already processed');
        expect(result.data?.outcome).toBe('paid');
      } finally {
        process.env.E2E_MODE = ORIGINAL_E2E;
      }
    });

    it('should verify payment with valid HMAC in normal (non-E2E) mode', async () => {
      const ORIGINAL_E2E = process.env.E2E_MODE;
      process.env.E2E_MODE = 'false';
      rzpMocks.validatePaymentVerification.mockReturnValue(true);

      try {
        authMocks.verifyCustomerSession.mockResolvedValue({
          success: true,
          session: { phone: '1234567890', orderIds: ['order-normal'] },
        });
        mocks.mockSingle
          .mockResolvedValueOnce({ data: { id: 'order-normal', payment_status: 'pending', total_amount: 400, customer_phone: '1234567890' }, error: null })
          .mockResolvedValueOnce({ data: { id: 'order-normal' }, error: null });

        const result = await verifyPaymentSignature(mockCallback);
        expect(result.success).toBe(true);
        expect(rzpMocks.validatePaymentVerification).toHaveBeenCalledWith(
          { order_id: 'rzp_order_123', payment_id: 'pay_test_abc' },
          'sig_123',
          'test_secret'
        );
      } finally {
        process.env.E2E_MODE = ORIGINAL_E2E;
      }
    });

    it('HUNT-012: rejects when provider amount does not match the order total', async () => {
      rzpMocks.validatePaymentVerification.mockReturnValue(true);
      rzpMocks.razorpayPaymentsFetch.mockResolvedValueOnce({
        id: 'pay_test_abc', status: 'captured', amount: 39000, amount_refunded: 0,
      });
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', payment_status: 'pending', total_amount: 400, customer_phone: '1234567890' },
        error: null,
      });

      const result = await verifyPaymentSignature(mockCallback);
      expect(result.success).toBe(false);
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('HUNT-012: fails closed when the provider is unreachable', async () => {
      rzpMocks.validatePaymentVerification.mockReturnValue(true);
      rzpMocks.razorpayPaymentsFetch.mockRejectedValueOnce(new Error('provider down'));
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', payment_status: 'pending', total_amount: 400, customer_phone: '1234567890' },
        error: null,
      });

      const result = await verifyPaymentSignature(mockCallback);
      expect(result.success).toBe(false);
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('should return success if DB update finds no pending row (race condition)', async () => {
      const ORIGINAL_E2E = process.env.E2E_MODE;
      process.env.E2E_MODE = 'true';

      try {
        authMocks.verifyCustomerSession.mockResolvedValue({
          success: true,
          session: { phone: '1234567890', orderIds: ['order-race'] },
        });
        mocks.mockSingle
          .mockResolvedValueOnce({ data: { id: 'order-race', payment_status: 'pending', total_amount: 400, customer_phone: '1234567890' }, error: null })
          .mockResolvedValueOnce({ data: null, error: null });

        const result = await verifyPaymentSignature(mockCallback);
        expect(result.success).toBe(true);
        expect(result.message).toBe('Already processed');
      } finally {
        process.env.E2E_MODE = ORIGINAL_E2E;
      }
    });

    it('should revive auto-cancelled order when payment lands after auto-cancel', async () => {
      const ORIGINAL_E2E = process.env.E2E_MODE;
      process.env.E2E_MODE = 'true';

      try {
        mocks.mockSingle
          .mockResolvedValueOnce({
            data: { id: 'order-1', payment_status: 'failed', order_status: 'cancelled', cancelled_by: 'auto', total_amount: 400, customer_phone: '1234567890' },
            error: null,
          })
          .mockResolvedValueOnce({ data: { id: 'order-1' }, error: null });

        const result = await verifyPaymentSignature(mockCallback);
        expect(result.success).toBe(true);
        expect(result.message).toBe('Revived after auto-cancel');
        expect(mocks.mockUpdate).toHaveBeenCalledWith(
          expect.objectContaining({ payment_status: 'paid', order_status: 'confirmed' })
        );
      } finally {
        process.env.E2E_MODE = ORIGINAL_E2E;
      }
    });

    it('should flag requires_refund when revive is refused for auto-cancelled order', async () => {
      const ORIGINAL_E2E = process.env.E2E_MODE;
      process.env.E2E_MODE = 'true';

      try {
        mocks.mockSingle.mockResolvedValueOnce({
          data: { id: 'order-1', payment_status: 'failed', order_status: 'cancelled', cancelled_by: 'auto', total_amount: 400, customer_phone: '1234567890' },
          error: null,
        });

        const mockReviveSingle = vi.fn().mockResolvedValue({ data: null, error: null });
        const mockReviveSelect = vi.fn().mockReturnValue({ single: mockReviveSingle });
        const mockReviveIn = vi.fn().mockReturnValue({ select: mockReviveSelect });
        const mockReviveEq2 = vi.fn().mockReturnValue({ in: mockReviveIn });
        const mockReviveEq = vi.fn().mockReturnValue({ eq: mockReviveEq2 });
        const mockReviveUpdate = vi.fn().mockReturnValue({ eq: mockReviveEq });

        const mockRefundIn = vi.fn().mockResolvedValue({ error: null });
        const mockRefundEq2 = vi.fn().mockReturnValue({ in: mockRefundIn });
        const mockRefundEq = vi.fn().mockReturnValue({ eq: mockRefundEq2 });
        const mockRefundUpdate = vi.fn().mockReturnValue({ eq: mockRefundEq });

        const mockLookupSelect = vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: mocks.mockSingle }) });

        mocks.mockFrom
          .mockReturnValueOnce({ select: mockLookupSelect })  // order lookup
          .mockReturnValueOnce({ update: mockReviveUpdate })  // revive attempt (refused)
          .mockReturnValueOnce({ update: mockRefundUpdate }); // refund flag

        const result = await verifyPaymentSignature(mockCallback);
        expect(result.success).toBe(true);
        expect(mockReviveUpdate).toHaveBeenCalledWith(
          expect.objectContaining({ payment_status: 'paid', order_status: 'confirmed' })
        );
        expect(mockRefundUpdate).toHaveBeenCalledWith({ payment_status: 'requires_refund', razorpay_payment_id: 'pay_test_abc' });
        expect(result.data?.outcome).toBe('refund_pending');
      } finally {
        process.env.E2E_MODE = ORIGINAL_E2E;
      }
    });

    it('should not revive owner-cancelled orders (falls through to race guard)', async () => {
      const ORIGINAL_E2E = process.env.E2E_MODE;
      process.env.E2E_MODE = 'true';

      try {
        mocks.mockSingle
          .mockResolvedValueOnce({
            data: { id: 'order-1', payment_status: 'pending', order_status: 'cancelled', cancelled_by: 'owner', total_amount: 400, customer_phone: '1234567890' },
            error: null,
          })
          .mockResolvedValueOnce({ data: null, error: null });

        const result = await verifyPaymentSignature(mockCallback);
        expect(result.success).toBe(true);
        expect(result.message).toBe('Already processed');
        expect(mocks.mockNeq).toHaveBeenCalledWith('order_status', 'cancelled');
      } finally {
        process.env.E2E_MODE = ORIGINAL_E2E;
      }
    });

    it('should return error when order not found by razorpay_order_id', async () => {
      const ORIGINAL_E2E = process.env.E2E_MODE;
      process.env.E2E_MODE = 'true';

      try {
        mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'Not found' } });

        const result = await verifyPaymentSignature(mockCallback);
        expect(result.success).toBe(false);
        expect(result.error).toBe('Order trace failed');
      } finally {
        process.env.E2E_MODE = ORIGINAL_E2E;
      }
    });

    it('returns an actionable error when tenant credentials cannot be resolved', async () => {
      credMocks.resolveRazorpayCredentials.mockRejectedValueOnce(
        new PaymentTenantError('RAZORPAY_KEY_SECRET is not configured in environment variables')
      );
      const res = await verifyPaymentSignature({
        razorpay_order_id: 'order_rzp_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'sig',
      });
      expect(res.success).toBe(false);
      expect(res.error).toContain('RAZORPAY_KEY_SECRET');
    });

    it('validates the signature with the tenant from the DB order row (VC-8)', async () => {
      mocks.mockSingle.mockImplementationOnce(async () => ({
        data: {
          id: 'order-1',
          payment_status: 'pending',
          order_status: 'confirmed',
          cancelled_by: null,
          total_amount: 400,
          razorpay_order_id: 'order_rzp_1',
          restaurant_id: 'tenant-9',
          customer_phone: '1234567890',
        },
        error: null,
      }));
      rzpMocks.validatePaymentVerification.mockReturnValueOnce(true);
      rzpMocks.razorpayPaymentsFetch.mockResolvedValue({
        id: 'pay_1',
        status: 'captured',
        amount: 40000,
        amount_refunded: 0,
      });
      const res = await verifyPaymentSignature({
        razorpay_order_id: 'order_rzp_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'sig',
      });
      expect(credMocks.resolveRazorpayCredentials).toHaveBeenCalledWith('tenant-9');
      expect(res.success).toBe(true);
    });

    it('loads the order row before validating the signature (VC-8 ordering)', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'not found' } });
      const res = await verifyPaymentSignature({
        razorpay_order_id: 'order_missing',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'sig',
      });
      expect(res.success).toBe(false);
      expect(res.error).toBe('Order trace failed');
      expect(rzpMocks.validatePaymentVerification).not.toHaveBeenCalled();
    });
  });

  describe('Price Tampering Prevention', () => {
    it('should ignore client total_amount and recalculate from DB prices', async () => {
      mocks.mockIn.mockResolvedValueOnce({
        data: [{ id: 'item1', price: 200 }],
        error: null,
      });

      const result = await createOrder({
        ...validInput,
        total_amount: 1,
        items: [{ id: 'item1', name: 'Pizza', price: 1, quantity: 2 }],
      } as OrderInput);

      expect(result.success).toBe(true);
      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.total_amount).toBe(436); // 400 items + 36 delivery fee (2.5 km at ₹12)
    });

    it('should reject order with zero quantity item', async () => {
      const result = await createOrder({
        ...validInput,
        items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: 0 }],
      } as OrderInput);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid quantity');
    });

    it('should reject order with negative quantity item', async () => {
      const result = await createOrder({
        ...validInput,
        items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: -1 }],
      } as OrderInput);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid quantity');
    });

    it('CUST-012: accepts the maximum allowed quantity of 20', async () => {
      const result = await createOrder({
        ...validInput,
        items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: 20 }],
      } as OrderInput);
      expect(result.success).toBe(true);
    });

    it('CUST-012: rejects quantity 21 with an explicit error instead of clamping', async () => {
      const result = await createOrder({
        ...validInput,
        items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: 21 }],
      } as OrderInput);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid quantity');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('should reject order with non-existent item IDs', async () => {
      mocks.mockIn.mockResolvedValueOnce({
        data: [],
        error: null,
      });

      const result = await createOrder({
        ...validInput,
        items: [{ id: 'nonexistent-id', name: 'Ghost', price: 100, quantity: 1 }],
      } as OrderInput);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid menu items: Ghost');
    });
  });

  describe('Payment Flow (Online Only)', () => {
    it('should set online orders with order_status=created (pending payment)', async () => {
      const result = await createOrder({ ...validInput, payment_method: 'online' });
      expect(result.success).toBe(true);

      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.order_status).toBe('created');
      expect(rpcCall.p_order.payment_method).toBe('online');
    });
  });

  describe('Double-Payment / Double-Verification Idempotency', () => {
    it('generateRazorpayOrder returns same RP ID on duplicate calls', async () => {
      mocks.mockSingle.mockResolvedValue({
        data: { id: 'order-1', payment_status: 'pending', total_amount: 400, razorpay_order_id: 'rzp_existing', customer_phone: '1234567890' },
        error: null,
      });

      const result1 = await generateRazorpayOrder('order-1');
      const result2 = await generateRazorpayOrder('order-1');
      expect(result1.razorpayOrderId).toBe('rzp_existing');
      expect(result2.razorpayOrderId).toBe('rzp_existing');
      expect(rzpMocks.razorpayOrdersCreate).not.toHaveBeenCalled();
    });

    it('verifyPaymentSignature skips already-paid orders (no double-confirm)', async () => {
      const ORIGINAL_E2E = process.env.E2E_MODE;
      process.env.E2E_MODE = 'true';
      try {
        mocks.mockSingle.mockResolvedValue({
          data: { id: 'order-1', payment_status: 'paid', customer_phone: '1234567890' },
          error: null,
        });

        const result = await verifyPaymentSignature({
          razorpay_order_id: 'rzp_order_123',
          razorpay_payment_id: 'pay_test_abc',
          razorpay_signature: 'sig_123',
        });
        expect(result.success).toBe(true);
        expect(result.message).toBe('Already processed');
        expect(mocks.mockUpdate).not.toHaveBeenCalled();
      } finally {
        process.env.E2E_MODE = ORIGINAL_E2E;
      }
    });

    it('cancelOrder is idempotent â€” second call returns success', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', order_status: 'cancelled', customer_phone: '1234567890' },
        error: null,
      });

      const result = await cancelOrder('order-1', 'Already cancelled');
      expect(result.success).toBe(true);
      expect(result.message).toBe('Order is already cancelled');
    });

    it('cancelOrder rejects double-cancel of delivered order', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', order_status: 'delivered', customer_phone: '1234567890' },
        error: null,
      });

      const result = await cancelOrder('order-1', 'Too late');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/contact the restaurant/i);
    });

    it('allows customer self-cancel after Accept with a stage-1 partial refund', async () => {
      const tenMinutesAgo = new Date(Date.now() - 10 * 60_000).toISOString();
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: 'order-1',
            order_status: 'confirmed',
            customer_phone: '1234567890',
            payment_status: 'paid',
            payment_method: 'online',
            total_amount: 240,
            rider_id: null,
            created_at: tenMinutesAgo,
            accepted_at: tenMinutesAgo,
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            id: 'order-1',
            order_status: 'cancelled',
            payment_status: 'requires_refund',
            cancelled_by: 'customer',
          },
          error: null,
        });

      const result = await cancelOrder('order-1', 'Changed my mind');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          order_status: 'cancelled',
          cancellation_stage: 1,
          cancellation_refund_amount: 240,
        }),
      );
      expect(refundMocks.executeRefund).toHaveBeenCalledWith('order-1', 240);
    });

    it('allows customer self-cancel of an abandoned created order', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: {
          id: 'order-1',
          order_status: 'created',
          customer_phone: '1234567890',
          payment_status: 'pending',
          total_amount: 240,
          rider_id: null,
          created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
        },
        error: null,
      });

      const result = await cancelOrder('order-1', 'Never paid');
      expect(result.success).toBe(true);
    });

    it('cancelOrder rejects when session phone does not match order customer_phone', async () => {
      authMocks.verifyCustomerSession.mockResolvedValueOnce({ success: true, session: { phone: '9999999999', orderIds: ['order-1'], phoneVerified: true } });
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', order_status: 'confirmed', customer_phone: '1234567890' },
        error: null,
      });

      const result = await cancelOrder('order-1', 'Wrong user');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Not authorized');
    });

    it('cancelOrder rejects when order id is not in the session, even with a matching phone', async () => {
      authMocks.verifyCustomerSession.mockResolvedValueOnce({ success: true, session: { phone: '1234567890', orderIds: ['some-other-order'] } });
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', order_status: 'confirmed', customer_phone: '1234567890' },
        error: null,
      });

      const result = await cancelOrder('order-1', 'Different device');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Not authorized');
    });

    it('cancelOrder rejects when no customer session exists', async () => {
      authMocks.verifyCustomerSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await cancelOrder('order-1', 'No session');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Not authorized');
    });
  });

  describe('updateRefundStatus', () => {
    it('should update refund_status for cancelled order', async () => {
      authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: 'order-1', order_status: 'cancelled' }, error: null })
        .mockResolvedValueOnce({ data: { id: 'order-1', refund_status: 'refunded' }, error: null });

      const result = await updateRefundStatus('order-1', 'refunded');
      expect(result.success).toBe(true);
      expect(result.data?.refund_status).toBe('refunded');
    });

    it('should reject update for non-cancelled order', async () => {
      authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: 'order-1', order_status: 'confirmed' },
        error: null,
      });

      const result = await updateRefundStatus('order-1', 'refunded');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Only cancelled orders');
    });

    it('should reject without admin session', async () => {
      authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

      const result = await updateRefundStatus('order-1', 'refunded');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should use verifyAdminSession instead of manual cookie reading', async () => {
      authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: 'order-1', order_status: 'cancelled' }, error: null })
        .mockResolvedValueOnce({ data: { id: 'order-1', refund_status: 'refunded' }, error: null });

      const result = await updateRefundStatus('order-1', 'refunded');
      expect(authMocks.verifyAdminSession).toHaveBeenCalled();
      expect(result.success).toBe(true);
    });

    it('marks refunded: writes both refund_status and payment_status when provider state allows (F4)', async () => {
      authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: 'order-1', order_status: 'cancelled', payment_status: 'requires_refund', payment_method: 'online', razorpay_payment_id: 'pay_123' }, error: null })
        .mockResolvedValueOnce({ data: { payment_status: 'refunded' }, error: null })
        .mockResolvedValueOnce({ data: { id: 'order-1', refund_status: 'refunded', payment_status: 'refunded' }, error: null, count: 1 });

      const result = await updateRefundStatus('order-1', 'refunded');
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        { refund_status: 'refunded', payment_status: 'refunded' },
        { count: 'exact' }
      );
      expect(mocks.mockEq).toHaveBeenCalledWith('order_status', 'cancelled');
    });

    it('refund still pending: reports pending instead of force-closing the order (S1 review #2)', async () => {
      authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: 'order-1', order_status: 'cancelled', payment_status: 'requires_refund', payment_method: 'online', razorpay_payment_id: 'pay_123' }, error: null })
        // executeRefund left the row claimed; no provider receipt yet.
        .mockResolvedValueOnce({ data: { payment_status: 'refund_processing' }, error: null });

      const result = await updateRefundStatus('order-1', 'refunded');

      expect(result.success).toBe(true);
      expect(result.data?.refund_status).toBe('pending');
      expect(result.data?.payment_status).toBe('refund_processing');
      // The claim is never overwritten with a fabricated 'refunded'.
      expect(mocks.mockUpdate).not.toHaveBeenCalledWith(
        expect.objectContaining({ payment_status: 'refunded' }),
        expect.anything()
      );
    });

    it('marks refunded on a COD order: payment_status untouched (F4)', async () => {
      authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: 'order-1', order_status: 'cancelled', payment_status: 'pending' }, error: null })
        .mockResolvedValueOnce({ data: { id: 'order-1', refund_status: 'refunded' }, error: null, count: 1 });

      await updateRefundStatus('order-1', 'refunded');
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ refund_status: 'refunded' }, { count: 'exact' });
    });

    it('marking pending on a paid order moves payment_status to requires_refund (F4)', async () => {
      authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: 'order-1', order_status: 'cancelled', payment_status: 'paid' }, error: null })
        .mockResolvedValueOnce({ data: { id: 'order-1', refund_status: 'pending', payment_status: 'requires_refund' }, error: null, count: 1 });

      await updateRefundStatus('order-1', 'pending');
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        { refund_status: 'pending', payment_status: 'requires_refund' },
        { count: 'exact' }
      );
    });

    it('undoing a completed refund reopens it as requires_refund (BUG-010)', async () => {
      authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: 'order-1', order_status: 'cancelled', payment_status: 'refunded' }, error: null })
        .mockResolvedValueOnce({ data: { id: 'order-1', refund_status: 'pending', payment_status: 'requires_refund' }, error: null, count: 1 });

      const result = await updateRefundStatus('order-1', 'pending');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        { refund_status: 'pending', payment_status: 'requires_refund' },
        { count: 'exact' }
      );
    });
  });

  describe('Server-side delivery fee & input sanitization', () => {
    // Tracer bullet: input names/address with HTML are sanitized before DB insert
    it('should sanitize script tags in customer_name and delivery_address', async () => {
      mocks.mockIn.mockResolvedValueOnce({
        data: [{ id: 'item1', price: 200 }],
        error: null,
      });

      const result = await createOrder({
        ...validInput,
        customer_name: '<script>alert("xss")</script>Test',
        delivery_address: '123 <img src=x onerror=alert(1)> Street',
      });
      expect(result.success).toBe(true);
      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.customer_name).not.toContain('<');
      expect(rpcCall.p_order.delivery_address).not.toContain('<');
    });

    it('should save distance_km and duration_seconds on order creation', async () => {
      mocks.mockIn.mockResolvedValueOnce({
        data: [{ id: 'item1', price: 200 }],
        error: null,
      });

      const result = await createOrder({ ...validInput, lat: 24.79, lng: 85.01 });
      expect(result.success).toBe(true);
      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.distance_km).toBeDefined();
      expect(rpcCall.p_order.duration_seconds).toBeDefined();
    });

    it('should add delivery fee to total_amount on order creation', async () => {
      // Mock menu_items price fetch (terminal: .in())
      mocks.mockIn.mockResolvedValueOnce({
        data: [{ id: 'item1', price: 200 }],
        error: null,
      });
      // Mock restaurant_settings online_status check (terminal: .single())
      mocks.mockSingle.mockResolvedValueOnce({
        data: { online_status: true },
        error: null,
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);
      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      const serverTotal = rpcCall.p_order.total_amount;
      expect(serverTotal).toBeGreaterThanOrEqual(400); // includes delivery fee
    });
  });

  describe('FIX-4: Restaurant Coordinates Validation in createOrder', () => {
    it('should fail with configuration error when restaurant coordinates are missing', async () => {
      const origLat = process.env.NEXT_PUBLIC_RESTO_LAT;
      const origLng = process.env.NEXT_PUBLIC_RESTO_LNG;
      delete process.env.NEXT_PUBLIC_RESTO_LAT;
      delete process.env.NEXT_PUBLIC_RESTO_LNG;
      mocks.mockMaybeSingle.mockImplementation(() =>
        Promise.resolve({ data: null, error: null })
      );

      try {
        const result = await createOrder({
          customer_name: 'Test Customer',
          customer_phone: '9876543210',
          delivery_address: '123 Test St',
          items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: 2 }],
          total_amount: 400,
          payment_method: 'online' as const,
          lat: 24.79,
          lng: 85.01,
        } as unknown as OrderInput);
        expect(result.success).toBe(false);
        expect(result.error).toBe('Restaurant location not configured. Contact support.');
      } finally {
        process.env.NEXT_PUBLIC_RESTO_LAT = origLat;
        process.env.NEXT_PUBLIC_RESTO_LNG = origLng;
      }
    });
  });

  describe('#148: tenant rider base pay split frozen at placement', () => {
    it('freezes rider_earning and rider_base_pay from rider_base_rate_per_km independently of delivery_rate_per_km', async () => {
      mocks.mockIn.mockResolvedValueOnce({
        data: [{ id: 'item1', price: 200, name: 'Pizza' }],
        error: null,
      });
      // distanceKm = 2.5 => ceil(2.5) = 3 started km
      // delivery_rate_per_km = 20 => delivery_fee = 60
      // rider_base_rate_per_km = 14 => rider_base_pay = rider_earning = 42
      mocks.mockMaybeSingle.mockImplementation(() => {
        if (currentTable === 'restaurants') {
          return Promise.resolve({ data: { latitude: 24.79, longitude: 85.01 }, error: null });
        }
        if (currentTable === 'restaurant_settings_v2') {
          return Promise.resolve({
            data: {
              delivery_rate_per_km: 20,
              rider_base_rate_per_km: 14,
              delivery_enabled: true,
            },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const result = await createOrder({
        ...validInput,
        rider_earning: 999,
        rider_base_pay: 999,
      } as unknown as OrderInput);

      expect(result.success).toBe(true);
      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.delivery_fee).toBe(60);
      expect(rpcCall.p_order.rider_base_pay).toBe(42);
      expect(rpcCall.p_order.rider_return_pay).toBe(0);
      expect(rpcCall.p_order.rider_peak_pay).toBe(0);
      expect(rpcCall.p_order.rider_earning).toBe(42);
    });

    it('freezes rider_return_pay when return_pay_enabled is true and rider_peak_pay=0 at placement', async () => {
      mocks.mockIn.mockResolvedValueOnce({
        data: [{ id: 'item1', price: 200, name: 'Pizza' }],
        error: null,
      });
      // distanceKm = 2.5 => basePay = ceil(2.5)*14 = 42; returnPay = round(2.5 * 4) = 10
      mocks.mockMaybeSingle.mockImplementation(() => {
        if (currentTable === 'restaurants') {
          return Promise.resolve({ data: { latitude: 24.79, longitude: 85.01 }, error: null });
        }
        if (currentTable === 'restaurant_settings_v2') {
          return Promise.resolve({
            data: {
              delivery_rate_per_km: 20,
              rider_base_rate_per_km: 14,
              return_pay_enabled: true,
              return_pay_per_km: 4,
              delivery_enabled: true,
            },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(true);
      const rpcCall = mocks.mockRpc.mock.calls[0][1];
      expect(rpcCall.p_order.rider_base_pay).toBe(42);
      expect(rpcCall.p_order.rider_return_pay).toBe(10);
      expect(rpcCall.p_order.rider_peak_pay).toBe(0);
      expect(rpcCall.p_order.rider_earning).toBe(52);
    });

    it('freezes rider_peak_pay and rider_earning inside IST peak window and 0 at end-exclusive boundary', async () => {
      vi.useFakeTimers();
      try {
        // 19:30 IST = 14:00 UTC (inside [19:00, 22:00) IST)
        vi.setSystemTime(new Date('2026-12-27T14:00:00.000Z'));
        mocks.mockIn.mockResolvedValueOnce({
          data: [{ id: 'item1', price: 200, name: 'Pizza' }],
          error: null,
        });
        mocks.mockMaybeSingle.mockImplementation(() => {
          if (currentTable === 'restaurants') {
            return Promise.resolve({ data: { latitude: 24.79, longitude: 85.01 }, error: null });
          }
          if (currentTable === 'restaurant_settings_v2') {
            return Promise.resolve({
              data: {
                delivery_rate_per_km: 20,
                rider_base_rate_per_km: 14,
                return_pay_enabled: true,
                return_pay_per_km: 4,
                peak_pay_enabled: true,
                peak_pay_start: '19:00',
                peak_pay_end: '22:00',
                peak_pay_amount: 25,
                delivery_enabled: true,
              },
              error: null,
            });
          }
          return Promise.resolve({ data: null, error: null });
        });

        const insideResult = await createOrder(validInput);
        expect(insideResult.success).toBe(true);
        expect(mocks.mockSelect).toHaveBeenCalledWith(
          expect.stringMatching(/peak_pay_enabled.*peak_pay_start.*peak_pay_end.*peak_pay_amount/),
        );
        const insideRpc = mocks.mockRpc.mock.calls[0][1];
        expect(insideRpc.p_order.rider_base_pay).toBe(42);
        expect(insideRpc.p_order.rider_return_pay).toBe(10);
        expect(insideRpc.p_order.rider_peak_pay).toBe(25);
        expect(insideRpc.p_order.rider_earning).toBe(77);

        // 22:00 IST = 16:30 UTC (end-exclusive -> outside peak window)
        vi.setSystemTime(new Date('2026-12-27T16:30:00.000Z'));
        mocks.mockRpc.mockClear();
        mocks.mockIn.mockResolvedValueOnce({
          data: [{ id: 'item1', price: 200, name: 'Pizza' }],
          error: null,
        });

        const outsideResult = await createOrder({
          ...validInput,
          idempotency_key: '123e4567-e89b-12d3-a456-426614174099',
        });
        expect(outsideResult.success).toBe(true);
        const outsideRpc = mocks.mockRpc.mock.calls[0][1];
        expect(outsideRpc.p_order.rider_base_pay).toBe(42);
        expect(outsideRpc.p_order.rider_return_pay).toBe(10);
        expect(outsideRpc.p_order.rider_peak_pay).toBe(0);
        expect(outsideRpc.p_order.rider_earning).toBe(52);
      } finally {
        vi.useRealTimers();
      }
    });

    it('fails closed when restaurant_settings_v2 read returns an error', async () => {
      mocks.mockIn.mockResolvedValueOnce({
        data: [{ id: 'item1', price: 200, name: 'Pizza' }],
        error: null,
      });
      mocks.mockMaybeSingle.mockImplementation(() => {
        if (currentTable === 'restaurants') {
          return Promise.resolve({ data: { latitude: 24.79, longitude: 85.01 }, error: null });
        }
        if (currentTable === 'restaurant_settings_v2') {
          return Promise.resolve({ data: null, error: { message: 'settings read failed' } });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const result = await createOrder(validInput);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/delivery|settings/i);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('stage-3 customer cancel strips return & peak pay and keeps frozen rider_base_pay, never delivery_fee', async () => {
      const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: 'order-1',
            order_status: 'out_for_delivery',
            customer_phone: '1234567890',
            payment_status: 'paid',
            payment_method: 'online',
            total_amount: 460,
            delivery_fee: 60,
            rider_earning: 57,
            rider_base_pay: 42,
            rider_return_pay: 10,
            rider_peak_pay: 5,
            distance_km: 2.5,
            restaurant_id: 'tenant-A',
            rider_id: 'rider-1',
            created_at: fiveMinutesAgo,
            accepted_at: fiveMinutesAgo,
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            id: 'order-1',
            order_status: 'cancelled',
            payment_status: 'requires_refund',
            cancelled_by: 'customer',
          },
          error: null,
        });

      const result = await cancelOrder('order-1', 'Too late');
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          order_status: 'cancelled',
          cancellation_stage: 3,
          rider_earning: 42,
          rider_return_pay: 0,
          rider_peak_pay: 0,
        }),
      );
    });

    it('stage-3 customer cancel on legacy order (null rider_base_pay) keeps stored rider_earning and zeroes return/peak pay', async () => {
      const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: 'order-1',
            order_status: 'out_for_delivery',
            customer_phone: '1234567890',
            payment_status: 'paid',
            payment_method: 'online',
            total_amount: 460,
            delivery_fee: 60,
            rider_earning: 35,
            rider_base_pay: null,
            distance_km: 2.5,
            restaurant_id: 'tenant-A',
            rider_id: 'rider-1',
            created_at: fiveMinutesAgo,
            accepted_at: fiveMinutesAgo,
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            id: 'order-1',
            order_status: 'cancelled',
            payment_status: 'requires_refund',
            cancelled_by: 'customer',
          },
          error: null,
        });

      const result = await cancelOrder('order-1', 'Too late');
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          order_status: 'cancelled',
          cancellation_stage: 3,
          rider_earning: 35,
          rider_return_pay: 0,
          rider_peak_pay: 0,
        }),
      );
    });

    it('stage-2 customer cancel with an assigned rider zeroes earning, return pay, and peak pay', async () => {
      const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: 'order-1',
            order_status: 'ready',
            customer_phone: '1234567890',
            payment_status: 'paid',
            payment_method: 'online',
            total_amount: 460,
            delivery_fee: 60,
            rider_earning: 52,
            rider_base_pay: 42,
            rider_return_pay: 10,
            rider_peak_pay: 0,
            distance_km: 2.5,
            restaurant_id: 'tenant-A',
            rider_id: 'rider-1',
            created_at: fiveMinutesAgo,
            accepted_at: fiveMinutesAgo,
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            id: 'order-1',
            order_status: 'cancelled',
            payment_status: 'requires_refund',
            cancelled_by: 'customer',
          },
          error: null,
        });

      const result = await cancelOrder('order-1', 'Changed mind');
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          order_status: 'cancelled',
          cancellation_stage: 2,
          rider_earning: 0,
          rider_return_pay: 0,
          rider_peak_pay: 0,
        }),
      );
    });
  });
});

