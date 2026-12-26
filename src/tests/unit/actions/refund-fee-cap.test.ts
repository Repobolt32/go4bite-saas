import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * BUG-10 (corrected) — Razorpay does NOT cap refunds at `amount - fee - tax`.
 *
 * The first live probe looked like a fee cap: payment 63500p, fee 1498p,
 * tax 228p; refunds of 63400p and 63500p were rejected with 400 while
 * 61774p (amount - fee - tax) succeeded. That was a red herring: the
 * merchant balance at that moment was exactly the net proceeds of the
 * payment. After other test payments credited the balance, the last 1726p
 * refund succeeded too (payment ended fully refunded, 63500p).
 *
 * A failed gross refund therefore means "retry later", never "close the
 * order as refunded with a fee shortfall". The only legitimate shortfall is
 * when the provider has ALREADY refunded part of the payment elsewhere
 * (amount_refunded > 0): then retry the gross residual and close once the
 * provider has paid the full entitlement or nothing is left.
 */

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const auth = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
}));
const razorpayPkg = vi.hoisted(() => ({
  validateWebhookSignature: vi.fn(() => true),
  fetch: vi.fn(),
  refund: vi.fn(),
  fetchMultipleRefund: vi.fn(async () => ({ items: [] as Array<{ status?: string; amount?: number }> })),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from, rpc: db.rpc },
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: auth.verifyAdminSession,
  verifyCustomerSession: auth.verifyCustomerSession,
  signCustomerSession: auth.signCustomerSession,
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ set: vi.fn(), get: vi.fn(), delete: vi.fn() }),
  headers: vi.fn().mockResolvedValue({ get: vi.fn() }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('razorpay/dist/utils/razorpay-utils', () => ({
  validatePaymentVerification: vi.fn(() => true),
}));

vi.mock('razorpay', () => {
  class MockRazorpay {
    static validateWebhookSignature = razorpayPkg.validateWebhookSignature;
    payments = { fetch: razorpayPkg.fetch, refund: razorpayPkg.refund, fetchMultipleRefund: razorpayPkg.fetchMultipleRefund };
    orders = { create: vi.fn(), fetch: vi.fn() };
  }
  return { default: MockRazorpay };
});

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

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

const refundMocks = vi.hoisted(() => ({
  executeRefund: vi.fn(),
  loadRazorpayClient: vi.fn(),
}));

vi.mock('@/lib/refundExecution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/refundExecution')>();
  return {
    ...actual,
    // Only the client loader is mocked (for the cron tests); executeRefund
    // itself stays REAL so it is exercised by execution.
    loadRazorpayClient: refundMocks.loadRazorpayClient,
  };
});

vi.mock('@/lib/license', () => ({
  getLicenseState: vi.fn().mockResolvedValue('active'),
}));

import { executeRefund } from '@/lib/refundExecution';
import { recoverStuckRefunds } from '@/app/actions/ownerActions';

type QueryResult = { data?: unknown; error?: { message: string; code?: string } | null; count?: number };

/** Chainable + awaitable fake query node. */
function qLink(result: QueryResult) {
  const q = {
    select: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    neq: vi.fn(),
    lt: vi.fn(),
    is: vi.fn(),
    single: vi.fn(),
    maybeSingle: vi.fn(),
    then: (resolve: (v: unknown) => void) => resolve(result),
  };
  q.select.mockReturnValue(q);
  q.eq.mockReturnValue(q);
  q.in.mockReturnValue(q);
  q.neq.mockReturnValue(q);
  q.lt.mockReturnValue(q);
  q.is.mockReturnValue(q);
  q.single.mockResolvedValue(result);
  q.maybeSingle.mockResolvedValue(result);
  return q;
}

const thrownRefundError = Object.assign(new Error('invalid request sent'), {
  statusCode: 400,
  code: 'BAD_REQUEST_ERROR',
  description: 'invalid request sent',
});

