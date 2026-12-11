import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Cross-check repros for claims made against the refund-core-fixes worktree.
 * Each test encodes the OBSERVED BUGGY behavior (current code) so that a
 * failing test = the bug is live, and a passing test after a fix = the bug
 * is resolved. Run with: npx vitest run src/tests/unit/actions/refund-issue-crosscheck.test.ts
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

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), unstable_cache: (fn: unknown) => fn }));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ set: vi.fn(), get: vi.fn(), delete: vi.fn() }),
  headers: vi.fn().mockResolvedValue({ get: vi.fn() }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/lib/distanceRoutes', () => ({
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

const refundMocks = vi.hoisted(() => ({
  executeRefund: vi.fn(),
  loadRazorpayClient: vi.fn(),
}));

vi.mock('@/lib/refundExecution', () => ({
  executeRefund: refundMocks.executeRefund,
  loadRazorpayClient: refundMocks.loadRazorpayClient,
}));

vi.mock('@/lib/license', () => ({
  getLicenseState: vi.fn().mockResolvedValue('active'),
}));

import { recoverStuckRefunds } from '@/app/actions/ownerActions';
import { cancelOrder } from '@/app/actions/orderActions';

type QueryResult = { data?: unknown; error?: { message: string; code?: string } | null; count?: number };

function queryLink(result: QueryResult) {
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

function updateCapturing(captured: Record<string, unknown>[], result: QueryResult = { error: null, count: 1 }) {
  const link = queryLink(result);
  const update = vi.fn().mockImplementation((payload: Record<string, unknown>) => {
    captured.push(payload);
    return link;
  });
  return { update, link };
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
  process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test';
  credMocks.getDeploymentTenantId.mockResolvedValue(null);
  refundMocks.loadRazorpayClient.mockReset();
  refundMocks.loadRazorpayClient.mockResolvedValue({
    payments: { fetch: razorpayPkg.fetch, refund: razorpayPkg.refund, fetchMultipleRefund: razorpayPkg.fetchMultipleRefund },
    orders: { create: vi.fn(), fetch: vi.fn() },
  });
});

describe('Issue 2 — cron refund throws and verify fetch also throws', () => {
  it('keeps refund_processing when the verify fetch itself fails (FIXED — no rollback on unknown state)', async () => {
    let status = 'requires_refund';
    const staleOrder = () => ({
      id: 'order-stale-1',
      razorpay_payment_id: 'pay_stale_1',
      total_amount: 500,
      order_status: 'cancelled',
      delivered_at: null,
      cancellation_refund_amount: 500,
      restaurant_id: null,
      updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });

    // First fetch inside try: succeeds, resolves the entitlement, nothing refunded
    let fetchCall = 0;
    razorpayPkg.fetch.mockImplementation(() => {
      fetchCall++;
      // 1st call (inside try, before refund): succeed
      // 2nd call (inside catch, verify): FAIL — simulates network timeout
      if (fetchCall === 1) {
        return Promise.resolve({ id: 'pay_stale_1', amount: 10000, amount_refunded: 0 });
      }
      return Promise.reject(new Error('ETIMEDOUT — Razorpay unreachable'));
    });
    // refund() throws — simulates timeout where money MAY have moved
    razorpayPkg.refund.mockRejectedValue(new Error('ETIMEDOUT during refund'));

    const updates: Record<string, unknown>[] = [];
    db.from.mockImplementation(() => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockImplementation((_col: string, val: string) => {
          if (val === 'refund_processing') return queryLink({ data: [], error: null });
          if (status !== 'requires_refund')
            return { lt: vi.fn().mockReturnValue(queryLink({ data: [], error: null })) };
          return { lt: vi.fn().mockReturnValue(queryLink({ data: [staleOrder()], error: null })) };
        }),
      }),
      update: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
        updates.push({ ...payload });
        if (payload.payment_status === 'refund_processing') {
          if (status !== 'requires_refund') return queryLink({ data: [], error: null });
          status = 'refund_processing';
          return queryLink({ data: [staleOrder()], error: null });
        }
        if (typeof payload.payment_status === 'string') status = payload.payment_status;
        return queryLink({ error: null, count: 1 });
      }),
    }));

    const result = await recoverStuckRefunds();
    expect(result.success).toBe(true);

    // FIXED CONTRACT: provider state is UNKNOWN (verify fetch failed) —
    // keep refund_processing so the next sweep re-fetches and reconciles.
    // Never roll back to requires_refund on unknown state (HUNT-014).
    expect(updates.find((u) => u.payment_status === 'requires_refund')).toBeUndefined();
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
    expect(status).toBe('refund_processing');
  });

  it('rolls back to requires_refund ONLY when verify succeeds and confirms nothing moved', async () => {
    let status = 'requires_refund';
    const staleOrder = () => ({
      id: 'order-stale-1b',
      razorpay_payment_id: 'pay_stale_1b',
      total_amount: 100,
      order_status: 'cancelled',
      delivered_at: null,
      cancellation_refund_amount: 100,
      restaurant_id: null,
      updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });

    let fetchCall = 0;
    razorpayPkg.fetch.mockImplementation(() => {
      fetchCall++;
      if (fetchCall === 1) {
        return Promise.resolve({ id: 'pay_stale_1b', amount: 10000, amount_refunded: 0 });
      }
      // Verify fetch SUCCEEDS: provider confirms nothing was refunded.
      return Promise.resolve({ id: 'pay_stale_1b', amount: 10000, amount_refunded: 0 });
    });
    razorpayPkg.refund.mockRejectedValue(new Error('ETIMEDOUT during refund'));

    const updates: Record<string, unknown>[] = [];
    db.from.mockImplementation(() => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockImplementation((_col: string, val: string) => {
          if (val === 'refund_processing') return queryLink({ data: [], error: null });
          if (status !== 'requires_refund')
            return { lt: vi.fn().mockReturnValue(queryLink({ data: [], error: null })) };
          return { lt: vi.fn().mockReturnValue(queryLink({ data: [staleOrder()], error: null })) };
        }),
      }),
      update: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
        updates.push({ ...payload });
        if (payload.payment_status === 'refund_processing') {
          if (status !== 'requires_refund') return queryLink({ data: [], error: null });
          status = 'refund_processing';
          return queryLink({ data: [staleOrder()], error: null });
        }
        if (typeof payload.payment_status === 'string') status = payload.payment_status;
        return queryLink({ error: null, count: 1 });
      }),
    }));

    const result = await recoverStuckRefunds();
    expect(result.success).toBe(true);

    // FIXED CONTRACT: verify SUCCEEDED and confirmed no money moved — the
    // claim is released back to requires_refund so the next sweep retries.
    expect(status).toBe('requires_refund');
    expect(updates.find((u) => u.payment_status === 'requires_refund')).toBeDefined();
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
  });
});

