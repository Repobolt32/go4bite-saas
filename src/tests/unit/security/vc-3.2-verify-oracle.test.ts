// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockSingle: vi.fn(),
  mockUpdate: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
}));

const rzpMocks = vi.hoisted(() => ({
  validatePaymentVerification: vi.fn(() => true),
  paymentsFetch: vi.fn(() => Promise.resolve({ id: 'pay_123', status: 'captured', amount: 40000, amount_refunded: 0 })),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn() }),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
  verifyAdminSession: vi.fn().mockResolvedValue({ success: false }),
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  PaymentTenantError: class PaymentTenantError extends Error {
    constructor(m: string) {
      super(m);
      this.name = 'PaymentTenantError';
    }
  },
  resolveRazorpayCredentials: vi.fn().mockResolvedValue({ keyId: 'rzp_test_123', keySecret: 'secret_123' }),
  getDeploymentTenantId: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: vi.fn(async () => ({
    payments: { fetch: rzpMocks.paymentsFetch },
  })),
}));

vi.mock('razorpay/dist/utils/razorpay-utils', () => ({
  validatePaymentVerification: rzpMocks.validatePaymentVerification,
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: vi.fn(async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

import { verifyPaymentSignature } from '@/app/actions/orderActions';

describe('VC-3.2: Payment verification is not an anonymous oracle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const callbackPayload = {
    razorpay_order_id: 'rzp_order_test_999',
    razorpay_payment_id: 'pay_test_999',
    razorpay_signature: 'sig_test_999',
  };

  it('rejects unauthenticated caller with Unauthorized when session is missing', async () => {
    authMocks.verifyCustomerSession.mockResolvedValue({ success: false });

    const res = await verifyPaymentSignature(callbackPayload);

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/unauthorized/i);
    expect(rzpMocks.paymentsFetch).not.toHaveBeenCalled();
  });

  it('rejects caller whose customer session does not own the order', async () => {
    // Session is for a different order/phone
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '9999999999', orderIds: ['different-order-uuid'] },
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({
                data: {
                  id: 'victim-order-uuid',
                  customer_phone: '1111111111',
                  payment_status: 'pending',
                  total_amount: 500,
                  restaurant_id: null,
                },
                error: null,
              }),
          }),
        }),
      }),
    });

    const res = await verifyPaymentSignature(callbackPayload);

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/unauthorized|not your order/i);
    expect(rzpMocks.paymentsFetch).not.toHaveBeenCalled();
  });

  it('throttles verification calls when rate limit is exceeded (>10 calls/min)', async () => {
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '9876543210', orderIds: ['my-order-uuid'] },
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({
                data: {
                  id: 'my-order-uuid',
                  customer_phone: '9876543210',
                  payment_status: 'pending',
                  total_amount: 500,
                  restaurant_id: null,
                },
                error: null,
              }),
          }),
        }),
      }),
      update: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                single: () => Promise.resolve({ data: { id: 'my-order-uuid' }, error: null }),
              }),
            }),
          }),
        }),
      }),
    });

    // Make 10 successful/allowed calls
    for (let i = 0; i < 10; i++) {
      await verifyPaymentSignature(callbackPayload);
    }

    // 11th call must be throttled
    const eleventh = await verifyPaymentSignature(callbackPayload);
    expect(eleventh.success).toBe(false);
    expect(eleventh.error?.toLowerCase()).toMatch(/rate limit|too many|throttl/i);
  });
});