/** Provider snapshot matching the live test-mode payment on order d3bd8862. */
function cappedPayment(amountRefunded: number) {
  return { id: 'pay_cap', amount: 63500, fee: 1498, tax: 228, amount_refunded: amountRefunded };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.from.mockReset();
  db.rpc.mockReset();
  auth.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  auth.verifyCustomerSession.mockResolvedValue({
    success: true,
    session: { phone: '1234567890', orderIds: ['order-1'] },
  });
  process.env.RAZORPAY_KEY_SECRET = 'test_secret';
  refundMocks.loadRazorpayClient.mockReset();
  refundMocks.loadRazorpayClient.mockResolvedValue({
    payments: { fetch: razorpayPkg.fetch, refund: razorpayPkg.refund, fetchMultipleRefund: razorpayPkg.fetchMultipleRefund },
    orders: { create: vi.fn(), fetch: vi.fn() },
  });
});

describe('executeRefund — failed gross refunds stay retryable (BUG-10 corrected)', () => {
  function stubDb(orderRow: Record<string, unknown>, updates: Record<string, unknown>[]) {
    const orderQuery = qLink({ data: orderRow, error: null });
    db.from.mockImplementation((table: string) => {
      if (table === 'orders') {
        return {
          select: vi.fn().mockReturnValue(orderQuery),
          update: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
            updates.push({ ...payload });
            return qLink({ data: [{ ...orderRow, ...payload }], error: null, count: 1 });
          }),
        };
      }
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) }),
        }),
      };
    });
    return orderQuery;
  }

  const orderRow = {
    id: 'a1111111-1111-4111-8111-111111111111',
    payment_status: 'requires_refund',
    razorpay_payment_id: 'pay_cap',
    restaurant_id: null,
    cancellation_refund_amount: 635,
  };

  it('CASE A — gross refund rejected with nothing refunded: stays requires_refund, NO fee-cap close-out', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb(orderRow, updates);

    razorpayPkg.fetch
      .mockResolvedValueOnce(cappedPayment(0)) // initial fetch
      .mockResolvedValueOnce(cappedPayment(0)); // verify after throw
    razorpayPkg.refund.mockRejectedValue(thrownRefundError);

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111');

    // One gross attempt only — no automatic "top-up" at amount - fee - tax.
    expect(razorpayPkg.refund).toHaveBeenCalledTimes(1);
    expect(razorpayPkg.refund).toHaveBeenCalledWith('pay_cap', expect.objectContaining({ amount: 63500 }));

    // The row stays retryable so a later sweep can refund the full amount once
    // the merchant balance recovers.
    expect(result.success).toBe(false);
    expect(updates.find((u) => u.payment_status === 'requires_refund')).toBeDefined();
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
  });

  it('CASE B — provider refunded part of the payment meanwhile: stays requires_refund, no fee-cap close-out', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb(orderRow, updates);

    razorpayPkg.fetch
      .mockResolvedValueOnce(cappedPayment(0)) // initial fetch: nothing refunded yet
      .mockResolvedValueOnce(cappedPayment(61774)); // verify: a partial refund landed meanwhile
    razorpayPkg.refund.mockRejectedValue(thrownRefundError);

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111');

    // One gross attempt only. The partial is recorded as retryable; the next
    // sweep resolves the 1726p remainder from provider state.
    expect(razorpayPkg.refund).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/remaining amount will retry/i);
    expect(updates.find((u) => u.payment_status === 'requires_refund')).toBeDefined();
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
  });

  it('R-9 CASE B partial 61774p landed — orders update payload contains refunded_amount 617.74', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb(orderRow, updates);

    razorpayPkg.fetch
      .mockResolvedValueOnce(cappedPayment(0))
      .mockResolvedValueOnce(cappedPayment(61774));
    razorpayPkg.refund.mockRejectedValue(thrownRefundError);

    await executeRefund('a1111111-1111-4111-8111-111111111111');

    const partialUpdate = updates.find((u) => u.payment_status === 'requires_refund');
    expect(partialUpdate).toBeDefined();
    expect(partialUpdate).toHaveProperty('refunded_amount', 617.74);
  });

  it('BUG-A — pending receipt: order NOT marked refunded, stays refund_processing', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb(orderRow, updates);

    razorpayPkg.fetch.mockResolvedValueOnce(cappedPayment(0));
    // Razorpay normal-speed refunds are created 'pending' and can later fail.
    razorpayPkg.refund.mockResolvedValueOnce({ id: 'rfnd_pending', amount: 63500, status: 'pending' });

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111');

    expect(result.success).toBe(true);
    // The refund object is handed back; finalization is the webhook/sweep's job.
    expect((result.data as { id?: string }).id).toBe('rfnd_pending');
    // The atomic claim DID move the row to refund_processing…
    expect(updates.find((u) => u.payment_status === 'refund_processing')).toBeDefined();
    // …but nothing may close it without provider confirmation.
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
  });

  it('BUG-A — failed receipt: order NOT marked refunded, stays refund_processing', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb(orderRow, updates);

    razorpayPkg.fetch.mockResolvedValueOnce(cappedPayment(0));
    razorpayPkg.refund.mockResolvedValueOnce({ id: 'rfnd_failed', amount: 63500, status: 'failed' });

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111');

    expect(result.success).toBe(true);
    expect(updates.find((u) => u.payment_status === 'refund_processing')).toBeDefined();
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
  });

  it('BUG-A — processed receipt: order marked refunded immediately', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb(orderRow, updates);

    razorpayPkg.fetch.mockResolvedValueOnce(cappedPayment(0));
    razorpayPkg.refund.mockResolvedValueOnce({ id: 'rfnd_ok', amount: 63500, status: 'processed' });

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111');

    expect(result.success).toBe(true);
    const refunded = updates.find((u) => u.payment_status === 'refunded');
    expect(refunded).toBeDefined();
    expect(refunded).toHaveProperty('refunded_amount', 635);
  });

  it('R-9 recovered — verify shows full refund landed, update payload contains refunded_amount equal to provider lifetime amount', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb(orderRow, updates);

    // Initial fetch 0, refund throws, verify shows full 63500 refunded -> recovered path
    razorpayPkg.fetch
      .mockResolvedValueOnce(cappedPayment(0))
      .mockResolvedValueOnce(cappedPayment(63500));
    razorpayPkg.refund.mockRejectedValue(thrownRefundError);

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111');

    expect(result.success).toBe(true);
    const recoveredUpdate = updates.find((u) => u.payment_status === 'refunded');
    expect(recoveredUpdate).toBeDefined();
    expect(recoveredUpdate).toHaveProperty('refunded_amount', 635);
  });

  it('S1 review #1 — a lifetime entitlement plus a prior partial refund nets once, not twice', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb({ ...orderRow, total_amount: 1000, cancellation_refund_amount: 1000 }, updates);

    // Customer already received 400 of the 1000 entitlement elsewhere.
    razorpayPkg.fetch.mockResolvedValueOnce({ id: 'pay_cap', amount: 100000, amount_refunded: 40000 });
    razorpayPkg.refund.mockResolvedValueOnce({ id: 'rfnd_topup', status: 'processed' });

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111', 1000);

    // The caller passes the lifetime entitlement; the provider residual is
    // subtracted here exactly once.
    expect(razorpayPkg.refund).toHaveBeenCalledWith('pay_cap', expect.objectContaining({ amount: 60000 }));
    expect(result.success).toBe(true);
    const close = updates.find((u) => u.payment_status === 'refunded');
    expect(close).toHaveProperty('refunded_amount', 1000);
  });

  it('S1 review #5 — refuses an order outside the expected tenant without touching the provider', async () => {
    const updates: Record<string, unknown>[] = [];
    const query = stubDb({ ...orderRow, restaurant_id: 'tenant-a' }, updates);

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111', undefined, 'tenant-b');

    expect(result).toEqual({ success: false, error: 'Order not found' });
    expect(query.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-b');
    expect(razorpayPkg.fetch).not.toHaveBeenCalled();
    expect(razorpayPkg.refund).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it('stage-3 stored refund is paid in full — the gateway fee is never netted', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb({ ...orderRow, cancellation_stage: 3 }, updates);

    razorpayPkg.fetch.mockResolvedValue(cappedPayment(0));
    razorpayPkg.refund.mockResolvedValue({ id: 'rfnd_stage3', status: 'processed' });

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111');

    expect(result.success).toBe(true);
    expect(razorpayPkg.refund).toHaveBeenCalledWith('pay_cap', expect.objectContaining({ amount: 63500 }));
  });

  it('issue #41 — a pending provider refund blocks a second submission and the early close', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb(orderRow, updates);

    // amount_refunded is still 0, but the provider has a full refund in flight.
    razorpayPkg.fetch.mockResolvedValueOnce(cappedPayment(0));
    razorpayPkg.fetchMultipleRefund.mockResolvedValueOnce({
      items: [{ id: 'rfnd_in_flight', status: 'pending', amount: 63500 }],
    });

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111');

    expect(razorpayPkg.refund).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      success: true,
      data: { status: 'pending', amount_pending: 63500 },
    });
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
    expect(updates.find((u) => u.payment_status === 'refund_processing')).toBeUndefined();
  });

  it('issue #41 — a processed refund missing from amount_refunded reconciles without resubmitting', async () => {
    const updates: Record<string, unknown>[] = [];
    stubDb(orderRow, updates);

    razorpayPkg.fetch.mockResolvedValueOnce(cappedPayment(0));
    razorpayPkg.fetchMultipleRefund.mockResolvedValueOnce({
      items: [{ id: 'rfnd_done', status: 'processed', amount: 63500 }],
    });

    const result = await executeRefund('a1111111-1111-4111-8111-111111111111');

    expect(razorpayPkg.refund).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    const close = updates.find((u) => u.payment_status === 'refunded');
    expect(close).toBeDefined();
    expect(close).toHaveProperty('refunded_amount', 635);
  });
});

