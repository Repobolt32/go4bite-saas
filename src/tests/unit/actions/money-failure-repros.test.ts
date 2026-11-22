import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Phase 1 money-path repros (OpenBug.md MONEY section).
 *
 * Each test encodes the FIXED contract and MUST FAIL pre-fix.
 * Failing = bug CONFIRMED by execution (not just code inspection).
 *
 * - 3.5 refund-flag must persist razorpay_payment_id (else unrefundable)
 * - 5.2a verify-vs-autocancel race must not silently return 'Already processed'
 * - 5.2b revive must clear cancelled_by (else cancel ping-pong)
 * - 4.2a admin cancel must preserve the caller-supplied reason
 * - 5.4 concurrent recoverStuckRefunds must trigger exactly one refund
 *
 * (4.2b lives in money-failure-repro-42b.test.ts: it needs the payment
 * module genuinely unconfigured, which requires its own module registry.)
 */

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const auth = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
}));
const sigVerify = vi.hoisted(() => ({ validate: vi.fn(() => true) }));
const razorpayPkg = vi.hoisted(() => ({
  validateWebhookSignature: vi.fn(() => true),
  fetch: vi.fn(),
  refund: vi.fn(),
}));

const tenantMocks = vi.hoisted(() => ({
  mockRequireTenantId: vi.fn(),
  mockTenantDb: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from, rpc: db.rpc },
}));

// Real tenantDb just delegates to supabaseAdmin with an extra restaurant_id
// filter; the pass-through keeps the per-table chains and proves the call site
// passes the request tenant.
vi.mock('@/lib/tenant', () => ({
  requireTenantId: tenantMocks.mockRequireTenantId,
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: tenantMocks.mockTenantDb,
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: auth.verifyAdminSession,
  verifyCustomerSession: auth.verifyCustomerSession,
  signCustomerSession: auth.signCustomerSession,
}));

vi.mock('razorpay/dist/utils/razorpay-utils', () => ({
  validatePaymentVerification: sigVerify.validate,
}));

// Real @/lib/razorpay module loads against this constructor mock, so the
// dynamic import inside loadRazorpay is deterministic under concurrency.
vi.mock('razorpay', () => {
  class MockRazorpay {
    static validateWebhookSignature = razorpayPkg.validateWebhookSignature;
    payments = { fetch: razorpayPkg.fetch, refund: razorpayPkg.refund };
    orders = { create: vi.fn(), fetch: vi.fn() };
  }
  return { default: MockRazorpay };
});

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ set: vi.fn(), get: vi.fn(), delete: vi.fn() }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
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

import { verifyPaymentSignature } from '@/app/actions/orderActions';
import { updateOrderStatus } from '@/app/actions/adminActions';
import { recoverStuckRefunds } from '@/app/actions/ownerActions';
import { POST } from '@/app/api/webhook/razorpay/route';
import { NextRequest } from 'next/server';

type QueryResult = { data?: unknown; error?: { message: string } | null; count?: number };

/** Chainable + awaitable fake query: tolerates any .eq/.in/.neq/.lt/.select/.single shape. */
function queryLink(result: QueryResult) {
  const q = {
    select: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    neq: vi.fn(),
    lt: vi.fn(),
    is: vi.fn(),
    single: vi.fn(),
    then: (resolve: (v: unknown) => void) => resolve(result),
  };
  q.select.mockReturnValue(q);
  q.eq.mockReturnValue(q);
  q.in.mockReturnValue(q);
  q.neq.mockReturnValue(q);
  q.lt.mockReturnValue(q);
  q.is.mockReturnValue(q);
  q.single.mockResolvedValue(result);
  return q;
}

function selectOnce(row: unknown) {
  const single = vi.fn().mockResolvedValue({ data: row, error: row ? null : { message: 'Not found' } });
  const eq = vi.fn().mockReturnValue({ single });
  const select = vi.fn().mockReturnValue({ eq });
  return { select, eq, single };
}

/** The stage-aware cancel path reads restaurant_profile GST settings. */
function profileStub() {
  return {
    select: vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      }),
    }),
  };
}

function updateCapturing(captured: Record<string, unknown>[], result: QueryResult = { error: null }) {
  const link = queryLink(result);
  const update = vi
    .fn()
    .mockImplementation((payload: Record<string, unknown>) => {
      captured.push(payload);
      return link;
    });
  return { update, link };
}

