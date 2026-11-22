import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({
  from: vi.fn(),
  queue: [] as Array<{ data?: unknown; error?: { message: string; code?: string } | null }>,
  updates: [] as unknown[],
  filters: [] as Array<[string, unknown]>,
}));

const auth = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
}));

const rzp = vi.hoisted(() => ({
  payments: { fetch: vi.fn(), refund: vi.fn() },
  orders: { create: vi.fn(), fetch: vi.fn() },
}));

const cookieGet = vi.hoisted(() => vi.fn());
const validatePaymentVerification = vi.hoisted(() => vi.fn(() => true));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'tenant-a',
  TenantResolutionError: class TenantResolutionError extends Error {},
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
  validatePaymentVerification,
}));

vi.mock('razorpay', () => {
  class MockRazorpay {
    static validateWebhookSignature = vi.fn(() => true);
    payments = rzp.payments;
    orders = rzp.orders;
  }
  return { default: MockRazorpay };
});

vi.mock('@/app/actions/distanceActions', () => ({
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

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

function queryLink(result: { data?: unknown; error?: { message: string } | null }) {
  const q: Record<string, unknown> = {};
  const self = () => q;
  q.select = vi.fn(self);
  q.eq = vi.fn((col: string, val: unknown) => {
    db.filters.push([col, val]);
    return q;
  });
  q.neq = vi.fn(self);
  q.in = vi.fn((col: string, val: unknown) => {
    db.filters.push([col, val]);
    return q;
  });
  q.is = vi.fn((col: string, val: unknown) => {
    db.filters.push([col, val]);
    return q;
  });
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
  db.filters.length = 0;
  validatePaymentVerification.mockReturnValue(true);
  rzp.payments.fetch.mockReset();
  rzp.payments.fetch.mockResolvedValue({ id: 'pay_1', status: 'captured', amount: 45000, amount_refunded: 0 });
  db.from.mockImplementation(() => queryLink(db.queue.shift() ?? { data: null, error: null }));
});

describe('BUG-038 — Razorpay order attach must be an atomic conditional claim', () => {
  it('scopes the attach with razorpay_order_id IS NULL and reuses the race winner', async () => {
    auth.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '9800000001', orderIds: [ORDER_ID] },
    });
    cookieGet.mockReturnValue({ name: 'customer_session', value: 'token' });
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
      // Atomic claim loses the race (0 rows matched).
      { data: null, error: { message: 'PGRST116' } },
      // Re-read sees the winner's id.
      { data: { razorpay_order_id: 'order_winner' }, error: null },
    );
    rzp.orders.create.mockResolvedValue({ id: 'order_loser' });
    rzp.orders.fetch.mockResolvedValue({ amount: 23000 });

    const { generateRazorpayOrder } = await import('@/app/actions/orderActions');
    const result = await generateRazorpayOrder(ORDER_ID);

    expect(result.success).toBe(true);
    expect(result.razorpayOrderId).toBe('order_winner');
    expect(result.amount).toBe(23000);
    expect(db.filters).toContainEqual(['razorpay_order_id', null]);
  });

  it('attaches and returns the new order when it wins the claim', async () => {
    auth.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '9800000001', orderIds: [ORDER_ID] },
    });
    cookieGet.mockReturnValue({ name: 'customer_session', value: 'token' });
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
      { data: { razorpay_order_id: 'order_new' }, error: null },
    );
    rzp.orders.create.mockResolvedValue({ id: 'order_new' });

    const { generateRazorpayOrder } = await import('@/app/actions/orderActions');
    const result = await generateRazorpayOrder(ORDER_ID);

    expect(result.success).toBe(true);
    expect(result.razorpayOrderId).toBe('order_new');
    expect(rzp.orders.fetch).not.toHaveBeenCalled();
  });
});

describe('BUG-045 — refund flag must be guarded by order_status = cancelled', () => {
  it('adds the cancelled guard to the requires_refund update', async () => {
    validatePaymentVerification.mockReturnValue(true);
  rzp.payments.fetch.mockReset();
  rzp.payments.fetch.mockResolvedValue({ id: 'pay_1', status: 'captured', amount: 45000, amount_refunded: 0 });
    db.queue.push(
      {
        data: { id: ORDER_ID, payment_status: 'pending', order_status: 'cancelled', cancelled_by: 'auto', total_amount: 450, customer_phone: '9800000001' },
        error: null,
      },
      // Revive refused (already refunded/processed): 0 rows.
      { data: null, error: null },
      // Refund-flag update.
      { data: null, error: null },
    );

    const { verifyPaymentSignature } = await import('@/app/actions/orderActions');
    const result = await verifyPaymentSignature({
      razorpay_order_id: 'order_rp',
      razorpay_payment_id: 'pay_1',
      razorpay_signature: 'sig',
    });

    expect(result.success).toBe(true);
    expect(db.filters).toContainEqual(['order_status', 'cancelled']);
  });
});