/** Fake cron DB: refund_processing sweep (stateful), stale requires_refund claim. */
function stubCronDb(updates: Record<string, unknown>[]) {
  let status = 'requires_refund';
  const staleOrder = () => ({
    id: 'order-cap-cron',
    razorpay_payment_id: 'pay_cap',
    total_amount: 635,
    order_status: 'cancelled',
    delivered_at: null,
    cancellation_refund_amount: 635,
    restaurant_id: null,
    updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  });

  db.from.mockImplementation(() => ({
    select: vi.fn().mockReturnValue({
      eq: vi.fn().mockImplementation((_col: string, val: string) => {
        if (val === 'refund_processing') return qLink({ data: [], error: null });
        if (status !== 'requires_refund')
          return { lt: vi.fn().mockReturnValue(qLink({ data: [], error: null })) };
        return { lt: vi.fn().mockReturnValue(qLink({ data: [staleOrder()], error: null })) };
      }),
    }),
    update: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
      updates.push({ ...payload });
      if (payload.payment_status === 'refund_processing') {
        if (status !== 'requires_refund') return qLink({ data: [], error: null });
        status = 'refund_processing';
        return qLink({ data: [staleOrder()], error: null });
      }
      if (typeof payload.payment_status === 'string') status = payload.payment_status;
      return qLink({ error: null, count: 1 });
    }),
  }));
  return () => status;
}

