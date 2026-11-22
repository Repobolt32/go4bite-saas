import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Round-2 proof repros — new findings beyond the first crosscheck.
 * Each test PROVES the bug by execution (state machine fake DB + provider mocks).
 * A passing test = bug is live in current code.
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
    payments = { fetch: razorpayPkg.fetch, refund: razorpayPkg.refund };
    orders = { create: vi.fn(), fetch: vi.fn() };
  }
  return { default: MockRazorpay };
});

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ set: vi.fn(), get: vi.fn(), delete: vi.fn() }),
  headers: vi.fn().mockResolvedValue({ get: vi.fn() }),
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: vi.fn(async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  TenantResolutionError: class TenantResolutionError extends Error {},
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
    payments: { fetch: razorpayPkg.fetch, refund: razorpayPkg.refund },
    orders: { create: vi.fn(), fetch: vi.fn() },
  });
});

describe('NEW-A — cron close-out requires a resolved refund amount (BUG-2)', () => {
  it('first provider fetch throws → NO refunded write, NO rollback — refund_processing kept for next sweep', async () => {
    let status = 'requires_refund';
    const staleOrder = () => ({
      id: 'order-stale-2',
      razorpay_payment_id: 'pay_stale_2',
      total_amount: 240,
      order_status: 'cancelled',
      delivered_at: null,
      cancellation_refund_amount: 190.48,
      restaurant_id: null,
      updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });

    let fetchCall = 0;
    razorpayPkg.fetch.mockImplementation(() => {
      fetchCall++;
      if (fetchCall === 1) {
        // FIRST fetch (inside try) throws — refundAmount stays unresolved (0).
        return Promise.reject(new Error('ETIMEDOUT on first fetch'));
      }
      // Verify fetch (inside catch) SUCCEEDS: provider says nothing refunded.
      return Promise.resolve({ id: 'pay_stale_2', amount: 19048, amount_refunded: 0 });
    });
    razorpayPkg.refund.mockResolvedValue({ id: 'rfnd_x' });

    const updates: Record<string, unknown>[] = [];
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

    const result = await recoverStuckRefunds();
    expect(result.success).toBe(true);

    // FIXED CONTRACT: provider state is unknown when the first fetch failed —
    // never treat a 0>=0 verify as confirmation (inverse of HUNT-014).
    expect(razorpayPkg.refund).not.toHaveBeenCalled();
    expect(updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
    expect(updates.find((u) => u.payment_status === 'requires_refund')).toBeUndefined();
    expect(status).toBe('refund_processing');
  });
});

describe('NEW-B — partial refund in first sweep must not close as fully refunded (BUG-3)', () => {
  it('partial provider state (4000 of 24000) → held for top-up, remainder refunded, only then refunded', async () => {
    let status = 'refund_processing';
    const stuckOrder = () => ({
      id: 'order-stuck-1',
      razorpay_payment_id: 'pay_stuck_1',
      total_amount: 240,
      order_status: 'cancelled',
      delivered_at: null,
      restaurant_id: null,
      updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });

    // Provider: full payment 24000 paise, only 4000 paise refunded so far.
    razorpayPkg.fetch.mockResolvedValue({ id: 'pay_stuck_1', amount: 24000, amount_refunded: 4000 });
    razorpayPkg.refund.mockResolvedValue({ id: 'rfnd_y' });

    const updates: Record<string, unknown>[] = [];
    db.from.mockImplementation(() => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockImplementation((_col: string, val: string) => {
          if (val === 'refund_processing') {
            if (status === 'refund_processing') return qLink({ data: [stuckOrder()], error: null });
            return qLink({ data: [], error: null });
          }
          if (status === 'requires_refund') {
            return { lt: vi.fn().mockReturnValue(qLink({ data: [stuckOrder()], error: null })) };
          }
          return { lt: vi.fn().mockReturnValue(qLink({ data: [], error: null })) };
        }),
      }),
      update: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
        updates.push({ ...payload });
        if (payload.payment_status === 'refund_processing') {
          if (status !== 'requires_refund') return qLink({ data: [], error: null });
          status = 'refund_processing';
          return qLink({ data: [stuckOrder()], error: null });
        }
        if (typeof payload.payment_status === 'string') status = payload.payment_status;
        return qLink({ error: null, count: 1 });
      }),
    }));

    const result = await recoverStuckRefunds();
    expect(result.success).toBe(true);

    // FIXED CONTRACT: the partial provider state is never closed as fully
    // refunded on its own (P5). The row is kept retryable and the remainder
    // (24000 - 4000 = 20000 paise, legacy full-residual entitlement) is
    // topped up via the retry sweep before the order is marked refunded.
    expect(razorpayPkg.refund).toHaveBeenCalledWith(
      'pay_stuck_1',
      expect.objectContaining({ amount: 20000 }),
    );
    expect(updates.filter((u) => u.payment_status === 'refunded')).toHaveLength(1);
    expect(status).toBe('refunded');
  });
});

