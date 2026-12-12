import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ownerUnableToFulfil } from '@/app/actions/ownerActions';
import { UNABLE_TO_FULFIL_REASONS } from '@/lib/orderBell';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  verifyAdminSession: vi.fn(),
  requireTenant: vi.fn(),
  executeRefund: vi.fn(),
  closePickupCode: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: mocks.verifyAdminSession }));

vi.mock('@/lib/tenant', () => ({
  TenantResolutionError: class TenantResolutionError extends Error {},
  requireTenant: mocks.requireTenant,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from },
}));

vi.mock('@/lib/validation', () => ({
  isValidUUID: (s: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s),
  getRestoCoordinates: () => ({ lat: 24.79, lng: 79.35 }),
}));

vi.mock('@/lib/refundExecution', () => ({
  executeRefund: mocks.executeRefund,
}));

vi.mock('@/lib/pickupCode', () => ({
  mintPickupCode: vi.fn(async () => ({ success: true, data: { code: '1234' } })),
  closePickupCode: mocks.closePickupCode,
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

type Result = { data: unknown; error: unknown };

function makeChain(result: Result) {
  const q = {
    select: vi.fn(() => q),
    eq: vi.fn(() => q),
    is: vi.fn(() => q),
    in: vi.fn(() => q),
    neq: vi.fn(() => q),
    order: vi.fn(() => q),
    single: vi.fn(async () => result),
    maybeSingle: vi.fn(async () => result),
  };
  return q;
}

function makeUpdateChain(onUpdate: (payload: Record<string, unknown>) => void, result: Result) {
  const q = {
    update: vi.fn((payload: Record<string, unknown>) => {
      onUpdate(payload);
      return q;
    }),
    eq: vi.fn(() => q),
    is: vi.fn(() => q),
    select: vi.fn(() => q),
    single: vi.fn(async () => result),
    maybeSingle: vi.fn(async () => result),
  };
  return q;
}

const baseOrder = {
  id: ORDER_ID,
  restaurant_id: 'tenant-1',
  order_status: 'preparing',
  rider_id: null,
  payment_method: 'online',
  payment_status: 'paid',
  total_amount: 450,
  refunded_amount: 0,
};

function program(order: Result, updated: Result = { data: { id: ORDER_ID }, error: null }) {
  const payloads: Record<string, unknown>[] = [];
  const fetchChain = makeChain(order);
  const updateChain = makeUpdateChain((p) => payloads.push(p), updated);
  mocks.from.mockReturnValueOnce(fetchChain).mockReturnValueOnce(updateChain);
  return { payloads, fetchChain, updateChain };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  mocks.requireTenant.mockResolvedValue({
    id: 'tenant-1',
    slug: 'demo',
    name: 'Demo',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  });
  mocks.executeRefund.mockResolvedValue({ success: true });
  mocks.closePickupCode.mockResolvedValue(undefined);
});

describe('ownerUnableToFulfil — audited post-accept exit (S1-06 / S2-08)', () => {
  it('requires a reason from the short list', async () => {
    const missing = await ownerUnableToFulfil(ORDER_ID, '');
    expect(missing.success).toBe(false);
    expect(missing.error).toMatch(/reason/i);

    const invalid = await ownerUnableToFulfil(ORDER_ID, 'because I felt like it');
    expect(invalid.success).toBe(false);
    expect(invalid.error).toMatch(/reason/i);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('refuses before Accept — Reject is the bell exit', async () => {
    program({ data: { ...baseOrder, order_status: 'confirmed' }, error: null });
    const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[0]);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/after accept/i);
  });

  it('allows UTF with an assigned rider and records the delivery fee as the settlement line', async () => {
    const reason = UNABLE_TO_FULFIL_REASONS[0];
    const { payloads, updateChain } = program({
      data: {
        ...baseOrder,
        order_status: 'preparing',
        rider_id: 'rider-1',
        delivery_fee: 40,
        rider_earning: 40,
      },
      error: null,
    });

    const res = await ownerUnableToFulfil(ORDER_ID, reason);

    expect(res.success).toBe(true);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      order_status: 'cancelled',
      cancelled_by: 'owner',
      cancel_reason: `unable_to_fulfil: ${reason}`,
      delivered_at: null,
      // Rider assigned, not dispatched => stage 2.
      cancellation_stage: 2,
      cancellation_fee_amount: 0,
      cancellation_refund_amount: 450,
      rider_earning: 40,
      utf_at: expect.any(String),
      utf_by: 'owner',
      utf_reason: reason,
      payment_status: 'requires_refund',
    });
    // Guarded on the validated status and the same rider.
    expect(updateChain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
    expect(updateChain.eq).toHaveBeenCalledWith('order_status', 'preparing');
    expect(updateChain.eq).toHaveBeenCalledWith('rider_id', 'rider-1');
    expect(updateChain.is).not.toHaveBeenCalledWith('rider_id', null);
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450);
    expect(mocks.closePickupCode).toHaveBeenCalledWith(ORDER_ID, 'cancelled', 'owner');
    // Never creates a return obligation: the food never left the restaurant.
    expect(mocks.from.mock.calls.map((call) => call[0])).toEqual(['orders', 'orders']);
  });

  it('pays the stored delivery fee, not a stale accept earning', async () => {
    const { payloads } = program({
      data: {
        ...baseOrder,
        order_status: 'ready',
        rider_id: 'rider-1',
        delivery_fee: 45,
        rider_earning: 5,
      },
      error: null,
    });

    const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[1]);

    expect(res.success).toBe(true);
    expect(payloads[0]).toMatchObject({ cancellation_stage: 2, rider_earning: 45 });
  });

  it('falls back to the stored earning for a legacy order without a delivery fee', async () => {
    const { payloads } = program({
      data: {
        ...baseOrder,
        order_status: 'preparing',
        rider_id: 'rider-1',
        delivery_fee: null,
        rider_earning: 35,
      },
      error: null,
    });

    const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[0]);

    expect(res.success).toBe(true);
    expect(payloads[0]).toMatchObject({ cancellation_stage: 2, rider_earning: 35 });
  });

  it('refuses after dispatch', async () => {
    for (const order_status of ['out_for_delivery', 'delivered']) {
      vi.resetAllMocks();
      mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
      mocks.requireTenant.mockResolvedValue({
        id: 'tenant-1',
        slug: 'demo',
        name: 'Demo',
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      });
      program({ data: { ...baseOrder, order_status, rider_id: 'rider-1' }, error: null });

      const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[0]);
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/dispatch|only available/i);
      // Only the tenant-scoped read ran; no write and no refund.
      expect(mocks.from).toHaveBeenCalledTimes(1);
      expect(mocks.executeRefund).not.toHaveBeenCalled();
    }
  });

  it("reports another tenant's order as not found", async () => {
    program({ data: null, error: { message: 'not found' } });
    const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[0]);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Order not found');
    const chain = mocks.from.mock.results[0].value;
    expect(chain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
  });

  it('cancels a released preparing order with audit fields and a full refund', async () => {
    const reason = UNABLE_TO_FULFIL_REASONS[0];
    const { payloads, updateChain } = program({ data: baseOrder, error: null });

    const res = await ownerUnableToFulfil(ORDER_ID, reason);

    expect(res.success).toBe(true);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      order_status: 'cancelled',
      cancelled_by: 'owner',
      cancel_reason: `unable_to_fulfil: ${reason}`,
      delivered_at: null,
      cancellation_stage: 1,
      cancellation_fee_amount: 0,
      cancellation_refund_amount: 450,
      utf_at: expect.any(String),
      utf_by: 'owner',
      utf_reason: reason,
      payment_status: 'requires_refund',
    });
    expect(updateChain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
    expect(updateChain.eq).toHaveBeenCalledWith('order_status', 'preparing');
    expect(updateChain.is).toHaveBeenCalledWith('rider_id', null);
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450);
    expect(mocks.closePickupCode).toHaveBeenCalledWith(ORDER_ID, 'cancelled', 'owner');
  });

  it('passes the lifetime entitlement so a prior partial refund is subtracted once', async () => {
    const { payloads } = program({
      data: { ...baseOrder, order_status: 'ready', total_amount: 450, refunded_amount: 100 },
      error: null,
    });

    const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[1]);

    expect(res.success).toBe(true);
    // executeRefund subtracts the provider's amount_refunded once; passing the
    // residual here would subtract the same 100 twice.
    expect(payloads[0]).toMatchObject({ cancellation_refund_amount: 450 });
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450);
  });

  it('cancels a COD order with nothing to refund', async () => {
    const { payloads } = program({
      data: { ...baseOrder, payment_method: 'cod', payment_status: 'pending' },
      error: null,
    });

    const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[0]);

    expect(res.success).toBe(true);
    expect(payloads[0]).toMatchObject({
      order_status: 'cancelled',
      cancellation_refund_amount: 0,
      cancellation_fee_amount: 0,
    });
    expect(payloads[0]).not.toHaveProperty('payment_status');
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('reports a concurrent state change without claiming success', async () => {
    program({ data: baseOrder, error: null }, { data: null, error: null });

    const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[0]);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/state changed/i);
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('refuses a combined batch instead of stranding the sibling', async () => {
    program({ data: { ...baseOrder, order_status: 'ready', rider_id: 'rider-1', batch_id: 'batch-1' }, error: null });
    const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[0]);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/batch/i);
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('maps a zero-row PGRST116 update to the state-changed message', async () => {
    program(
      { data: { ...baseOrder, rider_id: 'rider-1', delivery_fee: 40 }, error: null },
      { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } },
    );

    const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[0]);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Order state changed — refresh and try again');
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('refuses a concurrent rider change without paying the rider or refunding', async () => {
    const { updateChain } = program(
      { data: { ...baseOrder, rider_id: 'rider-1', delivery_fee: 40 }, error: null },
      { data: null, error: null },
    );

    const res = await ownerUnableToFulfil(ORDER_ID, UNABLE_TO_FULFIL_REASONS[0]);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/state changed/i);
    expect(updateChain.eq).toHaveBeenCalledWith('rider_id', 'rider-1');
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });
});
