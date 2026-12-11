import { describe, it, expect, vi, beforeEach } from 'vitest';
import { acceptOrder, ownerRejectOrder } from '@/app/actions/ownerActions';
import { REJECTION_REASONS } from '@/lib/orderBell';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  verifyAdminSession: vi.fn(),
  requireTenant: vi.fn(),
  executeRefund: vi.fn(),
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
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const NOW = Date.now();
const iso = (offsetSeconds: number) => new Date(NOW + offsetSeconds * 1000).toISOString();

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
    select: vi.fn(() => q),
    single: vi.fn(async () => result),
    maybeSingle: vi.fn(async () => result),
  };
  return q;
}

const baseOrder = {
  id: ORDER_ID,
  restaurant_id: 'tenant-1',
  order_status: 'confirmed',
  payment_method: 'cod',
  payment_status: 'pending',
  paid_at: null,
  total_amount: 450,
  lat: 24.81,
  lng: 79.36,
  distance_km: 2.9,
  duration_seconds: 480,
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
});

describe('acceptOrder — bell timing and tenant boundary (S1-04)', () => {
  it('refuses Accept inside the 30-second release window', async () => {
    program({ data: { ...baseOrder, created_at: iso(-5) }, error: null });
    const res = await acceptOrder(ORDER_ID);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/release window/i);
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });

  it('refuses Accept after the five-minute bell', async () => {
    program({ data: { ...baseOrder, created_at: iso(-6 * 60) }, error: null });
    const res = await acceptOrder(ORDER_ID);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/accept window has closed/i);
  });

  it("reports another tenant's order as not found", async () => {
    program({ data: null, error: { message: 'not found' } });
    const res = await acceptOrder(ORDER_ID);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Order not found');
    const chain = mocks.from.mock.results[0].value;
    expect(chain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
  });

  it('accepts a released order', async () => {
    // acceptOrder: fetch order, read restaurant_settings, update order.
    mocks.from
      .mockReturnValueOnce(makeChain({ data: { ...baseOrder, created_at: iso(-60) }, error: null }))
      .mockReturnValueOnce(makeChain({ data: { prep_time_minutes: 20 }, error: null }))
      .mockReturnValueOnce(
        makeUpdateChain(() => {}, { data: { id: ORDER_ID }, error: null })
      );
    const res = await acceptOrder(ORDER_ID);
    expect(res.success).toBe(true);
  });
});

describe('ownerRejectOrder — bell action (S1-04)', () => {
  it('requires a reason from the short list', async () => {
    const missing = await ownerRejectOrder(ORDER_ID, '');
    expect(missing.success).toBe(false);
    expect(missing.error).toMatch(/reason/i);

    const invalid = await ownerRejectOrder(ORDER_ID, 'because I said so');
    expect(invalid.success).toBe(false);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('refuses Reject inside the release window', async () => {
    program({ data: { ...baseOrder, created_at: iso(-5) }, error: null });
    const res = await ownerRejectOrder(ORDER_ID, REJECTION_REASONS[0]);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/release window/i);
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });

  it('refuses Reject after the bell', async () => {
    program({ data: { ...baseOrder, created_at: iso(-6 * 60) }, error: null });
    const res = await ownerRejectOrder(ORDER_ID, REJECTION_REASONS[0]);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/accept window has closed/i);
  });

  it("reports another tenant's order as not found", async () => {
    program({ data: null, error: { message: 'not found' } });
    const res = await ownerRejectOrder(ORDER_ID, REJECTION_REASONS[0]);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Order not found');
  });

  it('rejects a released COD order with no refund and owner attribution', async () => {
    const { payloads, updateChain } = program({
      data: { ...baseOrder, created_at: iso(-60) },
      error: null,
    });

    const res = await ownerRejectOrder(ORDER_ID, REJECTION_REASONS[0]);

    expect(res.success).toBe(true);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      order_status: 'cancelled',
      cancelled_by: 'owner',
      cancel_reason: REJECTION_REASONS[0],
      cancellation_stage: 0,
      cancellation_fee_amount: 0,
      cancellation_refund_amount: 0,
    });
    expect(payloads[0]).not.toHaveProperty('payment_status');
    expect(mocks.executeRefund).not.toHaveBeenCalled();
    expect(updateChain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
    expect(updateChain.eq).toHaveBeenCalledWith('order_status', 'confirmed');
  });

  it('rejects a released paid online order with a full refund', async () => {
    const { payloads } = program({
      data: {
        ...baseOrder,
        payment_method: 'online',
        payment_status: 'paid',
        paid_at: iso(-60),
        created_at: iso(-600),
      },
      error: null,
    });

    const res = await ownerRejectOrder(ORDER_ID, REJECTION_REASONS[1]);

    expect(res.success).toBe(true);
    expect(payloads[0]).toMatchObject({
      payment_status: 'requires_refund',
      cancellation_refund_amount: 450,
      cancellation_fee_amount: 0,
    });
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450);
  });

  it('reject after a prior partial refund passes the lifetime entitlement, not the residual', async () => {
    const { payloads } = program({
      data: {
        ...baseOrder,
        payment_method: 'online',
        payment_status: 'paid',
        paid_at: iso(-60),
        created_at: iso(-600),
        total_amount: 450,
        refunded_amount: 100,
      },
      error: null,
    });

    const res = await ownerRejectOrder(ORDER_ID, REJECTION_REASONS[1]);

    expect(res.success).toBe(true);
    // executeRefund subtracts the provider residual once; passing 350 here
    // would subtract the same 100 twice.
    expect(payloads[0]).toMatchObject({ cancellation_refund_amount: 450 });
    expect(mocks.executeRefund).toHaveBeenCalledWith(ORDER_ID, 450);
  });

  it('reports a concurrent state change without claiming success', async () => {
    program(
      { data: { ...baseOrder, created_at: iso(-60) }, error: null },
      { data: null, error: null }
    );

    const res = await ownerRejectOrder(ORDER_ID, REJECTION_REASONS[0]);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/state changed/i);
    expect(mocks.executeRefund).not.toHaveBeenCalled();
  });
});
