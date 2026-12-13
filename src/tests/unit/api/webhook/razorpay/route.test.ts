import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockValidateWebhookSignature: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockPaymentsFetch: vi.fn(() =>
    Promise.resolve({ id: 'pay_test_123', status: 'captured', amount: 45000, amount_refunded: 0 })
  ),
}));

vi.mock('razorpay', () => ({
  default: {
    validateWebhookSignature: mocks.mockValidateWebhookSignature,
  },
}));

const credMocks = vi.hoisted(() => ({
  getDeploymentTenantId: vi.fn(async (): Promise<string | null> => 'tenant-1'),
  resolveRazorpayCredentials: vi.fn(async () => ({
    keyId: 'rzp_test_x',
    keySecret: 'secret',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? '',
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

const tenantMocks = vi.hoisted(() => ({
  resolveWebhookPathTenant: vi.fn(),
  lookupWebhookOrder: vi.fn(),
}));

vi.mock('@/lib/webhookTenant', () => ({
  resolveWebhookPathTenant: tenantMocks.resolveWebhookPathTenant,
  lookupWebhookOrder: tenantMocks.lookupWebhookOrder,
}));

const PATH_TENANT = {
  id: 'tenant-1',
  slug: 'spice-garden',
  name: 'Spice Garden',
  status: 'active' as const,
  timezone: 'UTC',
  currency: 'INR',
};

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: vi.fn(async () => ({
    payments: { fetch: mocks.mockPaymentsFetch },
  })),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 29 })),
}));

import { POST } from '@/app/api/webhook/razorpay/route';
import { NextRequest } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { getRazorpayClient } from '@/lib/razorpay'; // module is vi.mock'd above

