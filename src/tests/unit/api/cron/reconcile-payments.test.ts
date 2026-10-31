import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockPaymentsFetch: vi.fn(),
  mockIsConfigured: vi.fn(async () => false),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: vi.fn(async () => ({ payments: { fetch: mocks.mockPaymentsFetch } })),
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  isRazorpayConfigured: mocks.mockIsConfigured,
}));

import { getRazorpayClient } from '@/lib/razorpay';
const heartbeatMocks = vi.hoisted(() => ({ recordCronHeartbeat: vi.fn(async () => undefined) }));
vi.mock('@/lib/cronHeartbeat', () => ({ recordCronHeartbeat: heartbeatMocks.recordCronHeartbeat }));

import { GET } from '@/app/api/cron/reconcile-payments/route';

function req(secret?: string) {
  const headers = new Map<string, string>();
  if (secret !== undefined) headers.set('x-cron-secret', secret);
  return { headers } as unknown as NextRequest;
}

describe('cron reconcile-payments (HUNT-013)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'cron_test_secret';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
    process.env.RAZORPAY_KEY_SECRET = 'test_secret';
  });

  it('rejects without the cron secret', async () => {
    const res = await GET(req('wrong'));
    expect(res.status).toBe(401);
  });

  it('confirms a captured-but-not-paid order and reports the summary', async () => {
    const order = {
      id: 'o1',
      payment_status: 'pending',
      total_amount: 450,
      razorpay_order_id: 'rzp_1',
      razorpay_payment_id: 'pay_1',
      restaurant_id: 'tenant-1',
    };
    const mockGte = vi.fn().mockResolvedValue({ data: [order], error: null });
    const mockNot = vi.fn().mockReturnValue({ gte: mockGte });
    const mockSelect = vi.fn().mockReturnValue({ not: mockNot });

    const mockNeq = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const mockIn = vi.fn().mockReturnValue({ neq: mockNeq });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });

    mocks.mockFrom
      .mockReturnValueOnce({ select: mockSelect })
      .mockReturnValueOnce({ update: mockUpdate });
    mocks.mockPaymentsFetch.mockResolvedValue({ id: 'pay_1', status: 'captured', amount: 45000 });

    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.checked).toBe(1);
    expect(body.confirmed).toBe(1);
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_status: 'paid' }),
      { count: 'exact' }
    );
    expect(vi.mocked(getRazorpayClient)).toHaveBeenCalledWith('tenant-1');
  });

  it('flags amount mismatch for review instead of paying', async () => {
    const order = {
      id: 'o2',
      payment_status: 'pending',
      total_amount: 450,
      razorpay_order_id: 'rzp_2',
      razorpay_payment_id: 'pay_2',
    };
    const mockGte = vi.fn().mockResolvedValue({ data: [order], error: null });
    mocks.mockFrom.mockReturnValueOnce({
      select: vi.fn().mockReturnValue({ not: vi.fn().mockReturnValue({ gte: mockGte }) }),
    });
    const mockIn = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
    mocks.mockFrom.mockReturnValueOnce({ update: mockUpdate });
    mocks.mockPaymentsFetch.mockResolvedValue({ id: 'pay_2', status: 'captured', amount: 40000 });

    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.flagged).toBe(1);
    expect(mockUpdate).toHaveBeenCalledWith({ payment_status: 'requires_refund' }, { count: 'exact' });
  });

  it('P5: a partially refunded order is not flagged for another refund', async () => {
    const order = {
      id: 'o-partial',
      payment_status: 'paid',
      total_amount: 450,
      razorpay_order_id: 'rzp_partial',
      razorpay_payment_id: 'pay_partial',
    };
    const mockGte = vi.fn().mockResolvedValue({ data: [order], error: null });
    mocks.mockFrom.mockReturnValueOnce({
      select: vi.fn().mockReturnValue({ not: vi.fn().mockReturnValue({ gte: mockGte }) }),
    });
    mocks.mockPaymentsFetch.mockResolvedValue({
      id: 'pay_partial',
      status: 'captured',
      amount: 45000,
      amount_refunded: 5000,
    });

    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.alreadyRefunded).toBe(1);
    expect(body.flagged).toBe(0);
    // No order write: an already-refunded payment must not be queued again.
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });

  it('does not count flagged when the flag write fails (F19)', async () => {
    const order = {
      id: 'o2',
      payment_status: 'pending',
      total_amount: 450,
      razorpay_order_id: 'rzp_2',
      razorpay_payment_id: 'pay_2',
    };
    const mockGte = vi.fn().mockResolvedValue({ data: [order], error: null });
    mocks.mockFrom.mockReturnValueOnce({
      select: vi.fn().mockReturnValue({ not: vi.fn().mockReturnValue({ gte: mockGte }) }),
    });
    const mockIn = vi.fn().mockResolvedValue({ error: { message: 'upstream timeout' }, count: 0 });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
    mocks.mockFrom.mockReturnValueOnce({ update: mockUpdate });
    mocks.mockPaymentsFetch.mockResolvedValue({ id: 'pay_2', status: 'captured', amount: 40000 });

    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(body.flagged).toBe(0);
    expect(body.flagFailures).toBe(1);
  });

  it('does not count flagged when the flag write matches 0 rows (F19)', async () => {
    const order = {
      id: 'o2',
      payment_status: 'pending',
      total_amount: 450,
      razorpay_order_id: 'rzp_2',
      razorpay_payment_id: 'pay_2',
    };
    const mockGte = vi.fn().mockResolvedValue({ data: [order], error: null });
    mocks.mockFrom.mockReturnValueOnce({
      select: vi.fn().mockReturnValue({ not: vi.fn().mockReturnValue({ gte: mockGte }) }),
    });
    const mockIn = vi.fn().mockResolvedValue({ error: null, count: 0 });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
    mocks.mockFrom.mockReturnValueOnce({ update: mockUpdate });
    mocks.mockPaymentsFetch.mockResolvedValue({ id: 'pay_2', status: 'captured', amount: 40000 });

    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(body.flagged).toBe(0);
    expect(body.flagFailures).toBe(1);
  });

  it('reports untraceable provider orders without crashing', async () => {
    const order = {
      id: 'o3',
      payment_status: 'pending',
      total_amount: 450,
      razorpay_order_id: 'rzp_3',
      razorpay_payment_id: null,
    };
    const mockGte = vi.fn().mockResolvedValue({ data: [order], error: null });
    mocks.mockFrom.mockReturnValueOnce({
      select: vi.fn().mockReturnValue({ not: vi.fn().mockReturnValue({ gte: mockGte }) }),
    });

    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.untraceable).toEqual(['o3']);
  });

  it('returns 200 with skipped: razorpay-not-configured when RAZORPAY_KEY_ID is missing', async () => {
    delete process.env.RAZORPAY_KEY_ID;
    mocks.mockIsConfigured.mockResolvedValueOnce(false);
    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true, skipped: 'razorpay-not-configured' });
    expect(mocks.mockIsConfigured).toHaveBeenCalled();
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('passes the KEY_ID gate without KEY_SECRET and fails closed per order (VC-10)', async () => {
    delete process.env.RAZORPAY_KEY_SECRET;
    const order = {
      id: 'o2',
      payment_status: 'pending',
      total_amount: 450,
      razorpay_order_id: 'rzp_2',
      razorpay_payment_id: 'pay_2',
      restaurant_id: 'tenant-1',
    };
    const mockGte = vi.fn().mockResolvedValue({ data: [order], error: null });
    mocks.mockFrom.mockReturnValueOnce({
      select: vi.fn().mockReturnValue({ not: vi.fn().mockReturnValue({ gte: mockGte }) }),
    });
    vi.mocked(getRazorpayClient).mockRejectedValueOnce(new Error('credentials missing'));

    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.checked).toBe(1);
    expect(body.untraceable).toEqual(['o2']);
  });
});
