import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockVerifyCustomerSession: vi.fn(),
  mockHeadersGet: vi.fn((_name: string): string | null => null),
  mockGetTenantSlugFromHeaders: vi.fn(async (): Promise<string | null> => null),
  mockRequireTenant: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: mocks.mockVerifyCustomerSession,
}));

vi.mock('@/lib/tenant', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant')>('@/lib/tenant');
  return {
    ...actual,
    getTenantSlugFromHeaders: mocks.mockGetTenantSlugFromHeaders,
    requireTenant: mocks.mockRequireTenant,
  };
});

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true })),
}));

vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue({
    get: (name: string) => mocks.mockHeadersGet(name),
  }),
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn(),
    set: vi.fn(),
  }),
}));

import { getOrderTrackingData, getTrackingLink } from '@/app/actions/trackActions';
import { signTrackingToken } from '@/lib/trackingToken';

describe('trackActions token authorization (VC-2.3)', () => {
  const ORDER_X = '123e4567-e89b-12d3-a456-426614174001';
  const ORDER_Y = '123e4567-e89b-12d3-a456-426614174002';
  const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  const mockOrderRow = {
    id: ORDER_X,
    restaurant_id: TENANT_A,
    friendly_id: 'F-101',
    customer_name: 'Amit Patel',
    customer_phone: '+919123456789',
    delivery_address: '10 Marine Drive',
    items: [{ name: 'Pav Bhaji', quantity: 2, price: 150 }],
    total_amount: 300,
    payment_method: 'cod',
    payment_status: 'pending',
    order_status: 'out_for_delivery',
    delivery_code_required: true,
    delivery_code_encrypted: null,
    delivery_code_verified_at: null,
    created_at: new Date().toISOString(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('JWT_SECRET', 'test-jwt-secret-must-be-at-least-32-chars-long');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://hardcoded-should-not-win.example.com');
    mocks.mockHeadersGet.mockImplementation((name: string) =>
      name === 'host' ? 'orders.example.com' : null
    );
    mocks.mockGetTenantSlugFromHeaders.mockResolvedValue(null);
    mocks.mockRequireTenant.mockResolvedValue({
      id: TENANT_A,
      slug: 'bistro-a',
      name: 'Bistro A',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });

    mocks.mockRpc.mockResolvedValue({ data: new Date().toISOString(), error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('authorizes session holder and returns viewer: "session"', async () => {
    mocks.mockVerifyCustomerSession.mockResolvedValue({
      success: true,
      session: { orderIds: [ORDER_X], phone: '+919123456789', phoneVerified: true },
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: mockOrderRow, error: null }),
        }),
      }),
    });

    const res = await getOrderTrackingData(ORDER_X);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.viewer).toBe('session');
      expect(res.order.id).toBe(ORDER_X);
    }
  });

  it('authorizes valid tracking token for order X and returns viewer: "link"', async () => {
    // No session
    mocks.mockVerifyCustomerSession.mockResolvedValue({ success: false });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: mockOrderRow, error: null }),
        }),
      }),
    });

    const tokenX = await signTrackingToken(ORDER_X);
    const res = await getOrderTrackingData(ORDER_X, tokenX);

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.viewer).toBe('link');
      expect(res.order.id).toBe(ORDER_X);
    }
  });

  it('rejects token for order X when requesting order Y without querying DB', async () => {
    mocks.mockVerifyCustomerSession.mockResolvedValue({ success: false });

    const tokenX = await signTrackingToken(ORDER_X);
    const res = await getOrderTrackingData(ORDER_Y, tokenX);

    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.reason).toBe('not_found');
    }
    // Database was never queried for order Y
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('rejects tampered or invalid token with no DB query', async () => {
    mocks.mockVerifyCustomerSession.mockResolvedValue({ success: false });

    const res = await getOrderTrackingData(ORDER_X, 'invalid-token-string');
    expect(res.success).toBe(false);
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('reveals delivery code to link viewer during out_for_delivery', async () => {
    mocks.mockVerifyCustomerSession.mockResolvedValue({ success: false });

    const { buildDeliveryCode } = await import('@/lib/deliveryCode');
    const { code, encrypted } = buildDeliveryCode(ORDER_X);

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data: {
                ...mockOrderRow,
                delivery_code_required: true,
                delivery_code_encrypted: encrypted,
                order_status: 'out_for_delivery',
              },
              error: null,
            }),
        }),
      }),
    });

    const tokenX = await signTrackingToken(ORDER_X);
    const res = await getOrderTrackingData(ORDER_X, tokenX);

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.deliveryCode).toBe(code);
      // order object does not leak ciphertext
      expect((res.order as Record<string, unknown>).delivery_code_encrypted).toBeUndefined();
    }
  });

  it('getTrackingLink builds https://<host>/<slug>/t/<token> from request host and verified tenant', async () => {
    mocks.mockVerifyCustomerSession.mockResolvedValue({
      success: true,
      session: { orderIds: [ORDER_X] },
    });
    mocks.mockGetTenantSlugFromHeaders.mockResolvedValue('bistro-a');
    mocks.mockHeadersGet.mockImplementation((name: string) =>
      name === 'x-forwarded-host' ? 'saas.example.com' : null
    );
    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: { id: ORDER_X, restaurant_id: TENANT_A }, error: null }),
        }),
      }),
    });

    const res = await getTrackingLink(ORDER_X);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.url).toMatch(/^https:\/\/saas\.example\.com\/bistro-a\/t\/.+/);
      expect(res.url).not.toContain('hardcoded-should-not-win');
    }
  });

  it('getTrackingLink rejects when request tenant does not own the order', async () => {
    mocks.mockVerifyCustomerSession.mockResolvedValue({
      success: true,
      session: { orderIds: [ORDER_X] },
    });
    mocks.mockGetTenantSlugFromHeaders.mockResolvedValue('bistro-b');
    mocks.mockRequireTenant.mockResolvedValue({
      id: TENANT_B,
      slug: 'bistro-b',
      name: 'Bistro B',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: { id: ORDER_X, restaurant_id: TENANT_A }, error: null }),
        }),
      }),
    });

    const res = await getTrackingLink(ORDER_X);
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error).toBe('Order not found');
    }
  });

  it('getOrderTrackingData rejects order belonging to a different tenant slug', async () => {
    mocks.mockVerifyCustomerSession.mockResolvedValue({ success: false });
    mocks.mockGetTenantSlugFromHeaders.mockResolvedValue('bistro-b');
    mocks.mockRequireTenant.mockResolvedValue({
      id: TENANT_B,
      slug: 'bistro-b',
      name: 'Bistro B',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });

    const tokenA = await signTrackingToken(ORDER_X, TENANT_A);
    const res = await getOrderTrackingData(ORDER_X, tokenA);
    expect(res).toEqual({ success: false, reason: 'not_found' });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('getTrackingLink refuses unauthorized caller', async () => {
    mocks.mockVerifyCustomerSession.mockResolvedValue({ success: false });

    const res = await getTrackingLink(ORDER_X);
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error).toBe('Unauthorized');
    }
  });
});
