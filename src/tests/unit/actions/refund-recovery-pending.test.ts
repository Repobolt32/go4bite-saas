import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Issue #41 — a `pending` provider refund is committed money even though
 * `payment.amount_refunded` still reports 0. The recovery sweep must reconcile
 * the provider's refund list before re-submitting, otherwise it can refund the
 * same order twice.
 *
 * Assertions cover the actual DB payloads/status transitions and the provider
 * calls, per the money-path evidence rule.
 */

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const provider = vi.hoisted(() => ({
  fetch: vi.fn(),
  refund: vi.fn(),
  fetchMultipleRefund: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from, rpc: db.rpc },
}));

vi.mock('@/lib/refundExecution', () => ({
  loadRazorpayClient: vi.fn(async () => ({
    payments: {
      fetch: provider.fetch,
      refund: provider.refund,
      fetchMultipleRefund: provider.fetchMultipleRefund,
    },
  })),
}));

import { runRefundRecovery } from '@/lib/refundRecovery';

type OrderRow = {
  id: string;
  razorpay_payment_id: string;
  total_amount: number;
  order_status: string;
  delivered_at: null;
  cancellation_refund_amount: number;
  restaurant_id: null;
  updated_at: string;
};

type QueryResult = { data?: unknown; error?: { message: string } | null; count?: number };

/** Chainable + awaitable fake query node. */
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

const ORDER_ID = 'order-refund-41';
const PAYMENT_ID = 'pay_refund_41';

function orderRow(): OrderRow {
  return {
    id: ORDER_ID,
    razorpay_payment_id: PAYMENT_ID,
    total_amount: 100,
    order_status: 'cancelled',
    delivered_at: null,
    cancellation_refund_amount: 100,
    restaurant_id: null,
    updated_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  };
}

interface FakeDb {
  status: string;
  updates: Record<string, unknown>[];
  /** Models the 30-minute stale sweep grace against `updated_at`. */
  staleEligible?: boolean;
}

/**
 * Stateful fake of the two recovery queries. `status` stands in for the
 * `payment_status` column; `updates` records every write payload.
 */