describe('recoverStuckRefunds — failed gross refunds stay retryable (BUG-10 corrected)', () => {
  it('CASE A — gross refund rejected, nothing refunded: no close-out, row returns to requires_refund', async () => {
    const updates: Record<string, unknown>[] = [];
    const getStatus = stubCronDb(updates);

    razorpayPkg.fetch
      .mockResolvedValueOnce(cappedPayment(0))
      .mockResolvedValueOnce(cappedPayment(0));
    razorpayPkg.refund.mockRejectedValue(thrownRefundError);

    const result = await recoverStuckRefunds();

    expect(razorpayPkg.refund).toHaveBeenCalledTimes(1);
    expect(razorpayPkg.refund).toHaveBeenCalledWith('pay_cap', expect.objectContaining({ amount: 63500 }));
    expect(result.success).toBe(true);
    expect(result.autoRefunded).toBe(0);
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
    expect(updates.find((u) => u.payment_status === 'requires_refund')).toBeDefined();
    expect(getStatus()).toBe('requires_refund');
  });

  it('CASE B — provider already refunded 61774 elsewhere: retries 1726 and closes refunded', async () => {
    const updates: Record<string, unknown>[] = [];
    const getStatus = stubCronDb(updates);

    razorpayPkg.fetch
      .mockResolvedValueOnce(cappedPayment(0))
      .mockResolvedValueOnce(cappedPayment(61774));
    razorpayPkg.refund
      .mockRejectedValueOnce(thrownRefundError)
      .mockResolvedValueOnce({ id: 'rfnd_topup', amount: 1726, status: 'processed' });

    const result = await recoverStuckRefunds();

    expect(razorpayPkg.refund.mock.calls.map(([, p]) => (p as { amount: number }).amount)).toEqual([63500, 1726]);
    expect(result.success).toBe(true);
    expect(result.autoRefunded).toBe(1);
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeDefined();
    expect(getStatus()).toBe('refunded');
  });
});