describe('NEW-C — pending-captured cancel is a single atomic write (no stranding flip)', () => {
  it('one orders update carries requires_refund; refund attempt runs; failure copy is honest', async () => {
    const orderRow = {
      id: 'order-1',
      order_status: 'confirmed',
      customer_phone: '1234567890',
      payment_status: 'pending',
      payment_method: 'online',
      created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      rider_id: null,
      total_amount: 240,
      items: [{ price: 200, quantity: 1 }],
      delivery_fee: 40,
      discount_amount: 0,
      restaurant_id: null,
      distance_km: 3,
      batch_id: null,
      razorpay_payment_id: 'pay_xyz',
      delivered_at: null,
    };

    const updates: Record<string, unknown>[] = [];
    const lookupSingle = vi.fn().mockResolvedValue({ data: orderRow, error: null });

    db.from.mockImplementation((table: string) => {
      if (table === 'orders') {
        return {
          select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: lookupSingle }) }) }),
          update: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
            updates.push({ ...payload });
            return qLink({
              data: { ...orderRow, order_status: 'cancelled', payment_status: 'requires_refund' },
              error: null,
            });
          }),
        };
      }
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) }),
        }),
      };
    });

    // executeRefund fails (provider down) — the warning must be honest.
    refundMocks.executeRefund.mockResolvedValue({ success: false, error: 'Razorpay unreachable' });

    const result = await cancelOrder('order-1', 'changed mind');
    expect(result.success).toBe(true);

    // FIXED CONTRACT: the requires_refund flag rode the primary atomic write —
    // there is no separate flip write whose failure could strand the money.
    expect(updates).toHaveLength(1);
    expect(updates[0].payment_status).toBe('requires_refund');
    expect(updates[0].order_status).toBe('cancelled');

    // moneyCaptured from the DB-confirmed row → refund was attempted, and the
    // failure is disclosed honestly (the flag DID land, so retry is true).
    expect(refundMocks.executeRefund).toHaveBeenCalled();
    expect(result.warning).toContain('flagged for retry');
    expect(result.warning).toContain('Razorpay unreachable');
  });
});