function webhookRequest(body: object) {
  const headers = new Map<string, string>([
    ['x-razorpay-signature', 'valid-sig'],
    ['x-razorpay-event-id', `evt-${Math.random().toString(36).slice(2)}`],
  ]);
  return {
    text: () => Promise.resolve(JSON.stringify(body)),
    headers,
  } as unknown as NextRequest;
}

function capturedEvent(paymentId: string, orderId: string) {
  return {
    event: 'payment.captured',
    payload: { payment: { entity: { id: paymentId, order_id: orderId } } },
  };
}

const VALID_UUID = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  vi.clearAllMocks();
  db.from.mockReset();
  db.rpc.mockReset();
  db.rpc.mockResolvedValue({ data: true, error: null });
  auth.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  auth.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '1234567890', orderIds: ['order-1'] } });
  sigVerify.validate.mockReturnValue(true);
  razorpayPkg.validateWebhookSignature.mockReturnValue(true);
  razorpayPkg.fetch.mockReset();
  razorpayPkg.fetch.mockResolvedValue({ id: 'pay_mock', status: 'captured', amount: 45000, amount_refunded: 0 });
  razorpayPkg.refund.mockReset();
  process.env.RAZORPAY_KEY_SECRET = 'test_secret';
  process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test';
  tenantMocks.mockRequireTenantId.mockResolvedValue('tenant-a');
  tenantMocks.mockTenantDb.mockImplementation((_tenantId: string) => ({
    select: (table: string, columns = '*') => db.from(table).select(columns),
    insert: (table: string, rows: unknown) => db.from(table).insert(rows),
    update: (table: string, patch: unknown) => db.from(table).update(patch),
    upsert: (table: string, rows: unknown, onConflict: string) =>
      db.from(table).upsert(rows, { onConflict }),
    delete: (table: string) => db.from(table).delete(),
  }));
});

describe('3.5 refund flag must persist razorpay_payment_id', () => {
  it('webhook late-capture on cancelled order stores the payment id with the flag', async () => {
    const lookup = selectOnce({
      id: 'order-1',
      payment_status: 'failed',
      order_status: 'cancelled',
      cancelled_by: 'auto',
      total_amount: 450,
      customer_phone: '1234567890',
    });
    const reviveCaptured: Record<string, unknown>[] = [];
    const revive = updateCapturing(reviveCaptured, { data: null, error: null });
    const flagCaptured: Record<string, unknown>[] = [];
    const flag = updateCapturing(flagCaptured, { error: null, count: 1 });

    db.from
      .mockReturnValueOnce({ select: lookup.select })
      .mockReturnValueOnce({ update: revive.update })
      .mockReturnValueOnce({ update: flag.update });

    const res = await POST(webhookRequest(capturedEvent('pay_late_35', 'rzp_late_35')));

    expect(res.status).toBe(200);
    expect(flagCaptured).toHaveLength(1);
    expect(flagCaptured[0]).toMatchObject({
      payment_status: 'requires_refund',
      razorpay_payment_id: 'pay_late_35',
    });
  });

  it('verifyPaymentSignature fallback flag stores the payment id', async () => {
    const lookup = selectOnce({
      id: 'order-1',
      payment_status: 'failed',
      order_status: 'cancelled',
      cancelled_by: 'auto',
      total_amount: 450,
      customer_phone: '1234567890',
    });
    const reviveCaptured: Record<string, unknown>[] = [];
    const revive = updateCapturing(reviveCaptured, { data: null, error: null });
    const flagCaptured: Record<string, unknown>[] = [];
    const flag = updateCapturing(flagCaptured, { error: null });

    db.from
      .mockReturnValueOnce({ select: lookup.select })
      .mockReturnValueOnce({ update: revive.update })
      .mockReturnValueOnce({ update: flag.update });

    await verifyPaymentSignature({
      razorpay_order_id: 'rzp_35',
      razorpay_payment_id: 'pay_35',
      razorpay_signature: 'sig',
    });

    expect(flagCaptured).toHaveLength(1);
    expect(flagCaptured[0]).toMatchObject({
      payment_status: 'requires_refund',
      razorpay_payment_id: 'pay_35',
    });
  });


  it('verifyPaymentSignature persists the payment id for an already-flagged cancelled order', async () => {
    const lookup = selectOnce({
      id: 'order-1',
      payment_status: 'requires_refund',
      order_status: 'cancelled',
      total_amount: 450,
      customer_phone: '1234567890',
      razorpay_payment_id: null,
    });
    const updateCaptured: Record<string, unknown>[] = [];
    const upd = updateCapturing(updateCaptured, { error: null, count: 1 });

    db.from
      .mockReturnValueOnce({ select: lookup.select })
      .mockReturnValueOnce({ update: upd.update });

    const result = await verifyPaymentSignature({
      razorpay_order_id: 'rzp_35',
      razorpay_payment_id: 'pay_35',
      razorpay_signature: 'sig',
    });

    expect(result.success).toBe(true);
    expect(updateCaptured[0]).toMatchObject({ razorpay_payment_id: 'pay_35' });
  });
});