describe('recoverStuckRefunds closes only on provider confirmation (Bug A)', () => {
  it('BUG-A — pending auto-refund receipt: no close-out, refund_processing kept', async () => {
    const updates: Record<string, unknown>[] = [];
    const getStatus = stubCronDb(updates);

    razorpayPkg.fetch.mockResolvedValueOnce(cappedPayment(0)); // claim-time fetch
    razorpayPkg.refund.mockResolvedValueOnce({ id: 'rfnd_pending', amount: 63500, status: 'pending' });

    const result = await recoverStuckRefunds();

    expect(result.success).toBe(true);
    expect(result.autoRefunded).toBe(0);
    expect(razorpayPkg.refund).toHaveBeenCalledTimes(1);
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
    // No release either: the claim stands until the provider/webhook resolves it.
    expect(updates.find((u) => u.payment_status === 'requires_refund')).toBeUndefined();
    expect(getStatus()).toBe('refund_processing');
  });

  it('BUG-A — pending residual top-up: no close-out, no rollback, refund_processing kept', async () => {
    const updates: Record<string, unknown>[] = [];
    const getStatus = stubCronDb(updates);

    razorpayPkg.fetch
      .mockResolvedValueOnce(cappedPayment(0)) // claim-time fetch: nothing refunded yet
      .mockResolvedValueOnce(cappedPayment(61774)); // verify: 61774 landed meanwhile
    razorpayPkg.refund
      .mockRejectedValueOnce(thrownRefundError)
      .mockResolvedValueOnce({ id: 'rfnd_topup', amount: 1726, status: 'pending' });

    const result = await recoverStuckRefunds();

    expect(razorpayPkg.refund.mock.calls.map(([, p]) => (p as { amount: number }).amount)).toEqual([63500, 1726]);
    expect(result.success).toBe(true);
    expect(result.autoRefunded).toBe(0);
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
    expect(updates.find((u) => u.payment_status === 'requires_refund')).toBeUndefined();
    expect(getStatus()).toBe('refund_processing');
  });

  it('BUG-A — a refund_processing row left open by an earlier pending refund closes refunded once the provider confirms (next-sweep close-out pin)', async () => {
    const updates: Record<string, unknown>[] = [];
    let status = 'refund_processing';
    const stuckRow = () => ({
      id: 'order-cap-cron',
      razorpay_payment_id: 'pay_cap',
      total_amount: 635,
      order_status: 'cancelled',
      delivered_at: null,
      cancellation_refund_amount: 635,
      restaurant_id: null,
      updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });

    db.from.mockImplementation(() => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockImplementation((_col: string, val: string) => {
          if (val === 'refund_processing') {
            return qLink({ data: status === 'refund_processing' ? [stuckRow()] : [], error: null });
          }
          return { lt: vi.fn().mockReturnValue(qLink({ data: [], error: null })) };
        }),
      }),
      update: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
        updates.push({ ...payload });
        if (typeof payload.payment_status === 'string') status = payload.payment_status;
        return qLink({ error: null, count: 1 });
      }),
    }));

    // Provider re-read: the refund submitted last sweep has fully landed.
    razorpayPkg.fetch.mockResolvedValueOnce(cappedPayment(63500));

    const result = await recoverStuckRefunds();

    expect(result.success).toBe(true);
    expect(result.recovered).toBe(1);
    const close = updates.find((u) => u.payment_status === 'refunded');
    expect(close).toBeDefined();
    expect(close).toHaveProperty('refunded_amount', 635);
    expect(status).toBe('refunded');
  });
});