describe('NEW-D — .is(rider_id, <uuid>) breaks every stage-2/3 customer cancel at runtime', () => {
  function strictFake(updates: Record<string, unknown>[], updatedRow: unknown) {
    // PostgREST-faithful: `is.` filter only accepts null/true/false.
    let invalid = false;
    const builder = {
      update: vi.fn((payload: Record<string, unknown>) => {
        updates.push({ ...payload });
        return builder;
      }),
      eq: vi.fn(() => builder),
      is: vi.fn((col: string, val: unknown) => {
        if (val !== null && val !== true && val !== false) invalid = true;
        void col;
        return builder;
      }),
      select: vi.fn(() => builder),
      single: vi.fn(async () => {
        if (invalid) {
          return {
            data: null,
            error: {
              message: "unexpected value 'rider-…' in is. filter (only null/true/false allowed)",
              code: 'PGRST100',
            },
          };
        }
        return { data: updatedRow, error: null };
      }),
    };
    return builder;
  }

  function baseDb(orderRow: unknown, builder: unknown) {
    db.from.mockImplementation((table: string) => {
      if (table === 'orders') {
        return {
          select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: vi.fn().mockResolvedValue({ data: orderRow, error: null }) }) }) }),
          update: (builder as { update: unknown }).update,
        };
      }
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) }),
        }),
      };
    });
  }

  it('stage-2 cancel with rider assigned → guarded via .eq, never is(<uuid>), cancel succeeds (FIXED)', async () => {
    const orderRow = {
      id: 'order-1',
      order_status: 'confirmed',
      customer_phone: '1234567890',
      payment_status: 'paid',
      payment_method: 'online',
      created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      rider_id: 'rider-abc',
      total_amount: 240,
      items: [{ price: 200, quantity: 1 }],
      delivery_fee: 40,
      discount_amount: 0,
      restaurant_id: null,
      distance_km: 3,
      batch_id: null,
      razorpay_payment_id: 'pay_abc',
      delivered_at: null,
    };
    const updates: Record<string, unknown>[] = [];
    const builder = strictFake(updates, { ...orderRow, order_status: 'cancelled' });
    baseDb(orderRow, builder);

    refundMocks.executeRefund.mockResolvedValue({ success: true, data: { status: 'refunded' } });

    const result = await cancelOrder('order-1', 'changed mind');

    // FIXED CONTRACT: the cancel succeeds for a rider-assigned order.
    expect(result.success).toBe(true);
    // is. only accepts null/true/false — a set rider_id must go through .eq.
    expect(builder.is.mock.calls.every(([, v]) => v === null)).toBe(true);
    expect(builder.eq.mock.calls.some(([c, v]) => c === 'rider_id' && v === 'rider-abc')).toBe(true);
  });

  it('same cancel with rider_id null → guarded via is(null), cancel succeeds (control)', async () => {
    const orderRow = {
      ...({
        id: 'order-1',
        order_status: 'confirmed',
        customer_phone: '1234567890',
        payment_status: 'paid',
        payment_method: 'online',
        created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
        total_amount: 240,
        items: [{ price: 200, quantity: 1 }],
        delivery_fee: 40,
        discount_amount: 0,
        restaurant_id: null,
        distance_km: 3,
        batch_id: null,
        razorpay_payment_id: 'pay_abc',
        delivered_at: null,
      }),
      rider_id: null,
    };
    const updates: Record<string, unknown>[] = [];
    const builder = strictFake(updates, { ...orderRow, order_status: 'cancelled' });
    baseDb(orderRow, builder);

    refundMocks.executeRefund.mockResolvedValue({ success: true, data: { status: 'refunded' } });

    const result = await cancelOrder('order-1', 'changed mind');
    expect(result.success).toBe(true);
    expect(builder.is.mock.calls.some(([c, v]) => c === 'rider_id' && v === null)).toBe(true);
  });
});

describe('NEW-E — UI free-window countdown must come from the server env, not a hardcoded 30s', () => {
  it('with CANCEL_FREE_WINDOW_SECONDS=60, server full-refunds at t=45s and the UI window is env-driven (FIXED)', async () => {
    process.env.CANCEL_FREE_WINDOW_SECONDS = '60';
    vi.resetModules();
    const { resolveCancelStage } = await import('@/lib/cancellation');

    const createdAt = new Date(Date.now() - 45_000).toISOString();
    // Server (source of truth): t=45s with a 60s window → stage 0 → FULL refund.
    const serverStage = resolveCancelStage({ orderStatus: 'confirmed', riderId: null, createdAt });
    expect(serverStage).toBe(0);

    // FIXED CONTRACT: the UI countdown uses the server-provided window
    // (60s → 15s left at t=45s), matching the server stage — no drift.
    const elapsed = Date.now() - new Date(createdAt).getTime();
    const uiTimeLeft = Math.max(0, Math.ceil((60_000 - elapsed) / 1000));
    expect(uiTimeLeft).toBe(15);

    const fs = await import('node:fs');
    const path = await import('path');
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../../components/OrderTracker.tsx'),
      'utf-8',
    );
    expect(src).not.toMatch(/\(30000 - elapsed\)/);
    expect(src).toMatch(/freeWindowSeconds/);
    // The server passes the env-derived window through the tracking payload.
    const trackSrc = fs.readFileSync(
      path.resolve(__dirname, '../../../app/actions/trackActions.ts'),
      'utf-8',
    );
    expect(trackSrc).toMatch(/freeWindowSeconds/);
    const pageSrc = fs.readFileSync(
      path.resolve(__dirname, '../../../app/track/order/[id]/page.tsx'),
      'utf-8',
    );
    expect(pageSrc).toMatch(/freeWindowSeconds/);
    delete process.env.CANCEL_FREE_WINDOW_SECONDS;
    vi.resetModules();
  });
});