describe('Issue 3 — zero-refund paid order must not be flagged requires_refund', () => {
  it('zero entitlement → primary payload keeps payment_status, executeRefund never called (FIXED)', async () => {
    // Stage 2 (rider assigned, outside free window), cancellation fee >= totalAmount
    // => computeOrderCancellation returns refundAmount = 0
    const now = new Date();
    const tenMinAgo = new Date(now.getTime() - 10 * 60_000).toISOString();
    const orderRow = {
      id: 'order-1',
      order_status: 'confirmed',
      customer_phone: '1234567890',
      payment_status: 'paid',
      payment_method: 'online',
      created_at: tenMinAgo,
      rider_id: 'rider-abc',
      total_amount: 240,
      items: [{ price: 200, quantity: 1 }],
      delivery_fee: 40,
      discount_amount: 200, // discount eats the whole 200 food cost
      restaurant_id: 'tenant-1',
      distance_km: 3,
      batch_id: null,
      razorpay_payment_id: 'pay_abc',
      delivered_at: null,
    };

    const updates: Record<string, unknown>[] = [];
    const lookupSingle = vi.fn().mockResolvedValue({ data: orderRow, error: null });
    const profileMaybe = vi.fn().mockResolvedValue({ data: { tax_enabled: false, gst_rate: 0 }, error: null });
    const settingsMaybe = vi.fn().mockResolvedValue({ data: { cancellation_fee_type: 'flat', cancellation_fee: 240 }, error: null });
    const upd = updateCapturing(updates, { data: { ...orderRow, order_status: 'cancelled' }, error: null });

    db.from.mockImplementation((table: string) => {
      if (table === 'orders') {
        return {
          select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: lookupSingle }) }),
          update: upd.update,
        };
      }
      if (table === 'restaurant_settings_v2') {
        return {
          select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ maybeSingle: settingsMaybe }) }),
        };
      }
      if (table === 'restaurant_profile') {
        return {
          select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ maybeSingle: profileMaybe }) }),
        };
      }
      return { insert: vi.fn().mockReturnValue(queryLink({ error: null })) };
    });

    refundMocks.executeRefund.mockResolvedValue({ success: true, data: { status: 'refunded' } });

    const result = await cancelOrder('order-1', 'changed mind');

    expect(result.success).toBe(true);

    // FIXED CONTRACT: with a ₹0 entitlement nothing is owed — the paid order
    // must NOT be flagged requires_refund (no 30-40 min phantom state).
    const primary = updates.find((u) => u.order_status === 'cancelled');
    expect(primary).toBeDefined();
    expect(primary!.payment_status).toBeUndefined();

    // executeRefund is NEVER called (refundAmount = 0 fails the > 0 gate)
    expect(refundMocks.executeRefund).not.toHaveBeenCalled();

    expect(result.data?.cancellation_refund_amount).toBe(0);
  });
});

