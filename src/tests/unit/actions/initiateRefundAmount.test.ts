import { describe, it, expect, vi, beforeEach } from 'vitest';

const { refund, fetchPayment, fetchMultipleRefund } = vi.hoisted(() => ({
  refund: vi.fn(async () => ({ id: 'rfnd_1' })),
  fetchPayment: vi.fn(async () => ({ amount: 24000, amount_refunded: 0 })),
  fetchMultipleRefund: vi.fn(async () => ({ items: [] as Array<{ status?: string; amount?: number }> })),
}));

const requestTenant = vi.hoisted(() => ({
  getRequestTenant: vi.fn(),
  resolveReadTenant: vi.fn(),
}));

const orderSingle = vi.fn();
const orderUpdate = vi.fn();
const orderUpdateFilter = vi.fn();

vi.mock('@/lib/auth', () => ({ verifyAdminSession: vi.fn(async () => ({ success: true })) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: requestTenant.getRequestTenant,
  resolveReadTenant: requestTenant.resolveReadTenant,
}));
vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
  getGoogleMapsRouteMatrixData: vi.fn(),
}));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn() }));
vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: vi.fn(async () => ({ payments: { fetch: fetchPayment, refund, fetchMultipleRefund } })),
}));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => {
        const chain = { eq: () => chain, single: orderSingle };
        return chain;
      },
      update: (...args: unknown[]) => {
        orderUpdate(...args);
        const chain = {
          eq: (column: string, value: unknown) => {
            orderUpdateFilter(column, value);
            return chain;
          },
          in: () => chain,
          select: () => ({ single: async () => ({ data: { id: 'o1' }, error: null }) }),
          then: (resolve: (v: unknown) => void) => resolve({ data: null, error: null }),
        };
        return chain;
      },
    }),
    rpc: vi.fn(),
  },
}));

import { initiateRefund } from '@/app/actions/ownerActions';

const ORDER = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  vi.clearAllMocks();
  requestTenant.getRequestTenant.mockResolvedValue({ kind: 'apex' });
  requestTenant.resolveReadTenant.mockResolvedValue({
    ok: true,
    tenantId: 't',
    source: 'path',
  });
  orderSingle.mockResolvedValue({
    data: { id: 'o1', payment_status: 'paid', razorpay_payment_id: 'pay_1', restaurant_id: 't' },
    error: null,
  });
});