function installFakeDb(fake: FakeDb) {
  if (fake.staleEligible === undefined) fake.staleEligible = true;
  db.from.mockImplementation(() => ({
    select: vi.fn().mockReturnValue({
      eq: vi.fn().mockImplementation((_col: string, value: string) => {
        if (value === 'refund_processing') {
          const data = fake.status === 'refund_processing' ? [orderRow()] : [];
          return queryLink({ data, error: null });
        }
        // requires_refund sweep: `.eq(...).lt('updated_at', cutoff)`
        const data =
          fake.status === 'requires_refund' && fake.staleEligible ? [orderRow()] : [];
        return { lt: vi.fn().mockReturnValue(queryLink({ data, error: null })) };
      }),
    }),
    update: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
      fake.updates.push({ ...payload });
      if (payload.payment_status === 'refund_processing') {
        // Atomic claim: only a requires_refund row can win.
        if (fake.status !== 'requires_refund') return queryLink({ data: [], error: null });
        fake.status = 'refund_processing';
        return queryLink({ data: [orderRow()], error: null });
      }
      if (typeof payload.payment_status === 'string') {
        fake.status = payload.payment_status;
        // A write bumps `updated_at`, so the stale sweep waits out its grace.
        fake.staleEligible = false;
      }
      return queryLink({ error: null, count: 1 });
    }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  db.from.mockReset();
  db.rpc.mockReset();
  provider.fetch.mockReset();
  provider.refund.mockReset();
  provider.fetchMultipleRefund.mockReset();
  provider.refund.mockResolvedValue({ id: 'rfnd_new', status: 'processed' });
});

describe('issue #41 — refund_processing reconciliation', () => {
  it('provider reports amount_refunded=0 but a pending refund exists → no second refund', async () => {
    const fake: FakeDb = { status: 'refund_processing', updates: [] };
    installFakeDb(fake);
    provider.fetch.mockResolvedValue({ amount: 10000, amount_refunded: 0 });
    provider.fetchMultipleRefund.mockResolvedValue({
      items: [{ id: 'rfnd_in_flight', status: 'pending', amount: 10000 }],
    });

    const result = await runRefundRecovery();

    expect(result.success).toBe(true);
    // The in-flight refund is the full entitlement: submitting again would
    // double-pay the customer.
    expect(provider.refund).not.toHaveBeenCalled();
    // Keep the claim (await provider confirmation) and do not close early.
    expect(fake.status).toBe('refund_processing');
    expect(fake.updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
    expect(fake.updates.find((u) => u.payment_status === 'requires_refund')).toBeUndefined();
    expect(fake.updates.find((u) => u.payment_status === 'paid')).toBeUndefined();
  });

  it('provider has no refunds at all → the retry path proceeds', async () => {
    const fake: FakeDb = { status: 'refund_processing', updates: [] };
    installFakeDb(fake);
    provider.fetch.mockResolvedValue({ amount: 10000, amount_refunded: 0 });
    provider.fetchMultipleRefund.mockResolvedValue({ items: [] });

    const first = await runRefundRecovery();
    expect(first.success).toBe(true);
    // No money exists provider-side, so the stuck claim is released to the
    // retry state rather than being closed or re-submitted blindly.
    expect(provider.refund).not.toHaveBeenCalled();
    expect(fake.status).toBe('requires_refund');
    expect(fake.updates.find((u) => u.payment_status === 'requires_refund')).toBeDefined();

    // Next sweep (grace elapsed): the released row is claimed and the refund
    // is submitted.
    fake.staleEligible = true;
    const second = await runRefundRecovery();
    expect(second.success).toBe(true);
    expect(provider.refund).toHaveBeenCalledTimes(1);
    expect(provider.refund).toHaveBeenCalledWith(
      PAYMENT_ID,
      expect.objectContaining({ amount: 10000 }),
    );
    expect(fake.status).toBe('refunded');
    expect(fake.updates.find((u) => u.payment_status === 'refunded')).toBeDefined();
  });

  it('a partially in-flight refund blocks the remainder from being re-submitted while settling', async () => {
    const fake: FakeDb = { status: 'refund_processing', updates: [] };
    installFakeDb(fake);
    provider.fetch.mockResolvedValue({ amount: 10000, amount_refunded: 0 });
    provider.fetchMultipleRefund.mockResolvedValue({
      items: [{ id: 'rfnd_partial', status: 'pending', amount: 4000 }],
    });

    await runRefundRecovery();

    // The row must not be released (which would queue a full retry) while the
    // first 4000p is still moving.
    expect(fake.status).toBe('refund_processing');
    expect(fake.updates.find((u) => u.payment_status === 'requires_refund')).toBeUndefined();
    expect(provider.refund).not.toHaveBeenCalled();
  });

  it('stale requires_refund row with a pending refund is not refunded again', async () => {
    const fake: FakeDb = { status: 'requires_refund', updates: [] };
    installFakeDb(fake);
    provider.fetch.mockResolvedValue({ amount: 10000, amount_refunded: 0 });
    provider.fetchMultipleRefund.mockResolvedValue({
      items: [{ id: 'rfnd_in_flight', status: 'pending', amount: 10000 }],
    });

    await runRefundRecovery();

    // Exactly the reported bug: the pending refund is invisible to
    // amount_refunded, so the old sweep submitted the full amount again.
    expect(provider.refund).not.toHaveBeenCalled();
    expect(fake.status).toBe('refund_processing');
    expect(fake.updates.find((u) => u.payment_status === 'refunded')).toBeUndefined();
  });

  it('stale requires_refund row with an unreadable refund list is not retried', async () => {
    const fake: FakeDb = { status: 'requires_refund', updates: [] };
    installFakeDb(fake);
    provider.fetch.mockResolvedValue({ amount: 10000, amount_refunded: 0 });
    provider.fetchMultipleRefund.mockRejectedValue(new Error('provider list unavailable'));

    await runRefundRecovery();

    // Unknown provider state must fail closed — never submit a refund that
    // might already exist.
    expect(provider.refund).not.toHaveBeenCalled();
    expect(fake.status).toBe('refund_processing');
  });
});
