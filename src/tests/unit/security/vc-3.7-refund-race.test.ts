// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const ORDER = '22222222-2222-4222-8222-222222222222';
const PAYMENT = 'pay_vc37';

const mocks = vi.hoisted(() => ({
  refund: vi.fn(),
  fetchPayment: vi.fn(),
  fetchMultipleRefund: vi.fn(async () => ({ items: [] as Array<{ status?: string; amount?: number }> })),
  provider: { amountRefunded: 0, refundCalls: 0 },
  state: { paymentStatus: 'paid' },
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn() }),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: vi.fn(async () => ({ kind: 'apex' })),
  resolveOrderTenant: vi.fn(async () => null),
  resolveReadTenant: vi.fn(async () => ({
    ok: true,
    tenantId: 'resto-1',
    source: 'path',
  })),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true, session: { role: 'admin' } })),
}));

vi.mock('@/lib/validation', () => ({
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
  getGoogleMapsRouteMatrixData: vi.fn(),
}));

vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn() }));

vi.mock('@/lib/razorpayCredentials', () => ({
  resolveRazorpayCredentials: vi.fn(async () => ({
    keyId: 'rzp_test_key',
    keySecret: 'test_secret',
    webhookSecret: '',
  })),
}));

vi.mock('razorpay', () => ({
  default: class MockRazorpay {
    payments = {
      fetch: mocks.fetchPayment,
      refund: mocks.refund,
      fetchMultipleRefund: mocks.fetchMultipleRefund,
    };
  },
}));

vi.mock('@/lib/supabaseAdmin', () => {
  const ordersTable = {
    select: () => {
      const q = {
        eq: () => q,
        single: async () => ({
          data: {
            id: ORDER,
            payment_status: mocks.state.paymentStatus,
            razorpay_payment_id: PAYMENT,
            restaurant_id: 'resto-1',
          },
          error: null,
        }),
      };
      return q;
    },
    update: (patch: { payment_status?: string }) => {
      const claim = patch.payment_status === 'refund_processing';
      const chain = {
        eq: () => chain,
        in: () => chain,
        select: () => ({
          single: async () => {
            // Atomic compare-and-set on payment_status.
            if (claim && (mocks.state.paymentStatus === 'paid' || mocks.state.paymentStatus === 'requires_refund')) {
              mocks.state.paymentStatus = 'refund_processing';
              return { data: { id: ORDER }, error: null };
            }
            return { data: null, error: { message: 'no rows matched' } };
          },
        }),
        then: (resolve: (value: unknown) => void) => {
          if (!claim && patch.payment_status) {
            mocks.state.paymentStatus = patch.payment_status;
          }
          resolve({ data: null, error: null });
        },
      };
      return chain;
    },
  };

  return {
    supabaseAdmin: {
      from: (table: string) => (table === 'orders' ? ordersTable : { select: () => ({}) }),
      rpc: vi.fn(),
    },
  };
});

import { initiateRefund } from '@/app/actions/ownerActions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.paymentStatus = 'paid';
  mocks.provider.amountRefunded = 0;
  mocks.provider.refundCalls = 0;

  mocks.fetchPayment.mockImplementation(async () => {
    // Let both invocations read the paid order before either claims.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { amount: 24000, amount_refunded: mocks.provider.amountRefunded };
  });

  mocks.refund.mockImplementation(async (_paymentId: string, options: { amount: number }) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    mocks.provider.refundCalls += 1;
    mocks.provider.amountRefunded += options.amount;
    return { id: 'rfnd_vc37', amount: options.amount };
  });
});

describe('VC-3.7: concurrent refund attempts', () => {
  it('issues exactly one provider refund and one "already in progress" result', async () => {
    const [first, second] = await Promise.all([initiateRefund(ORDER), initiateRefund(ORDER)]);

    const results = [first, second];
    const successes = results.filter((r) => r.success);
    const failures = results.filter((r) => !r.success);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0].error).toMatch(/already in progress|already been refunded/i);

    expect(mocks.refund).toHaveBeenCalledTimes(1);
    expect(mocks.refund).toHaveBeenCalledWith(PAYMENT, expect.objectContaining({ amount: 24000 }));
    expect(mocks.provider.refundCalls).toBe(1);
    expect(mocks.provider.amountRefunded).toBe(24000);
    // BUG-A: the winner left the claimed row in refund_processing — the status-less
    // receipt is NOT provider confirmation. The webhook/sweep performs close-out.
    // (One claim, one loser: refundProcessing row + one "already in progress" result.)
    expect(mocks.state.paymentStatus).toBe('refund_processing');
  });
});