describe('initiateRefund amount override', () => {
  it('refunds only the override amount converted to paise', async () => {
    const res = await initiateRefund(ORDER, 190.48);
    expect(res.success).toBe(true);
    expect(refund).toHaveBeenCalledWith('pay_1', expect.objectContaining({ amount: 19048 }));
  });

  it('clamps the override to the captured amount', async () => {
    const res = await initiateRefund(ORDER, 1000);
    expect(res.success).toBe(true);
    expect(refund).toHaveBeenCalledWith('pay_1', expect.objectContaining({ amount: 24000 }));
  });

  it('uses the stored cancellation amount when no override is passed', async () => {
    orderSingle.mockResolvedValueOnce({
      data: {
        id: 'o1',
        payment_status: 'requires_refund',
        razorpay_payment_id: 'pay_1',
        restaurant_id: 't',
        cancellation_refund_amount: 190.48,
      },
      error: null,
    });

    const res = await initiateRefund(ORDER);

    expect(res.success).toBe(true);
    expect(refund).toHaveBeenCalledWith('pay_1', expect.objectContaining({ amount: 19048 }));
  });

  it('keeps the row retryable when a thrown refund only reflects a prior partial', async () => {
    orderSingle.mockResolvedValueOnce({
      data: {
        id: 'o1',
        payment_status: 'requires_refund',
        razorpay_payment_id: 'pay_1',
        restaurant_id: 't',
        cancellation_refund_amount: 190.48,
      },
      error: null,
    });
    fetchPayment.mockResolvedValueOnce({ amount: 24000, amount_refunded: 4000 });
    refund.mockRejectedValueOnce(new Error('socket hang up'));
    fetchPayment.mockResolvedValueOnce({ amount: 24000, amount_refunded: 4000 });

    const res = await initiateRefund(ORDER);

    expect(res.success).toBe(false);
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it('reconciles as refunded when the thrown request actually created the full refund', async () => {
    orderSingle.mockResolvedValueOnce({
      data: {
        id: 'o1',
        payment_status: 'requires_refund',
        razorpay_payment_id: 'pay_1',
        restaurant_id: 't',
        cancellation_refund_amount: 190.48,
      },
      error: null,
    });
    fetchPayment.mockResolvedValueOnce({ amount: 24000, amount_refunded: 4000 });
    refund.mockRejectedValueOnce(new Error('timeout after send'));
    fetchPayment.mockResolvedValueOnce({ amount: 24000, amount_refunded: 24000 });

    const res = await initiateRefund(ORDER);

    expect(res.success).toBe(true);
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it('keeps retrying the remainder when the thrown request only refunded part', async () => {
    orderSingle.mockResolvedValueOnce({
      data: {
        id: 'o1',
        payment_status: 'requires_refund',
        razorpay_payment_id: 'pay_1',
        restaurant_id: 't',
        cancellation_refund_amount: 190.48,
      },
      error: null,
    });
    fetchPayment.mockResolvedValueOnce({ amount: 24000, amount_refunded: 4000 });
    refund.mockRejectedValueOnce(new Error('timeout after send'));
    fetchPayment.mockResolvedValueOnce({ amount: 24000, amount_refunded: 10000 });

    const res = await initiateRefund(ORDER);

    expect(res.success).toBe(false);
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it('manual mark refunds only the remaining stored entitlement after an earlier partial refund', async () => {
    orderSingle.mockResolvedValueOnce({
      data: {
        id: 'o1',
        payment_status: 'requires_refund',
        razorpay_payment_id: 'pay_1',
        restaurant_id: 't',
        cancellation_refund_amount: 190.48,
      },
      error: null,
    });
    // The provider already refunded ₹40 of the ₹190.48 entitlement.
    fetchPayment.mockResolvedValueOnce({ amount: 24000, amount_refunded: 4000 });

    const res = await initiateRefund(ORDER);

    expect(res.success).toBe(true);
    expect(refund).toHaveBeenCalledWith('pay_1', expect.objectContaining({ amount: 15048 }));
    expect(fetchPayment).toHaveBeenCalledWith('pay_1');
  });

  it('manual mark reconciles to refunded when the remaining entitlement is zero', async () => {
    orderSingle.mockResolvedValueOnce({
      data: {
        id: 'o1',
        payment_status: 'requires_refund',
        razorpay_payment_id: 'pay_1',
        restaurant_id: 't',
        cancellation_refund_amount: 190.48,
      },
      error: null,
    });
    // The provider already refunded the full entitlement (or more).
    fetchPayment.mockResolvedValueOnce({ amount: 24000, amount_refunded: 19048 });

    const res = await initiateRefund(ORDER);

    expect(res.success).toBe(true);
    expect(refund).not.toHaveBeenCalled();
    expect(orderUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_status: 'refunded' }),
      expect.anything(),
    );
  });
});

describe('initiateRefund path-tenant scope (S1 review #5)', () => {
  it('refuses an order belonging to another tenant without calling the provider', async () => {
    requestTenant.resolveReadTenant.mockResolvedValueOnce({
      ok: true,
      tenantId: 'tenant-a',
      source: 'path',
    });
    // beforeEach order belongs to restaurant_id 't', not 'tenant-a'.
    const res = await initiateRefund(ORDER);

    expect(res).toEqual({ success: false, error: 'Order not found' });
    expect(refund).not.toHaveBeenCalled();
  });

  it('refunds its own path tenant order', async () => {
    requestTenant.resolveReadTenant.mockResolvedValueOnce({
      ok: true,
      tenantId: 'tenant-a',
      source: 'path',
    });
    orderSingle.mockResolvedValueOnce({
      data: { id: 'o1', payment_status: 'paid', razorpay_payment_id: 'pay_1', restaurant_id: 'tenant-a' },
      error: null,
    });

    const res = await initiateRefund(ORDER, 100);

    expect(res.success).toBe(true);
    expect(orderUpdateFilter).toHaveBeenCalledWith('restaurant_id', 'tenant-a');
    expect(refund).toHaveBeenCalledWith('pay_1', expect.objectContaining({ amount: 10000 }));
  });

  it('fails closed when a slug is present but cannot be resolved', async () => {
    requestTenant.resolveReadTenant.mockResolvedValueOnce({
      ok: false,
      kind: 'invalid-slug',
      error: 'Unknown restaurant',
    });

    const res = await initiateRefund(ORDER);

    expect(res).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(refund).not.toHaveBeenCalled();
  });

  it('fails closed on apex without a bridge tenant before reading the order', async () => {
    requestTenant.resolveReadTenant.mockResolvedValueOnce({
      ok: false,
      kind: 'no-bridge-tenant',
      error: 'Unknown restaurant',
    });
    orderSingle.mockClear();

    const res = await initiateRefund(ORDER);

    expect(res).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(orderSingle).not.toHaveBeenCalled();
    expect(refund).not.toHaveBeenCalled();
  });

  it('scopes apex refunds to the configured deployment bridge tenant', async () => {
    requestTenant.resolveReadTenant.mockResolvedValueOnce({
      ok: true,
      tenantId: 'bridge-a',
      source: 'bridge',
    });
    orderSingle.mockResolvedValueOnce({
      data: { id: 'o1', payment_status: 'paid', razorpay_payment_id: 'pay_1', restaurant_id: 'bridge-a' },
      error: null,
    });

    const res = await initiateRefund(ORDER, 100);

    expect(res.success).toBe(true);
    expect(orderUpdateFilter).toHaveBeenCalledWith('restaurant_id', 'bridge-a');
    expect(refund).toHaveBeenCalledWith('pay_1', expect.objectContaining({ amount: 10000 }));
  });
});