describe('5.2 auto-cancel racing payment completion', () => {
  it('does not silently return Already processed when the cron wins the race', async () => {
    // SELECT snapshot: still live. UPDATE matches 0 rows: cron cancelled in between.
    const lookup = selectOnce({
      id: 'order-1',
      payment_status: 'pending',
      order_status: 'created',
      cancelled_by: null,
      total_amount: 450,
      customer_phone: '1234567890',
    });
    const paidCaptured: Record<string, unknown>[] = [];
    const paid = updateCapturing(paidCaptured, { data: null, error: null });
    // Post-fix re-read sees the cron-cancelled row...
    const reread = selectOnce({
      id: 'order-1',
      payment_status: 'pending',
      order_status: 'cancelled',
      cancelled_by: 'auto',
      total_amount: 450,
    });
    const flagCaptured: Record<string, unknown>[] = [];
    const flag = updateCapturing(flagCaptured, { error: null });

    db.from
      .mockReturnValueOnce({ select: lookup.select })
      .mockReturnValueOnce({ update: paid.update })
      .mockReturnValueOnce({ select: reread.select })
      .mockReturnValueOnce({ update: flag.update });

    const result = await verifyPaymentSignature({
      razorpay_order_id: 'rzp_race',
      razorpay_payment_id: 'pay_race',
      razorpay_signature: 'sig',
    });

    // Money was captured: silently dropping it as "Already processed" loses money.
    expect(result.message).not.toBe('Already processed');
    expect(flagCaptured).toHaveLength(1);
    expect(flagCaptured[0]).toMatchObject({ payment_status: 'requires_refund' });
  });

  it('revive clears cancelled_by so the cron does not re-cancel', async () => {
    const lookup = selectOnce({
      id: 'order-1',
      payment_status: 'failed',
      order_status: 'cancelled',
      cancelled_by: 'auto',
      total_amount: 450,
      customer_phone: '1234567890',
    });
    const reviveCaptured: Record<string, unknown>[] = [];
    const revive = updateCapturing(reviveCaptured, { data: { id: 'order-1' }, error: null });

    db.from
      .mockReturnValueOnce({ select: lookup.select })
      .mockReturnValueOnce({ update: revive.update });

    const result = await verifyPaymentSignature({
      razorpay_order_id: 'rzp_revive',
      razorpay_payment_id: 'pay_revive',
      razorpay_signature: 'sig',
    });

    expect(result.success).toBe(true);
    expect(reviveCaptured).toHaveLength(1);
    expect(reviveCaptured[0]).toMatchObject({
      payment_status: 'paid',
      order_status: 'confirmed',
      cancelled_by: null,
    });
  });


  it('fails verification when the cancelled-order refund flag cannot be written', async () => {
    const lookup = selectOnce({
      id: 'order-1',
      payment_status: 'pending',
      order_status: 'created',
      cancelled_by: null,
      total_amount: 450,
      customer_phone: '1234567890',
      razorpay_payment_id: null,
    });
    const paid = updateCapturing([], { data: null, error: null });
    const reread = selectOnce({
      id: 'order-1',
      payment_status: 'pending',
      order_status: 'cancelled',
      cancelled_by: 'cron',
      razorpay_payment_id: null,
    });
    const flagCaptured: Record<string, unknown>[] = [];
    const flag = updateCapturing(flagCaptured, { error: { message: 'DB down' } });

    db.from
      .mockReturnValueOnce({ select: lookup.select })
      .mockReturnValueOnce({ update: paid.update })
      .mockReturnValueOnce({ select: reread.select })
      .mockReturnValueOnce({ update: flag.update });

    const result = await verifyPaymentSignature({
      razorpay_order_id: 'rzp_flag_fail',
      razorpay_payment_id: 'pay_flag_fail',
      razorpay_signature: 'sig',
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/refund flag/i);
    expect(flagCaptured).toHaveLength(1);
  });

  it('persists the payment id when cancellation flags the row after the paid-update race', async () => {
    // SELECT snapshot: still live and unpaid. The guarded paid UPDATE then
    // matches 0 rows because cancelOrder flagged the row in between.
    const lookup = selectOnce({
      id: 'order-1',
      payment_status: 'pending',
      order_status: 'created',
      cancelled_by: null,
      total_amount: 450,
      customer_phone: '1234567890',
      razorpay_payment_id: null,
    });
    const paidCaptured: Record<string, unknown>[] = [];
    const paid = updateCapturing(paidCaptured, { data: null, error: null });
    const reread = selectOnce({
      id: 'order-1',
      payment_status: 'requires_refund',
      order_status: 'cancelled',
      cancelled_by: 'customer',
      total_amount: 450,
      razorpay_payment_id: null,
    });
    const idCaptured: Record<string, unknown>[] = [];
    const persist = updateCapturing(idCaptured, { error: null });

    db.from
      .mockReturnValueOnce({ select: lookup.select })
      .mockReturnValueOnce({ update: paid.update })
      .mockReturnValueOnce({ select: reread.select })
      .mockReturnValueOnce({ update: persist.update });

    const result = await verifyPaymentSignature({
      razorpay_order_id: 'rzp_race_id',
      razorpay_payment_id: 'pay_race_id',
      razorpay_signature: 'sig',
    });

    expect(result.success).toBe(true);
    expect(result.message).toMatch(/payment reference stored/i);
    expect(idCaptured[0]).toMatchObject({ razorpay_payment_id: 'pay_race_id' });
  });
});

describe('4.2 owner cancels a paid order', () => {
  it('preserves the caller-supplied cancel reason instead of hardcoding', async () => {
    const lookup = selectOnce({
      order_status: 'confirmed',
      payment_status: 'pending',
      batch_id: null,
    });
    const updateCaptured: Record<string, unknown>[] = [];
    const upd = updateCapturing(updateCaptured, { data: { id: VALID_UUID, payment_status: 'pending' }, error: null });
    db.from
      .mockReturnValueOnce({ select: lookup.select })
      .mockReturnValueOnce(profileStub())
      .mockReturnValueOnce({ update: upd.update });

    const updateWithReason = updateOrderStatus as unknown as (
      id: string,
      status: string,
      reason?: string,
    ) => Promise<{ success: boolean; error?: string }>;
    const result = await updateWithReason(VALID_UUID, 'cancelled', 'Customer changed mind');

    expect(result.success).toBe(true);
    expect(updateCaptured).toHaveLength(1);
    expect(updateCaptured[0]).toMatchObject({ cancel_reason: 'Customer changed mind' });
  });
});

describe('5.4 concurrent recoverStuckRefunds triggers exactly one refund', () => {
  it('two overlapping sweeps do not double-refund the same order', async () => {
    // Stateful fake DB with real-DB semantics: SELECTs filter on current
    // payment_status, UPDATEs mutate it, and the post-fix atomic claim
    // (update -> refund_processing) is first-writer-wins.
    let status = 'requires_refund';
    const staleOrder = () => ({
      id: 'order-stale-1',
      razorpay_payment_id: 'pay_stale_1',
      total_amount: 500,
      order_status: 'cancelled',
      delivered_at: null,
      updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });
    razorpayPkg.fetch.mockResolvedValue({ amount: 10000, amount_refunded: 0 });
    razorpayPkg.refund.mockResolvedValue({ id: 'rfnd_1' });

    db.from.mockImplementation(() => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockImplementation((_col: string, val: string) => {
          if (val === 'refund_processing') return queryLink({ data: [], error: null });
          if (status !== 'requires_refund') return { lt: vi.fn().mockReturnValue(queryLink({ data: [], error: null })) };
          return { lt: vi.fn().mockReturnValue(queryLink({ data: [staleOrder()], error: null })) };
        }),
      }),
      update: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
        if (payload.payment_status === 'refund_processing') {
          if (status !== 'requires_refund') return queryLink({ data: [], error: null });
          status = 'refund_processing';
          return queryLink({ data: [staleOrder()], error: null });
        }
        if (typeof payload.payment_status === 'string') status = payload.payment_status;
        return queryLink({ error: null });
      }),
    }));

    const [first, second] = await Promise.all([recoverStuckRefunds(), recoverStuckRefunds()]);

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(razorpayPkg.refund).toHaveBeenCalledTimes(1);
  });
});
