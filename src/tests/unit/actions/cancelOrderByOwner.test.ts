import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cancelOrderByOwner } from '@/app/actions/ownerActions';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  tenantDb: vi.fn(),
  verifyAdminSession: vi.fn(),
  executeRefund: vi.fn(),
  closePickupCode: vi.fn(),
  dissolveBatchForOrder: vi.fn(),
  isInvalidPrePickupBatch: vi.fn(),
  soloMetricsForInvalidPrePickupBatch: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: mocks.verifyAdminSession }));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: mocks.rpc },
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: mocks.tenantDb,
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

vi.mock('@/lib/batchDissolution', () => ({
  dissolveBatchForOrder: mocks.dissolveBatchForOrder,
  isInvalidPrePickupBatch: mocks.isInvalidPrePickupBatch,
  soloMetricsForInvalidPrePickupBatch: mocks.soloMetricsForInvalidPrePickupBatch,
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const ORDER_ID = '11111111-1111-4111-8111-111111111111';

// Authoritative DB clock used for the release-window gate.
const DB_NOW_ISO = '2027-01-01T00:00:00.000Z';
// 60s before the DB clock → released (30s window; boundary included).
const RELEASED_CREATED = '2026-12-31T23:59:00.000Z';
// 10s before the DB clock → still inside the release window.
const INSIDE_CREATED = '2026-12-31T23:59:50.000Z';
// Exactly at the release boundary (30s before DB now).
const BOUNDARY_CREATED = '2026-12-31T23:59:30.000Z';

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
  created_at: RELEASED_CREATED,
  paid_at: RELEASED_CREATED,
  accepted_at: RELEASED_CREATED,
  razorpay_payment_id: 'pay_test',
};

function program(order: Result, updated: Result = { data: { id: ORDER_ID, payment_status: 'requires_refund' }, error: null }) {
  const payloads: Record<string, unknown>[] = [];
  const fetchChain = makeChain(order);
  const updateChain = makeUpdateChain((p) => payloads.push(p), updated);
  mocks.from.mockReturnValueOnce(fetchChain).mockReturnValueOnce(updateChain);
  return { payloads, fetchChain, updateChain };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin', tenantId: 'tenant-1' } });
  mocks.executeRefund.mockResolvedValue({ success: true });
  mocks.closePickupCode.mockResolvedValue(undefined);
  mocks.rpc.mockResolvedValue({ data: DB_NOW_ISO, error: null });
  mocks.tenantDb.mockImplementation((tenantId: string) => ({
    select: (table: string, columns: string) =>
      mocks.from(table).select(columns).eq('restaurant_id', tenantId),
    update: (table: string, patch: Record<string, unknown>) =>
      mocks.from(table).update(patch).eq('restaurant_id', tenantId),
  }));
});

describe('cancelOrderByOwner — audited post-accept exit (S1-06 / S2-08)', () => {
  it('cancels an accepted online order with a trimmed free-text reason and full refund', async () => {
    const { payloads } = program({ data: baseOrder, error: null }, {
      data: { ...baseOrder, order_status: 'cancelled', payment_status: 'requires_refund' },
      error: null,
    });
    const result = await cancelOrderByOwner(ORDER_ID, '  Oven stopped heating  ');
    expect(result.success).toBe(true);
    expect(payloads[0]).toMatchObject({
      cancel_reason: 'Oven stopped heating',
      utf_reason: 'Oven stopped heating',
      cancellation_fee_amount: 0,
      cancellation_refund_amount: 450,
    });
    expect(mocks.tenantDb).toHaveBeenCalledWith('tenant-1');
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450, 'tenant-1');
  });

  it('rejects invalid UUIDs and reasons outside the trimmed length limits', async () => {
    const missing = await cancelOrderByOwner(ORDER_ID, '');
    expect(missing.success).toBe(false);
    expect(missing.error).toMatch(/reason/i);

    const invalid = await cancelOrderByOwner(ORDER_ID, 'x'.repeat(501));
    expect(invalid.success).toBe(false);
    expect(invalid.error).toMatch(/reason/i);
    expect(await cancelOrderByOwner(ORDER_ID, ' ab ')).toMatchObject({ success: false });
    expect(await cancelOrderByOwner('invalid', 'Out of stock')).toMatchObject({ success: false, error: 'Invalid order ID' });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('refuses a created order — Reject is the bell exit before confirmation', async () => {
    program({ data: { ...baseOrder, order_status: 'created' }, error: null });
    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not been confirmed/i);
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('cancels a released confirmed online order on the database clock', async () => {
    const order = {
      ...baseOrder,
      order_status: 'confirmed',
      paid_at: RELEASED_CREATED,
      created_at: RELEASED_CREATED,
    };
    const { payloads } = program({ data: order, error: null });
    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(res.success).toBe(true);
    expect(payloads[0]).toMatchObject({
      order_status: 'cancelled',
      cancelled_by: 'owner',
      payment_status: 'requires_refund',
    });
    expect(mocks.rpc).toHaveBeenCalledWith('db_now');
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450, 'tenant-1');
  });

  it('treats an online confirmed order as released exactly at the 30s boundary', async () => {
    const order = {
      ...baseOrder,
      order_status: 'confirmed',
      payment_method: 'online',
      paid_at: BOUNDARY_CREATED,
      created_at: INSIDE_CREATED,
    };
    program({ data: order, error: null });
    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(res.success).toBe(true);
  });

  it('refuses a confirmed online order inside the release window even when created_at is older', async () => {
    const order = {
      ...baseOrder,
      order_status: 'confirmed',
      payment_method: 'online',
      paid_at: INSIDE_CREATED,
      created_at: RELEASED_CREATED,
    };
    program({ data: order, error: null });
    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/customer free-cancel window/i);
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('uses created_at as the release anchor for a confirmed COD order', async () => {
    const releasedCod = {
      ...baseOrder,
      order_status: 'confirmed',
      payment_method: 'cod',
      payment_status: 'pending',
      paid_at: null,
      created_at: BOUNDARY_CREATED,
      razorpay_payment_id: null,
    };
    program({ data: releasedCod, error: null });
    expect((await cancelOrderByOwner(ORDER_ID, 'Out of stock')).success).toBe(true);

    vi.resetAllMocks();
    mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin', tenantId: 'tenant-1' } });
    mocks.tenantDb.mockImplementation((tenantId: string) => ({
      select: (table: string, columns: string) =>
        mocks.from(table).select(columns).eq('restaurant_id', tenantId),
      update: (table: string, patch: Record<string, unknown>) =>
        mocks.from(table).update(patch).eq('restaurant_id', tenantId),
    }));
    mocks.rpc.mockResolvedValue({ data: DB_NOW_ISO, error: null });
    program({
      data: { ...releasedCod, created_at: INSIDE_CREATED, paid_at: RELEASED_CREATED },
      error: null,
    });
    const refused = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(refused.success).toBe(false);
    expect(refused.error).toMatch(/customer free-cancel window/i);

    vi.resetAllMocks();
    mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin', tenantId: 'tenant-1' } });
    mocks.tenantDb.mockImplementation((tenantId: string) => ({
      select: (table: string, columns: string) =>
        mocks.from(table).select(columns).eq('restaurant_id', tenantId),
    }));
    program({ data: releasedCod, error: null });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'rpc down' } });
    const failedClosed = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(failedClosed.success).toBe(false);
    expect(failedClosed.error).toMatch(/release window/i);
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('allows preparing, ready, and out_for_delivery rules at the gate', async () => {
    // preparing/ready are always owner-cancellable; out_for_delivery never is.
    program({ data: { ...baseOrder, order_status: 'ready' }, error: null });
    expect((await cancelOrderByOwner(ORDER_ID, 'Out of stock')).success).toBe(true);

    vi.resetAllMocks();
    mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin', tenantId: 'tenant-1' } });
    mocks.executeRefund.mockResolvedValue({ success: true });
    mocks.closePickupCode.mockResolvedValue(undefined);
    mocks.rpc.mockResolvedValue({ data: DB_NOW_ISO, error: null });
    mocks.tenantDb.mockImplementation((tenantId: string) => ({
      select: (table: string, columns: string) =>
        mocks.from(table).select(columns).eq('restaurant_id', tenantId),
      update: (table: string, patch: Record<string, unknown>) =>
        mocks.from(table).update(patch).eq('restaurant_id', tenantId),
    }));
    program({ data: { ...baseOrder, order_status: 'out_for_delivery', rider_id: 'rider-1' }, error: null });
    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/out for delivery/i);
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('audits an assigned rider cancellation at payable stage 2', async () => {
    const reason = 'Out of stock';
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

    const res = await cancelOrderByOwner(ORDER_ID, reason);

    expect(res.success).toBe(true);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      order_status: 'cancelled',
      cancelled_by: 'owner',
      cancel_reason: reason,
      delivered_at: null,
      // Rider assigned, not dispatched => stage 2.
      cancellation_stage: 2,
      cancellation_fee_amount: 0,
      cancellation_refund_amount: 450,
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
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450, 'tenant-1');
    expect(mocks.closePickupCode).toHaveBeenCalledWith(ORDER_ID, 'cancelled', 'owner', 'tenant-1');
    // Never creates a return obligation: the food never left the restaurant.
    expect(mocks.from.mock.calls.map((call) => call[0])).toEqual(['orders', 'orders']);
  });

  it('preserves the rider’s frozen earning and components on a ready order', async () => {
    const earning = { rider_earning: 65, rider_base_pay: 45, rider_return_pay: 15, rider_peak_pay: 5 };
    const order = { ...baseOrder, ...earning, order_status: 'ready', rider_id: 'rider-1', delivery_fee: 40 };
    const { payloads } = program({ data: order, error: null });

    const result = await cancelOrderByOwner(ORDER_ID, 'Oven broke');

    expect(result.success).toBe(true);
    expect(payloads[0]).toMatchObject({ cancellation_stage: 2, utf_at: expect.any(String) });
    expect({ ...order, ...payloads[0] }).toMatchObject(earning);
  });

  it.each(['created', 'out_for_delivery', 'delivered', 'cancelled'])(
    'refuses a %s order',
    async (order_status) => {
      program({ data: { ...baseOrder, order_status }, error: null });

      expect((await cancelOrderByOwner(ORDER_ID, 'Out of stock')).success).toBe(false);
      expect(mocks.from).toHaveBeenCalledTimes(1);
      expect(mocks.executeRefund).not.toHaveBeenCalled();
    },
  );

  it("reports another tenant's order as not found", async () => {
    program({ data: null, error: { message: 'not found' } });
    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(res.success).toBe(false);
    expect(res.error).toBe('Order not found');
    const chain = mocks.from.mock.results[0].value;
    expect(chain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
  });

  it('cancels a released preparing order with audit fields and a full refund', async () => {
    const reason = 'Out of stock';
    const { payloads, updateChain } = program({ data: baseOrder, error: null });

    const res = await cancelOrderByOwner(ORDER_ID, reason);

    expect(res.success).toBe(true);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      order_status: 'cancelled',
      cancelled_by: 'owner',
      cancel_reason: reason,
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
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450, 'tenant-1');
    expect(mocks.closePickupCode).toHaveBeenCalledWith(ORDER_ID, 'cancelled', 'owner', 'tenant-1');
  });

  it('passes the lifetime entitlement so a prior partial refund is subtracted once', async () => {
    const { payloads } = program({
      data: { ...baseOrder, order_status: 'ready', total_amount: 450, refunded_amount: 100 },
      error: null,
    });

    const res = await cancelOrderByOwner(ORDER_ID, 'Oven broke');

    expect(res.success).toBe(true);
    // executeRefund subtracts the provider's amount_refunded once; passing the
    // residual here would subtract the same 100 twice.
    expect(payloads[0]).toMatchObject({ cancellation_refund_amount: 450 });
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450, 'tenant-1');
  });

  it('cancels a COD order with nothing to refund', async () => {
    const { payloads } = program({
      data: { ...baseOrder, payment_method: 'cod', payment_status: 'pending' },
      error: null,
    });

    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');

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

    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/state changed/i);
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('refunds a capture observed only after the cancellation write', async () => {
    const order = { ...baseOrder, payment_status: 'pending', razorpay_payment_id: null };
    const { payloads } = program({ data: order, error: null }, { data: order, error: null });
    const captured = { ...order, order_status: 'cancelled', payment_status: 'paid', razorpay_payment_id: 'pay_late' };
    const fresh = makeChain({ data: captured, error: null });
    const flag = makeUpdateChain((payload) => payloads.push(payload), {
      data: { ...captured, payment_status: 'requires_refund' },
      error: null,
    });
    mocks.from.mockReturnValueOnce(fresh).mockReturnValueOnce(flag);

    expect((await cancelOrderByOwner(ORDER_ID, 'Out of stock')).success).toBe(true);
    expect(payloads[0]).toMatchObject({ cancellation_refund_amount: 450 });
    expect(payloads[1]).toMatchObject({ payment_status: 'requires_refund' });
    expect(fresh.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
    expect(flag.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450, 'tenant-1');
  });

  it('dissolves the cancelled order’s batch in the same restaurant', async () => {
    program({ data: { ...baseOrder, batch_id: 'batch-1' }, error: null }, {
      data: { id: ORDER_ID, batch_id: 'batch-1', payment_status: 'requires_refund' },
      error: null,
    });
    mocks.dissolveBatchForOrder.mockResolvedValue({ success: true });

    expect((await cancelOrderByOwner(ORDER_ID, 'Oven broke')).success).toBe(true);
    expect(mocks.dissolveBatchForOrder).toHaveBeenCalledWith(ORDER_ID, 'batch-1', 'tenant-1');
  });

  it('surfaces a batch cleanup failure while still cancelling and refunding the order', async () => {
    program({ data: { ...baseOrder, batch_id: 'batch-1' }, error: null }, {
      data: { id: ORDER_ID, batch_id: 'batch-1', payment_status: 'requires_refund' },
      error: null,
    });
    mocks.dissolveBatchForOrder.mockResolvedValue({ success: false, error: 'Survivor update failed' });

    const result = await cancelOrderByOwner(ORDER_ID, 'Oven broke');
    expect(result).toMatchObject({
      success: true,
      data: { warnings: [expect.stringMatching(/batch/i)] },
    });
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450, 'tenant-1');
  });

  it('clamps non-finite or negative total_amount to zero refund entitlement', async () => {
    const { payloads } = program({
      data: { ...baseOrder, total_amount: -50 },
      error: null,
    });

    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(res.success).toBe(true);
    expect(payloads[0]).toMatchObject({ cancellation_refund_amount: 0 });
    expect(payloads[0]).not.toHaveProperty('payment_status');
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('maps a zero-row PGRST116 update to the state-changed message', async () => {
    program(
      { data: { ...baseOrder, rider_id: 'rider-1', delivery_fee: 40 }, error: null },
      { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } },
    );

    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(res.success).toBe(false);
    expect(res.error).toBe('Order state changed — refresh and try again');
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });

  it('refuses a concurrent rider change without paying the rider or refunding', async () => {
    const { updateChain } = program(
      { data: { ...baseOrder, rider_id: 'rider-1', delivery_fee: 40 }, error: null },
      { data: null, error: null },
    );

    const res = await cancelOrderByOwner(ORDER_ID, 'Out of stock');
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/state changed/i);
    expect(updateChain.eq).toHaveBeenCalledWith('rider_id', 'rider-1');
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });
});