describe('razorpay webhook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test';
    tenantMocks.resolveWebhookPathTenant.mockResolvedValue(PATH_TENANT);
    tenantMocks.lookupWebhookOrder.mockResolvedValue({ kind: 'found', restaurantId: 'tenant-1' });
    mocks.mockRpc.mockImplementation(async (name: string) => {
      if (name === 'claim_webhook_event') return { data: 'claimed', error: null };
      return { data: true, error: null };
    });
  });

  const createRequest = (body: object, signature?: string) => {
    const headers = new Map<string, string>();
    if (signature) {
      headers.set('x-razorpay-signature', signature);
      headers.set('x-razorpay-event-id', `evt-${Math.random().toString(36).slice(2)}`);
    }
    return {
      text: () => Promise.resolve(JSON.stringify(body)),
      headers,
    } as unknown as NextRequest;
  };

  /** Set up from() to return select chain then update chain */
  const setupSelectAndUpdateMocks = (
    orderData: { id: string; payment_status: string } | null,
    updateResult: { error: { message: string } | null; count?: number } = { error: null, count: 1 }
  ) => {
    // S1-03: the route asserts the handler's order tenant against the tenant
    // resolved from the event. Test fixtures default to tenant-1.
    const withTenant =
      orderData && !('restaurant_id' in orderData)
        ? { ...orderData, restaurant_id: 'tenant-1' }
        : orderData;
    const mockSingle = vi.fn().mockResolvedValue({
      data: withTenant,
      error: withTenant ? null : { message: 'Not found', code: 'PGRST116' },
    });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

    const mockNeq = vi.fn().mockResolvedValue({ error: updateResult.error, count: updateResult.count });
    const mockIn = vi.fn().mockReturnValue({ neq: mockNeq });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });

    mocks.mockFrom
      .mockReturnValueOnce({ select: mockSelect })  // first call: select
      .mockReturnValueOnce({ update: mockUpdate });  // second call: update

    return { mockSingle, mockSelect, mockEqSelect, mockUpdate, mockEq, mockIn, mockNeq };
  };

  const capturedEvent = () => ({
    event: 'payment.captured',
    payload: {
      payment: {
        entity: { id: 'pay_test_123', order_id: 'order-1', status: 'captured', amount: 45000 },
      },
    },
  });

  it('should return 503 if webhook secret not configured', async () => {
    delete process.env.RAZORPAY_WEBHOOK_SECRET;

    const res = await POST(createRequest(capturedEvent(), 'valid-sig'));
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.error).toMatch(/Webhook secret not configured/);
  });

  it('should return 503 when tenant/credential resolution fails', async () => {
    credMocks.resolveRazorpayCredentials.mockRejectedValueOnce(new Error('tenant mismatch'));

    const res = await POST(createRequest(capturedEvent(), 'valid-sig'));
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.error).toMatch(/Webhook configuration unavailable/);
  });

  it('should return 400 if signature header missing', async () => {
    const res = await POST(createRequest(capturedEvent(), undefined));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe('Missing x-razorpay-signature header');
  });

  it('should return 400 on invalid signature', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(false);

    const res = await POST(createRequest(capturedEvent(), 'bad-sig'));
    expect(res.status).toBe(400);
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('S4-08: verifies the signature with the path tenant\'s webhook secret', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    tenantMocks.resolveWebhookPathTenant.mockResolvedValueOnce({ ...PATH_TENANT, id: 'tenant-B' });
    tenantMocks.lookupWebhookOrder.mockResolvedValueOnce({ kind: 'found', restaurantId: 'tenant-B' });
    credMocks.resolveRazorpayCredentials.mockResolvedValueOnce({
      keyId: 'rzp_test_b',
      keySecret: 'secret_b',
      webhookSecret: 'whsec_b',
    });
    setupSelectAndUpdateMocks({
      id: 'order-1',
      restaurant_id: 'tenant-B',
      payment_status: 'pending',
      total_amount: 450,
    });

    const body = capturedEvent();
    const res = await POST(createRequest(body, 'b-sig'));

    expect(res.status).toBe(200);
    expect(credMocks.resolveRazorpayCredentials).toHaveBeenCalledWith('tenant-B');
    expect(mocks.mockValidateWebhookSignature).toHaveBeenCalledWith(
      JSON.stringify(body),
      'b-sig',
      'whsec_b'
    );
    expect(mocks.mockRpc).toHaveBeenCalledWith(
      'claim_webhook_event',
      expect.objectContaining({ p_restaurant_id: 'tenant-B', p_event_id: expect.any(String) })
    );
  });

  it('S4-08: rejects a webhook with no tenant in the path before parsing or touching state', async () => {
    tenantMocks.resolveWebhookPathTenant.mockResolvedValueOnce(null);

    const res = await POST(createRequest(capturedEvent(), 'sig'));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toMatch(/Unknown restaurant webhook path/);
    expect(credMocks.resolveRazorpayCredentials).not.toHaveBeenCalled();
    expect(tenantMocks.lookupWebhookOrder).not.toHaveBeenCalled();
    expect(mocks.mockFrom).not.toHaveBeenCalled();
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('S4-08: acks an unknown order without claiming or touching state', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    tenantMocks.lookupWebhookOrder.mockResolvedValueOnce({ kind: 'unknown' });

    const res = await POST(createRequest(capturedEvent(), 'sig'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ignored).toBe('unknown order');
    expect(mocks.mockFrom).not.toHaveBeenCalled();
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it("S4-08: rejects another restaurant's order without claiming or changing it", async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    tenantMocks.resolveWebhookPathTenant.mockResolvedValueOnce(PATH_TENANT);
    tenantMocks.lookupWebhookOrder.mockResolvedValueOnce({ kind: 'found', restaurantId: 'tenant-B' });

    const res = await POST(createRequest(capturedEvent(), 'sig'));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toMatch(/does not belong to this restaurant/);
    expect(mocks.mockFrom).not.toHaveBeenCalled();
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('S4-08: a signature from another restaurant is rejected and changes nothing', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(false);

    const res = await POST(createRequest(capturedEvent(), 'a-sig'));

    expect(res.status).toBe(400);
    expect(mocks.mockValidateWebhookSignature).toHaveBeenCalledWith(
      JSON.stringify(capturedEvent()),
      'a-sig',
      'whsec_test'
    );
    expect(tenantMocks.lookupWebhookOrder).not.toHaveBeenCalled();
    expect(mocks.mockFrom).not.toHaveBeenCalled();
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('S4-08: the same provider event id is claimed independently per path tenant', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    setupSelectAndUpdateMocks({ id: 'order-a', payment_status: 'pending', total_amount: 450 });
    setupSelectAndUpdateMocks({
      id: 'order-b',
      restaurant_id: 'tenant-2',
      payment_status: 'pending',
      total_amount: 450,
    });

    const bodyA = capturedEvent();
    const bodyB = capturedEvent();
    const requestA = {
      text: () => Promise.resolve(JSON.stringify(bodyA)),
      headers: new Map([
        ['x-razorpay-signature', 'sig'],
        ['x-razorpay-event-id', 'evt_shared'],
        ['x-go4bite-tenant', 'spice-garden'],
      ]),
    } as unknown as NextRequest;
    const requestB = {
      text: () => Promise.resolve(JSON.stringify(bodyB)),
      headers: new Map([
        ['x-razorpay-signature', 'sig'],
        ['x-razorpay-event-id', 'evt_shared'],
        ['x-go4bite-tenant', 'pizza-place'],
      ]),
    } as unknown as NextRequest;

    tenantMocks.resolveWebhookPathTenant
      .mockResolvedValueOnce(PATH_TENANT)
      .mockResolvedValueOnce({ ...PATH_TENANT, id: 'tenant-2', slug: 'pizza-place' });
    tenantMocks.lookupWebhookOrder
      .mockResolvedValueOnce({ kind: 'found', restaurantId: 'tenant-1' })
      .mockResolvedValueOnce({ kind: 'found', restaurantId: 'tenant-2' });

    expect((await POST(requestA)).status).toBe(200);
    expect((await POST(requestB)).status).toBe(200);

    const claimTenants = mocks.mockRpc.mock.calls
      .filter(([name]) => name === 'claim_webhook_event')
      .map(([, args]) => (args as { p_restaurant_id: string }).p_restaurant_id);
    expect(claimTenants).toEqual(['tenant-1', 'tenant-2']);
  });

  it('should return 429 when rate limit exceeded', async () => {
    (rateLimit as ReturnType<typeof vi.fn>).mockReturnValueOnce({ allowed: false, remaining: 0 });

    const res = await POST(createRequest({ event: 'payment.captured' }, 'valid-sig'));
    const body = await res.json();

    expect(res.status).toBe(429);
    expect(body.error).toBe('Too many requests');
  });

  it('should handle payment.captured event', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    setupSelectAndUpdateMocks({ id: 'order-1', payment_status: 'pending', total_amount: 450, restaurant_id: 'tenant-1' } as unknown as { id: string; payment_status: string });

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_test_123', order_id: 'rzp_order_123' },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);
    expect(vi.mocked(getRazorpayClient)).toHaveBeenCalledWith('tenant-1');
  });

  it('should update payment_status and order_status on capture', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    const { mockUpdate } = setupSelectAndUpdateMocks({ id: 'order-1', payment_status: 'pending', total_amount: 450 });

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_test_123', order_id: 'rzp_order_123' },
        },
      },
    };

    await POST(createRequest(payload, 'valid-sig'));

    const updateCall = mockUpdate.mock.calls[0][0];
    expect(updateCall.payment_status).toBe('paid');
    expect(updateCall.order_status).toBe('confirmed');
  });

  it('should guard update with payment_status=pending to prevent race conditions', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const mockNeq = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const mockIn = vi.fn().mockReturnValue({ neq: mockNeq });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });

    const mockSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'pending', total_amount: 450 },
      error: null,
    });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

    mocks.mockFrom
      .mockReturnValueOnce({ select: mockSelect })
      .mockReturnValueOnce({ update: mockUpdate });

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_test_123', order_id: 'rzp_order_123' },
        },
      },
    };

    await POST(createRequest(payload, 'valid-sig'));

    // Must chain .eq('id', ...).in('payment_status', ['pending', 'failed']).neq('order_status', 'cancelled')
    expect(mockEq).toHaveBeenCalledWith('id', 'order-1');
    expect(mockIn).toHaveBeenCalledWith('payment_status', ['pending', 'failed']);
    expect(mockNeq).toHaveBeenCalledWith('order_status', 'cancelled');
  });

  it('should revive auto-cancelled order when payment.captured lands after auto-cancel', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const mockSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'failed', order_status: 'cancelled', cancelled_by: 'auto', total_amount: 450 },
      error: null,
    });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

    const mockReviveSingle = vi.fn().mockResolvedValue({ data: { id: 'order-1' }, error: null });
    const mockReviveSelect = vi.fn().mockReturnValue({ single: mockReviveSingle });
    const mockReviveIn = vi.fn().mockReturnValue({ select: mockReviveSelect });
    const mockReviveEq2 = vi.fn().mockReturnValue({ in: mockReviveIn });
    const mockReviveEq = vi.fn().mockReturnValue({ eq: mockReviveEq2 });
    const mockReviveUpdate = vi.fn().mockReturnValue({ eq: mockReviveEq });

    mocks.mockFrom
      .mockReturnValueOnce({ select: mockSelect })   // lookup
      .mockReturnValueOnce({ update: mockReviveUpdate }); // revive

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_late_123', order_id: 'rzp_late_123' },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    expect(res.status).toBe(200);
    expect(mockReviveUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_status: 'paid', order_status: 'confirmed' })
    );
  });

  it('should flag requires_refund when payment.captured hits a cancelled order that cannot be revived', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const mockSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'failed', order_status: 'cancelled', cancelled_by: 'auto', total_amount: 450 },
      error: null,
    });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

    const mockReviveSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    const mockReviveSelect = vi.fn().mockReturnValue({ single: mockReviveSingle });
    const mockReviveIn = vi.fn().mockReturnValue({ select: mockReviveSelect });
    const mockReviveEq2 = vi.fn().mockReturnValue({ in: mockReviveIn });
    const mockReviveEq = vi.fn().mockReturnValue({ eq: mockReviveEq2 });
    const mockReviveUpdate = vi.fn().mockReturnValue({ eq: mockReviveEq });

    const mockRefundIn = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const mockRefundEq = vi.fn().mockReturnValue({ in: mockRefundIn });
    const mockRefundUpdate = vi.fn().mockReturnValue({ eq: mockRefundEq });

    mocks.mockFrom
      .mockReturnValueOnce({ select: mockSelect })        // lookup
      .mockReturnValueOnce({ update: mockReviveUpdate })  // revive attempt (refused)
      .mockReturnValueOnce({ update: mockRefundUpdate }); // refund flag

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_late_456', order_id: 'rzp_late_456' },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    expect(res.status).toBe(200);
    expect(mockRefundUpdate).toHaveBeenCalledWith({ payment_status: 'requires_refund', razorpay_payment_id: 'pay_late_456' }, { count: 'exact' });
  });

  it('should handle payment.failed event', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    setupSelectAndUpdateMocks({ id: 'order-1', payment_status: 'pending', total_amount: 450 });

    const payload = {
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_test_123',
            order_id: 'rzp_order_123',
            error_description: 'Insufficient funds',
          },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);
  });

  it('should set payment_status=failed on payment.failed', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    const { mockUpdate } = setupSelectAndUpdateMocks({ id: 'order-1', payment_status: 'pending', total_amount: 450 });

    const payload = {
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_test_123',
            order_id: 'rzp_order_123',
          },
        },
      },
    };

    await POST(createRequest(payload, 'valid-sig'));

    const updateCall = mockUpdate.mock.calls[0][0];
    expect(updateCall.payment_status).toBe('failed');
    expect(updateCall.order_status).toBeUndefined();
  });

  it('P12: persists the payment id and acks when the order is already requires_refund', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const mockSingle = vi.fn().mockResolvedValue({
      data: {
        id: 'order-1',
        restaurant_id: 'tenant-1',
        payment_status: 'requires_refund',
        order_status: 'cancelled',
        razorpay_payment_id: null,
      },
      error: null,
    });
    const mockUpdateIs = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const mockUpdateIn = vi.fn().mockReturnValue({ is: mockUpdateIs });
    const mockUpdate = vi.fn().mockReturnValue({
      eq: () => ({ in: mockUpdateIn }),
    });

    mocks.mockFrom.mockReturnValue({
      select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: mockSingle }) }),
      update: mockUpdate,
    });

    const res = await POST(createRequest({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_x', order_id: 'rzp_x' } } },
    }, 'valid-sig'));

    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith(
      { razorpay_payment_id: 'pay_x' },
      { count: 'exact' },
    );
    expect(mockUpdateIn).toHaveBeenCalledWith('payment_status', [
      'requires_refund',
      'refund_processing',
    ]);
    expect(mockUpdateIs).toHaveBeenCalledWith('razorpay_payment_id', null);
    expect(mocks.mockPaymentsFetch).not.toHaveBeenCalled();
  });

  it('P12: acks payment.failed for a requires_refund order without touching it', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    const mockSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'requires_refund' },
      error: null,
    });
    mocks.mockFrom.mockReturnValue({
      select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: mockSingle }) }),
    });

    const res = await POST(createRequest({
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'pay_x', order_id: 'rzp_x', error_description: 'declined' } } },
    }, 'valid-sig'));

    expect(res.status).toBe(200);
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });

  it('P12: acks payment.failed when the guarded update matches 0 rows', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    setupSelectAndUpdateMocks({ id: 'order-1', payment_status: 'pending' }, { error: null, count: 0 });

    const res = await POST(createRequest({
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'pay_x', order_id: 'rzp_x', error_description: 'declined' } } },
    }, 'valid-sig'));

    expect(res.status).toBe(200);
  });

  it('should ack unhandled event types', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const res = await POST(createRequest({ event: 'order.paid', payload: {} }, 'valid-sig'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);
  });

  it('should be idempotent for already paid orders on capture', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    // Only set up select chain (no update expected)
    const mockSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'paid' },
      error: null,
    });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });
    mocks.mockFrom.mockReturnValue({ select: mockSelect });

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_test_123', order_id: 'rzp_order_123' },
        },
      },
    };

    await POST(createRequest(payload, 'valid-sig'));
    // Should NOT call update since order is already paid
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1); // only select, no update
  });

  it('should not overwrite paid status with failed event', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    // Only set up select chain (no update expected)
    const mockSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'paid' },
      error: null,
    });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });
    mocks.mockFrom.mockReturnValue({ select: mockSelect });

    const payload = {
      event: 'payment.failed',
      payload: {
        payment: {
          entity: { id: 'pay_test_123', order_id: 'rzp_order_123' },
        },
      },
    };

    await POST(createRequest(payload, 'valid-sig'));
    // Should NOT update since already paid
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });

  it('should return 400 on missing order_id in payment.captured', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_test_123', order_id: undefined },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    expect(res.status).toBe(400);
  });

  it('HUNT-M05: should handle malformed JSON body gracefully with 400', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    const badReq = {
      text: () => Promise.resolve('{invalid json'),
      headers: new Map([['x-razorpay-signature', 'some-sig']]),
    } as unknown as NextRequest;

    const res = await POST(badReq);
    expect(res.status).toBe(400);
  });

  it('should be idempotent on replayed webhook (same payload + signature)', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    // First call: order is pending → should update
    const mockSingle = vi.fn()
      .mockResolvedValueOnce({ data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'pending', total_amount: 450 }, error: null })
      .mockResolvedValueOnce({ data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'paid' }, error: null });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });
    
    const mockNeq = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const mockIn = vi.fn().mockReturnValue({ neq: mockNeq });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });

    mocks.mockFrom
      .mockReturnValueOnce({ select: mockSelect })  // first call: select
      .mockReturnValueOnce({ update: mockUpdate })  // first call: update
      .mockReturnValueOnce({ select: mockSelect }); // second call: select only

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_replay_123', order_id: 'rzp_replay_123' },
        },
      },
    };

    // First webhook
    const res1 = await POST(createRequest(payload, 'valid-sig'));
    expect(res1.status).toBe(200);

    // Second webhook (replay) — should be idempotent, no double-update
    const res2 = await POST(createRequest(payload, 'valid-sig'));
    expect(res2.status).toBe(200);
    // Only 1 update call total (from first webhook)
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('should return 400 on missing order_id in payment.failed', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const payload = {
      event: 'payment.failed',
      payload: {
        payment: {
          entity: { id: 'pay_test_123', order_id: undefined },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    expect(res.status).toBe(400);
  });

  it('should return 500 when payment.captured hits a non-existent order (DB select error)', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    // Select returns null (order not found)
    const mockSingle = vi.fn().mockResolvedValue({ data: null, error: { message: 'Not found' } });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });
    mocks.mockFrom.mockReturnValue({ select: mockSelect });

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_orphan', order_id: 'rzp_orphan' },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    expect(res.status).toBe(500);
  });

  it('S4-08: acks payment.failed for a non-existent order without touching the ledger or DB', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    tenantMocks.lookupWebhookOrder.mockResolvedValueOnce({ kind: 'unknown' });

    const req = {
      text: () =>
        Promise.resolve(
          JSON.stringify({
            event: 'payment.failed',
            payload: { payment: { entity: { id: 'pay_orphan', order_id: 'rzp_orphan', error_description: 'Timeout' } } },
          })
        ),
      headers: new Map([
        ['x-razorpay-signature', 'valid-sig'],
        ['x-razorpay-event-id', 'evt_unknown_failed'],
        ['x-go4bite-tenant', 'spice-garden'],
      ]),
    } as unknown as NextRequest;

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect((await res.json()).ignored).toBe('unknown order');
    expect(mocks.mockFrom).not.toHaveBeenCalled();
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('should return 500 when payment.captured DB update errors', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    setupSelectAndUpdateMocks({ id: 'order-1', payment_status: 'pending', total_amount: 450 }, { error: { message: 'DB connection lost' } });

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_dbfail', order_id: 'rzp_dbfail' },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    expect(res.status).toBe(500);
  });

  it('should return 500 when payment.failed DB update errors', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    setupSelectAndUpdateMocks({ id: 'order-1', payment_status: 'pending', total_amount: 450 }, { error: { message: 'DB connection lost' } });

    const payload = {
      event: 'payment.failed',
      payload: {
        payment: {
          entity: { id: 'pay_dbfail', order_id: 'rzp_dbfail', error_description: 'Timeout' },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    expect(res.status).toBe(500);
  });

  it('P12b: recovers a cancellation that landed after the lookup (0-row update)', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const lookupSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'pending', order_status: 'confirmed', total_amount: 450 },
      error: null,
    });
    const lookupSelect = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({ single: lookupSingle }),
    });

    const paidNeq = vi.fn().mockResolvedValue({ error: null, count: 0 });
    const paidIn = vi.fn().mockReturnValue({ neq: paidNeq });
    const paidEq = vi.fn().mockReturnValue({ in: paidIn });
    const paidUpdate = vi.fn().mockReturnValue({ eq: paidEq });

    const freshSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'pending', order_status: 'cancelled', razorpay_payment_id: null },
      error: null,
    });
    const freshSelect = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({ single: freshSingle }),
    });

    const flagIn = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const flagEq2 = vi.fn().mockReturnValue({ in: flagIn });
    const flagEq1 = vi.fn().mockReturnValue({ eq: flagEq2 });
    const flagUpdate = vi.fn().mockReturnValue({ eq: flagEq1 });

    mocks.mockFrom
      .mockReturnValueOnce({ select: lookupSelect })
      .mockReturnValueOnce({ update: paidUpdate })
      .mockReturnValueOnce({ select: freshSelect })
      .mockReturnValueOnce({ update: flagUpdate });

    const res = await POST(createRequest({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_race', order_id: 'rzp_race' } } },
    }, 'valid-sig'));

    expect(res.status).toBe(200);
    expect(flagUpdate).toHaveBeenCalledWith(
      { payment_status: 'requires_refund', razorpay_payment_id: 'pay_race' },
      { count: 'exact' },
    );
    expect(flagIn).toHaveBeenCalledWith('payment_status', ['pending', 'failed']);
  });

  it('P12c: acks a genuinely terminal 0-row update without writing', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const lookupSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'pending', order_status: 'confirmed', total_amount: 450 },
      error: null,
    });
    const paidNeq = vi.fn().mockResolvedValue({ error: null, count: 0 });
    const freshSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'paid', order_status: 'confirmed', razorpay_payment_id: 'pay_other' },
      error: null,
    });

    mocks.mockFrom
      .mockReturnValueOnce({ select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: lookupSingle }) }) })
      .mockReturnValueOnce({ update: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ in: vi.fn().mockReturnValue({ neq: paidNeq }) }) }) })
      .mockReturnValueOnce({ select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: freshSingle }) }) });

    const res = await POST(createRequest({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_terminal', order_id: 'rzp_terminal' } } },
    }, 'valid-sig'));

    expect(res.status).toBe(200);
    expect(mocks.mockFrom).toHaveBeenCalledTimes(3);
  });

  it('P12d: persists the payment id when the re-read already shows a refund flag', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const lookupSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'pending', order_status: 'confirmed', total_amount: 450 },
      error: null,
    });
    const paidNeq = vi.fn().mockResolvedValue({ error: null, count: 0 });
    const freshSingle = vi.fn().mockResolvedValue({
      data: {
        id: 'order-1',
        restaurant_id: 'tenant-1',
        payment_status: 'requires_refund',
        order_status: 'cancelled',
        razorpay_payment_id: null,
      },
      error: null,
    });
    const idIs = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const idIn = vi.fn().mockReturnValue({ is: idIs });
    const idUpdate = vi.fn().mockReturnValue({
      eq: () => ({ in: idIn }),
    });

    mocks.mockFrom
      .mockReturnValueOnce({ select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: lookupSingle }) }) })
      .mockReturnValueOnce({ update: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ in: vi.fn().mockReturnValue({ neq: paidNeq }) }) }) })
      .mockReturnValueOnce({ select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ single: freshSingle }) }) })
      .mockReturnValueOnce({ update: idUpdate });

    const res = await POST(createRequest({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_flag', order_id: 'rzp_flag' } } },
    }, 'valid-sig'));

    expect(res.status).toBe(200);
    expect(idUpdate).toHaveBeenCalledWith(
      { razorpay_payment_id: 'pay_flag' },
      { count: 'exact' },
    );
    expect(idIn).toHaveBeenCalledWith('payment_status', [
      'requires_refund',
      'refund_processing',
    ]);
    expect(idIs).toHaveBeenCalledWith('razorpay_payment_id', null);
  });

  it('should return 500 when requires_refund flag write fails for owner-cancelled order with captured money', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const mockSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'failed', order_status: 'cancelled', cancelled_by: 'owner', total_amount: 450 },
      error: null,
    });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

    const mockRefundIn = vi.fn().mockResolvedValue({ error: { message: 'DB down' }, count: null });
    const mockRefundEq = vi.fn().mockReturnValue({ in: mockRefundIn });
    const mockRefundUpdate = vi.fn().mockReturnValue({ eq: mockRefundEq });

    mocks.mockFrom
      .mockReturnValueOnce({ select: mockSelect })        // lookup
      .mockReturnValueOnce({ update: mockRefundUpdate }); // refund flag fails

    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_flagfail', order_id: 'rzp_flagfail' },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    expect(res.status).toBe(500);
  });

  it('should handle payment.captured with missing payment entity', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);

    const payload = {
      event: 'payment.captured',
      payload: {
        // payment entity is undefined
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    expect(res.status).toBe(400);
  });

  it('should handle payment.failed with missing payment_id gracefully', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    setupSelectAndUpdateMocks({ id: 'order-1', payment_status: 'pending', total_amount: 450 });

    const payload = {
      event: 'payment.failed',
      payload: {
        payment: {
          entity: { id: undefined, order_id: 'rzp_order_123', error_description: 'Bank error' },
        },
      },
    };

    const res = await POST(createRequest(payload, 'valid-sig'));
    expect(res.status).toBe(200);
  });

  it('should set razorpay_payment_id on payment.failed when provided', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    const { mockUpdate } = setupSelectAndUpdateMocks({ id: 'order-1', payment_status: 'pending' });

    const payload = {
      event: 'payment.failed',
      payload: {
        payment: {
          entity: { id: 'pay_with_id', order_id: 'rzp_order_123', error_description: 'Card declined' },
        },
      },
    };

    await POST(createRequest(payload, 'valid-sig'));
    const updateCall = mockUpdate.mock.calls[0][0];
    expect(updateCall.razorpay_payment_id).toBe('pay_with_id');
  });

  it('HUNT-012: payment.captured with non-captured provider status returns 500 (no paid mark)', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    mocks.mockPaymentsFetch.mockResolvedValueOnce({ id: 'pay_x', status: 'authorized', amount: 45000 });
    const mockSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'pending', total_amount: 450 },
      error: null,
    });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    mocks.mockFrom.mockReturnValue({ select: vi.fn().mockReturnValue({ eq: mockEqSelect }) });

    const res = await POST(
      createRequest(
        { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_x', order_id: 'rzp_x' } } } },
        'valid-sig'
      )
    );
    expect(res.status).toBe(500);
  });

  it('HUNT-012: payment.captured with provider amount mismatch flags requires_refund', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    mocks.mockPaymentsFetch.mockResolvedValueOnce({ id: 'pay_x', status: 'captured', amount: 40000 });
    const mockSingle = vi.fn().mockResolvedValue({
      data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'pending', total_amount: 450 },
      error: null,
    });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockIn = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
    mocks.mockFrom
      .mockReturnValueOnce({ select: vi.fn().mockReturnValue({ eq: mockEqSelect }) })
      .mockReturnValueOnce({ update: mockUpdate });

    const res = await POST(
      createRequest(
        { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_x', order_id: 'rzp_x' } } } },
        'valid-sig'
      )
    );
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith(
      { payment_status: 'requires_refund', razorpay_payment_id: 'pay_x' },
      { count: 'exact' }
    );
  });

  it('returns 500 and retries when the mismatch flag update errors (F20)', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    mocks.mockPaymentsFetch.mockResolvedValueOnce({ id: 'pay_x', status: 'captured', amount: 40000 });
    const mockSingle = vi.fn().mockResolvedValue({ data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'pending', order_status: 'created', total_amount: 450 }, error: null });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });
    const mockIn = vi.fn().mockResolvedValue({ error: { message: 'db down' }, count: 0 });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue(
      Object.assign({ eq: mockEq }, { count: undefined })
    );
    mocks.mockFrom.mockReturnValueOnce({ select: mockSelect }).mockReturnValueOnce({ update: mockUpdate });

    const res = await POST(
      createRequest(
        { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_x', order_id: 'rzp_x' } } } },
        'valid-sig'
      )
    );

    expect(res.status).toBe(500);
  });

  it('P12: acks when the mismatch flag update matches 0 rows (already terminal)', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    mocks.mockPaymentsFetch.mockResolvedValueOnce({ id: 'pay_x', status: 'captured', amount: 40000 });
    const mockSingle = vi.fn().mockResolvedValue({ data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'pending', order_status: 'created', total_amount: 450 }, error: null });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });
    const mockIn = vi.fn().mockResolvedValue({ error: null, count: 0 });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue(
      Object.assign({ eq: mockEq }, { count: undefined })
    );
    mocks.mockFrom.mockReturnValueOnce({ select: mockSelect }).mockReturnValueOnce({ update: mockUpdate });

    const res = await POST(
      createRequest(
        { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_x', order_id: 'rzp_x' } } } },
        'valid-sig'
      )
    );
    expect(res.status).toBe(200);
  });

  const refundLookup = (
    orderData:
      | {
          id: string;
          payment_status: string;
          cancellation_refund_amount?: number;
          restaurant_id?: string | null;
        }
      | null
  ) => {
    const withTenant =
      orderData && !('restaurant_id' in orderData)
        ? { ...orderData, restaurant_id: 'tenant-1' }
        : orderData;
    const mockSingle = vi.fn().mockResolvedValue({
      data: withTenant,
      error: withTenant ? null : { message: 'Not found', code: 'PGRST116' },
    });
    const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
    return { mockSingle, mockEqSelect };
  };

  it('BUG-B — refund.processed closes fully-refunded: provider amount_refunded covers the entitlement', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    const { mockEqSelect } = refundLookup({
      id: 'order-1',
      payment_status: 'refund_processing',
      cancellation_refund_amount: 450,
      restaurant_id: 'tenant-1',
    });
    mocks.mockPaymentsFetch.mockResolvedValueOnce({
      id: 'pay_1',
      status: 'captured',
      amount: 45000,
      amount_refunded: 45000,
    });
    const mockIn = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
    mocks.mockFrom
      .mockReturnValueOnce({ select: vi.fn().mockReturnValue({ eq: mockEqSelect }) })
      .mockReturnValueOnce({ update: mockUpdate });

    const res = await POST(
      createRequest(
        { event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_1', status: 'processed', amount: 45000 } } } },
        'valid-sig'
      )
    );
    expect(res.status).toBe(200);
    expect(mocks.mockPaymentsFetch).toHaveBeenCalledWith('pay_1');
    expect(mockUpdate).toHaveBeenCalledWith(
      { payment_status: 'refunded', refund_status: 'refunded', refunded_amount: 450 },
      { count: 'exact' }
    );
  });

  it('BUG-B — partial refund.processed on requires_refund: stays requires_refund, refunded_amount recorded', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    const { mockEqSelect } = refundLookup({
      id: 'order-1',
      payment_status: 'requires_refund',
      cancellation_refund_amount: 100,
      restaurant_id: 'tenant-1',
    });
    mocks.mockPaymentsFetch.mockResolvedValueOnce({
      id: 'pay_1',
      status: 'captured',
      amount: 24000,
      amount_refunded: 4000,
    });
    const mockIn = vi.fn().mockResolvedValue({ error: null, count: 1 });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
    mocks.mockFrom
      .mockReturnValueOnce({ select: vi.fn().mockReturnValue({ eq: mockEqSelect }) })
      .mockReturnValueOnce({ update: mockUpdate });

    const res = await POST(
      createRequest(
        { event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_2', payment_id: 'pay_1', status: 'processed', amount: 4000 } } } },
        'valid-sig'
      )
    );
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith(
      { payment_status: 'requires_refund', refunded_amount: 40 },
      { count: 'exact' }
    );
  });

  it('BUG-B — refund.processed provider fetch failure returns 500 so Razorpay retries', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    refundLookup({ id: 'order-1', payment_status: 'refund_processing', cancellation_refund_amount: 100 });
    mocks.mockPaymentsFetch.mockRejectedValueOnce(new Error('provider down'));
    mocks.mockFrom.mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ single: vi.fn().mockResolvedValue({ data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'refund_processing', cancellation_refund_amount: 100 }, error: null }) }),
      }),
    });

    const res = await POST(
      createRequest(
        { event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_3', payment_id: 'pay_1', status: 'processed', amount: 4000 } } } },
        'valid-sig'
      )
    );
    expect(res.status).toBe(500);
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });

  it('BUG-B — partial refund.processed on an active (paid) order leaves it untouched', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    refundLookup({ id: 'order-1', payment_status: 'paid', cancellation_refund_amount: 100, restaurant_id: 'tenant-1' });
    mocks.mockPaymentsFetch.mockResolvedValueOnce({
      id: 'pay_1',
      status: 'captured',
      amount: 24000,
      amount_refunded: 4000,
    });
    mocks.mockFrom.mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ single: vi.fn().mockResolvedValue({ data: { id: 'order-1', restaurant_id: 'tenant-1', payment_status: 'paid', cancellation_refund_amount: 100 }, error: null }) }),
      }),
    });

    const res = await POST(
      createRequest(
        { event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_4', payment_id: 'pay_1', status: 'processed', amount: 4000 } } } },
        'valid-sig'
      )
    );
    expect(res.status).toBe(200);
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });

  it('HUNT-015b: refund.failed flags requires_refund (never paid)', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    const { mockEqSelect } = refundLookup({ id: 'order-1', payment_status: 'refund_processing' });
    const mockIn = vi.fn().mockResolvedValue({ error: null });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
    mocks.mockFrom
      .mockReturnValueOnce({ select: vi.fn().mockReturnValue({ eq: mockEqSelect }) })
      .mockReturnValueOnce({ update: mockUpdate });

    const res = await POST(
      createRequest(
        { event: 'refund.failed', payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_1', status: 'failed' } } } },
        'valid-sig'
      )
    );
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith({ payment_status: 'requires_refund' }, { count: 'exact' });
  });

  it('HUNT-015b: refund.created marks refund_processing', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    const { mockEqSelect } = refundLookup({ id: 'order-1', payment_status: 'paid' });
    const mockIn = vi.fn().mockResolvedValue({ error: null });
    const mockEq = vi.fn().mockReturnValue({ in: mockIn });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
    mocks.mockFrom
      .mockReturnValueOnce({ select: vi.fn().mockReturnValue({ eq: mockEqSelect }) })
      .mockReturnValueOnce({ update: mockUpdate });

    const res = await POST(
      createRequest(
        { event: 'refund.created', payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_1', status: 'created' } } } },
        'valid-sig'
      )
    );
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith({ payment_status: 'refund_processing' }, { count: 'exact' });
  });

  it('S4-08: acks an untraceable provider refund without claiming or touching state', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    tenantMocks.lookupWebhookOrder.mockResolvedValueOnce({ kind: 'unknown' });

    const req = {
      text: () =>
        Promise.resolve(
          JSON.stringify({
            event: 'refund.processed',
            payload: {
              refund: { entity: { id: 'rfnd_x', payment_id: 'pay_orphan', status: 'processed' } },
            },
          })
        ),
      headers: new Map([
        ['x-razorpay-signature', 'valid-sig'],
        ['x-razorpay-event-id', 'evt_orphan_refund'],
        ['x-go4bite-tenant', 'spice-garden'],
      ]),
    } as unknown as NextRequest;

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect((await res.json()).ignored).toBe('unknown order');
    expect(mocks.mockFrom).not.toHaveBeenCalled();
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('I-2: retry-after-500: handler failure records failed then reclaim reruns handler to processed', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    let claimCount = 0;
    const finalizeCalls: Array<{ p_event_id: string; p_status: string; p_last_error?: string | null }> = [];

    mocks.mockRpc.mockImplementation(async (name: string, args: unknown) => {
      if (name === 'claim_webhook_event') {
        claimCount += 1;
        return { data: claimCount === 1 ? 'claimed' : 'reclaim', error: null };
      }
      if (name === 'finalize_webhook_event') {
        finalizeCalls.push(args as { p_event_id: string; p_status: string; p_last_error?: string | null });
        return { data: true, error: null };
      }
      return { data: true, error: null };
    });

    mocks.mockFrom.mockReturnValueOnce({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({ data: null, error: { message: 'db failure' } }),
        }),
      }),
    });

    const body = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_test_123', order_id: 'rzp_order_retry_1' } } },
    };

    const firstReq = {
      text: () => Promise.resolve(JSON.stringify(body)),
      headers: new Map([
        ['x-razorpay-signature', 'valid-sig'],
        ['x-razorpay-event-id', 'evt_retry_test'],
      ]),
    } as unknown as NextRequest;

    const firstRes = await POST(firstReq);
    expect(firstRes.status).toBe(500);
    expect(finalizeCalls[0]).toEqual({
      p_restaurant_id: 'tenant-1',
      p_event_id: 'evt_retry_test',
      p_status: 'failed',
      p_last_error: 'handler exited 500',
    });

    setupSelectAndUpdateMocks({ id: 'order-retry-1', payment_status: 'pending', total_amount: 450 } as unknown as { id: string; payment_status: string });

    const secondReq = {
      text: () => Promise.resolve(JSON.stringify(body)),
      headers: new Map([
        ['x-razorpay-signature', 'valid-sig'],
        ['x-razorpay-event-id', 'evt_retry_test'],
      ]),
    } as unknown as NextRequest;

    const secondRes = await POST(secondReq);
    expect(secondRes.status).toBe(200);
    expect(finalizeCalls[1]).toEqual({
      p_restaurant_id: 'tenant-1',
      p_event_id: 'evt_retry_test',
      p_status: 'processed',
      p_last_error: null,
    });
  });

  it('I-2: duplicate ack only when status is processed (handler never runs)', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    mocks.mockRpc.mockImplementation(async (name: string) => {
      if (name === 'claim_webhook_event') return { data: 'duplicate', error: null };
      return { data: true, error: null };
    });

    const body = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_dup_1', order_id: 'rzp_order_dup_1' } } },
    };

    const req = {
      text: () => Promise.resolve(JSON.stringify(body)),
      headers: new Map([
        ['x-razorpay-signature', 'valid-sig'],
        ['x-razorpay-event-id', 'evt_dup_test'],
      ]),
    } as unknown as NextRequest;

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ received: true, duplicate: true });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('I-2: in_flight returns 503 so provider retries later (handler never runs)', async () => {
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    mocks.mockRpc.mockImplementation(async (name: string) => {
      if (name === 'claim_webhook_event') return { data: 'in_flight', error: null };
      return { data: true, error: null };
    });

    const body = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_inflight_1', order_id: 'rzp_order_inflight_1' } } },
    };

    const req = {
      text: () => Promise.resolve(JSON.stringify(body)),
      headers: new Map([
        ['x-razorpay-signature', 'valid-sig'],
        ['x-razorpay-event-id', 'evt_inflight_test'],
      ]),
    } as unknown as NextRequest;

    const res = await POST(req);
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json).toEqual({ received: true, duplicate: true, in_flight: true });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });
});
