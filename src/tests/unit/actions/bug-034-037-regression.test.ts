import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * RED regression suite for the 2026-09-18 deep-audit must-fix bugs.
 * (BUG-034, BUG-035, BUG-036, BUG-037.)
 *
 * Each test encodes the FIXED contract and MUST FAIL against the current code.
 * Green = bug fixed. Do not weaken these assertions to make them pass.
 *
 * BUG-033 (batch RPCs raise PG 42883 on live DB) has no test here — it is a
 * database fix and is already covered RED by
 *   src/tests/integration/batch_held_pair_rpc.test.ts
 *   src/tests/e2e/batch-posthoc-merge.spec.ts
 */

const db = vi.hoisted(() => ({
  from: vi.fn(),
  queue: [] as Array<{ data?: unknown; error?: { message: string } | null }>,
  updates: [] as unknown[],
}));

const auth = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
  verifyRiderToken: vi.fn(),
  verifyRiderSession: vi.fn(),
  signRiderSession: vi.fn(),
  refreshRiderToken: vi.fn(),
}));

const rzp = vi.hoisted(() => ({
  payments: {
    fetch: vi.fn(),
    refund: vi.fn(),
    fetchMultipleRefund: vi.fn(async () => ({ items: [] as Array<{ status?: string; amount?: number }> })),
  },
  orders: { create: vi.fn(), fetch: vi.fn() },
}));

const cookieGet = vi.hoisted(() => vi.fn());

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from },
}));

vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...auth,
}));

vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/rateLimit', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ set: vi.fn(), get: cookieGet, delete: vi.fn() }),
  headers: vi.fn().mockResolvedValue({ get: vi.fn() }),
}));

vi.mock('razorpay/dist/utils/razorpay-utils', () => ({
  validatePaymentVerification: vi.fn(() => true),
}));

vi.mock('razorpay', () => {
  class MockRazorpay {
    static validateWebhookSignature = vi.fn(() => true);
    payments = rzp.payments;
    orders = rzp.orders;
  }
  return { default: MockRazorpay };
});

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
}));

const credMocks = vi.hoisted(() => ({
  getDeploymentTenantId: vi.fn(async (): Promise<string | null> => null),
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

vi.mock('@/lib/requestTenant', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveReadTenant: vi.fn(async () => ({
    ok: true,
    tenantId: 'tenant-1',
    source: 'path',
  })),
}));

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_ID = '22222222-2222-4222-8222-222222222222';

/** Chainable + awaitable fake query. Tolerates any .select/.eq/.in/.update/.single shape. */
function queryLink(result: { data?: unknown; error?: { message: string } | null }) {
  const q: Record<string, unknown> = {};
  const self = () => q;
  q.select = vi.fn(self);
  q.eq = vi.fn(self);
  q.in = vi.fn(self);
  q.is = vi.fn(self);
  q.update = vi.fn((payload: unknown) => {
    db.updates.push(payload);
    return q;
  });
  q.single = vi.fn(() => Promise.resolve(result));
  q.then = (resolve: (v: unknown) => void) => resolve(result);
  return q;
}

beforeEach(() => {
  db.queue.length = 0;
  db.updates.length = 0;
  db.from.mockImplementation(() => queryLink(db.queue.shift() ?? { data: null, error: null }));
});

describe('BUG-034 — initiateRefund must not over-refund after a partial refund', () => {
  it('refunds only the remaining balance (amount - amount_refunded)', async () => {
    auth.verifyAdminSession.mockResolvedValue({ success: true });
    db.queue.push(
      { data: { id: ORDER_ID, payment_status: 'paid', razorpay_payment_id: 'pay_partial', restaurant_id: 'tenant-1' }, error: null },
      { data: { id: ORDER_ID, payment_status: 'refund_processing' }, error: null },
      { data: null, error: null },
    );
    rzp.payments.fetch.mockResolvedValue({ amount: 10000, amount_refunded: 4000 });
    rzp.payments.refund.mockResolvedValue({ id: 'rfnd_1' });

    const { initiateRefund } = await import('@/app/actions/ownerActions');
    const result = await initiateRefund(ORDER_ID);

    expect(result.success).toBe(true);
    expect(rzp.payments.refund).toHaveBeenCalledWith(
      'pay_partial',
      expect.objectContaining({ amount: 6000 }),
    );
  });
});

describe('BUG-035 — logoutRider must be authenticated', () => {
  it('rejects a caller with no rider session and does not bump token_version', async () => {
    auth.verifyRiderSession.mockResolvedValue({ success: false });
    auth.verifyRiderToken.mockResolvedValue({ success: false });
    cookieGet.mockReturnValue(undefined);

    const { logoutRider } = await import('@/app/actions/riderActions');
    const result = await logoutRider(RIDER_ID);

    expect(result.success).toBe(false);
    expect(db.updates).toHaveLength(0);
  });
});

describe('BUG-036 — generateRazorpayOrder must verify ownership', () => {
  it('rejects a caller who has no session for the order', async () => {
    auth.verifyCustomerSession.mockResolvedValue({ success: false });
    cookieGet.mockReturnValue(undefined);
    db.queue.push({
      data: {
        id: ORDER_ID,
        payment_status: 'created',
        total_amount: 230,
        customer_phone: '9999999999',
        razorpay_order_id: null,
      },
      error: null,
    });
    rzp.orders.create.mockResolvedValue({ id: 'order_rp_1' });

    const { generateRazorpayOrder } = await import('@/app/actions/orderActions');
    const result = await generateRazorpayOrder(ORDER_ID);

    expect(result.success).toBe(false);
  });
});

describe('BUG-037 — a failed razorpay_order_id trace write must not report success', () => {
  it('returns success:false when persisting razorpay_order_id fails', async () => {
    auth.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '9800000001', orderIds: [ORDER_ID] },
    });
    cookieGet.mockReturnValue({ name: 'customer_session', value: 'test-token' });
    db.queue.push(
      {
        data: {
          id: ORDER_ID,
          payment_status: 'created',
          total_amount: 230,
          customer_phone: '9800000001',
          razorpay_order_id: null,
        },
        error: null,
      },
      { data: null, error: { message: 'connection reset' } },
    );
    rzp.orders.create.mockResolvedValue({ id: 'order_rp_2' });

    const { generateRazorpayOrder } = await import('@/app/actions/orderActions');
    const result = await generateRazorpayOrder(ORDER_ID);

    expect(result.success).toBe(false);
  });
});