describe('Issue 4 — pending-captured payment must be flagged in the primary atomic write', () => {
  it('single orders update carries cancelled + requires_refund; executeRefund proceeds (FIXED)', async () => {
    const now = new Date();
    const orderRow = {
      id: 'order-1',
      order_status: 'confirmed',
      customer_phone: '1234567890',
      payment_status: 'pending', // captured but webhook hasn't landed
      payment_method: 'online',
      created_at: new Date(now.getTime() - 10 * 60_000).toISOString(),
      rider_id: null,
      total_amount: 240,
      items: [{ price: 200, quantity: 1 }],
      delivery_fee: 40,
      discount_amount: 0,
      restaurant_id: null,
      distance_km: 3,
      batch_id: null,
      razorpay_payment_id: 'pay_xyz', // payment id known
      delivered_at: null,
    };

    const updates: Record<string, unknown>[] = [];
    const lookupSingle = vi.fn().mockResolvedValue({ data: orderRow, error: null });
    const upd = updateCapturing(updates, {
      data: { ...orderRow, order_status: 'cancelled', payment_status: 'requires_refund' },
      error: null,
    });

    db.from.mockImplementation((table: string) => {
      if (table === 'orders') {
        return {
          select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: lookupSingle }) }),
          update: upd.update,
        };
      }
      if (table === 'restaurant_profile') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) }),
          }),
        };
      }
      return { insert: vi.fn().mockReturnValue(queryLink({ error: null })) };
    });

    refundMocks.executeRefund.mockResolvedValue({ success: true, data: { status: 'refunded' } });

    const result = await cancelOrder('order-1', 'changed mind');
    expect(result.success).toBe(true);

    // FIXED CONTRACT: the pending→requires_refund decision is folded into the
    // primary write (one atomic update; no second flip to fail and strand money).
    const orderUpdates = updates.filter((u) => u.order_status === 'cancelled' || u.payment_status === 'requires_refund');
    expect(orderUpdates.length).toBe(1);
    expect(orderUpdates[0].payment_status).toBe('requires_refund');

    // moneyCaptured is DB-confirmed (returned row says requires_refund) → the
    // immediate refund executes.
    expect(refundMocks.executeRefund).toHaveBeenCalled();
  });
});

describe('Issue 5 — return-leg failure warning must survive alongside refund warning', () => {
  it('when both return leg fails AND executeRefund throws, BOTH messages reach the caller (FIXED)', async () => {
    const now = new Date();
    // Stage 3: out_for_delivery + rider assigned
    const orderRow = {
      id: 'order-1',
      order_status: 'out_for_delivery',
      customer_phone: '1234567890',
      payment_status: 'paid',
      payment_method: 'online',
      created_at: new Date(now.getTime() - 20 * 60_000).toISOString(),
      rider_id: 'rider-abc',
      total_amount: 240,
      items: [{ price: 200, quantity: 1 }],
      delivery_fee: 40,
      discount_amount: 0,
      restaurant_id: null,
      distance_km: 3,
      batch_id: 'batch-1',
      razorpay_payment_id: 'pay_abc',
      delivered_at: null,
    };

    const updates: Record<string, unknown>[] = [];
    const lookupSingle = vi.fn().mockResolvedValue({ data: orderRow, error: null });
    const upd = updateCapturing(updates, {
      data: { ...orderRow, order_status: 'cancelled', payment_status: 'requires_refund' },
      error: null,
    });
    // order_returns insert FAILS
    const returnInsert = vi.fn().mockReturnValue(
      queryLink({ error: { message: 'return leg DB error', code: 'XX000' } }),
    );

    db.from.mockImplementation((table: string) => {
      if (table === 'orders') {
        return {
          select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: lookupSingle }) }),
          update: upd.update,
        };
      }
      if (table === 'restaurant_profile') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) }),
          }),
        };
      }
      if (table === 'order_returns') {
        return { insert: returnInsert };
      }
      return { insert: vi.fn().mockReturnValue(queryLink({ error: null })) };
    });

    // executeRefund THROWS
    refundMocks.executeRefund.mockRejectedValue(new Error('Razorpay timeout'));

    const result = await cancelOrder('order-1', 'changed mind');
    expect(result.success).toBe(true);

    // FIXED CONTRACT: warnings accumulate — the customer/support see both the
    // missing rider return leg AND the refund-retry notice.
    expect(result.warning).toBeDefined();
    expect(result.warning).toContain('refund');
    expect(result.warning).toMatch(/return leg|Rider return/i);
  });
});

describe('Issue 6 — refund notice must survive a page reload', () => {
  it('OrderTracker derives a persistent notice from payment_status; track page passes it (FIXED)', async () => {
    const fs = await import('node:fs');
    const path = await import('path');
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../../components/OrderTracker.tsx'),
      'utf-8',
    );

    // FIXED CONTRACT: a server-fed prop drives a persistent amber notice —
    // requires_refund / refund_processing render the refund notice on mount/poll.
    expect(src).toMatch(/initialPaymentStatus/);
    expect(src).toMatch(/requires_refund/);
    expect(src).toMatch(/refund_processing/);

    // Track page passes the server-owned payment state down
    const pageSrc = fs.readFileSync(
      path.resolve(__dirname, '../../../app/track/order/[id]/page.tsx'),
      'utf-8',
    );
    expect(pageSrc).toMatch(/initialPaymentStatus=\{order\.payment_status\}/);
  });
});
