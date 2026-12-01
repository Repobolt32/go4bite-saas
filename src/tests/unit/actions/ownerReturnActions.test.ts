import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
const refundMocks = vi.hoisted(() => ({
  executeRefund: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/lib/refundExecution', () => ({
  executeRefund: refundMocks.executeRefund,
  loadRazorpayClient: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: vi.fn(async () => ({ success: true })) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));
vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
  getGoogleMapsRouteMatrixData: vi.fn(),
}));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn() }));
vi.mock('@/lib/razorpay', () => ({ getRazorpayClient: vi.fn() }));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: vi.fn() },
}));

import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';

const ORDER = '22222222-2222-4222-8222-222222222222';
const RIDER = '33333333-3333-4333-8333-333333333333';

function makeOrderReturnsChain(data: unknown, error: unknown = null) {
  return {
    select: () => ({ eq: () => ({ single: async () => ({ data, error }) }) }),
  };
}

function makeOrdersChain(data: unknown, error: unknown = null) {
  return {
    select: () => ({ eq: () => ({ single: async () => ({ data, error }) }) }),
  };
}

function makeRidersSelectChain(data: unknown, error: unknown = null) {
  return {
    select: () => ({ eq: () => ({ single: async () => ({ data, error }) }) }),
  };
}

function makeOrderReturnsUpdateChain(captured: Record<string, unknown>[], error: unknown = null) {
  return {
    update: (payload: Record<string, unknown>) => {
      captured.push(payload);
      return { eq: () => ({ eq: async () => ({ error }) }) };
    },
  };
}

function makeRidersUpdateChain(captured: Record<string, unknown>[], error: unknown = null) {
  return {
    update: (payload: Record<string, unknown>) => {
      captured.push(payload);
      return { eq: async () => ({ error }) };
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  refundMocks.executeRefund.mockResolvedValue({ success: true });
});

describe('confirmFoodReturn (Task 2)', () => {
  it('1. without penalty -> status returned, no penalty, leg intact', async () => {
    const captured: Record<string, unknown>[] = [];
    const retRow = { id: 'ret1', status: 'pending', return_leg_earning: 53, rider_id: RIDER };
    mocks.from.mockReset();
    mocks.from
      .mockReturnValueOnce(makeOrderReturnsChain(retRow) as unknown as ReturnType<typeof mocks.from>)
      .mockReturnValueOnce(makeOrderReturnsUpdateChain(captured) as unknown as ReturnType<typeof mocks.from>);

    const res = await confirmFoodReturn(ORDER, {});

    expect(res.success).toBe(true);
    expect(captured[0]).toEqual(
      expect.objectContaining({ status: 'returned', confirmed_by: 'owner', confirmed_at: expect.any(String) }),
    );
    // no penalty fields when not penalized
    expect(captured[0].penalty_amount).toBeUndefined();
    expect(captured[0].penalty_reason).toBeUndefined();
  });

  it('2. withPenalty without penaltyReason -> error Penalty reason is required', async () => {
    const res = await confirmFoodReturn(ORDER, { withPenalty: true });
    expect(res.success).toBe(false);
    expect(res.error).toBe('Penalty reason is required');
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('2b. withPenalty with short reason -> error Penalty reason is required', async () => {
    const res = await confirmFoodReturn(ORDER, { withPenalty: true, penaltyReason: '  a ' });
    expect(res.success).toBe(false);
    expect(res.error).toBe('Penalty reason is required');
  });

  it('3. with penalty uses cap 590, penalty_amount 590, increments penalty_count', async () => {
    const capturedReturns: Record<string, unknown>[] = [];
    const capturedRiders: Record<string, unknown>[] = [];
    const retRow = { id: 'ret1', status: 'pending', return_leg_earning: 53, rider_id: RIDER };
    const orderRow = { cancellation_refund_amount: 590 };

    mocks.from.mockReset();
    let orderReturnsCalls = 0;
    let ridersCalls = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === 'order_returns') {
        orderReturnsCalls += 1;
        if (orderReturnsCalls === 1) return makeOrderReturnsChain(retRow) as unknown as ReturnType<typeof mocks.from>;
        return makeOrderReturnsUpdateChain(capturedReturns) as unknown as ReturnType<typeof mocks.from>;
      }
      if (table === 'orders') {
        return makeOrdersChain(orderRow) as unknown as ReturnType<typeof mocks.from>;
      }
      if (table === 'riders') {
        ridersCalls += 1;
        // odd calls are select, even calls are update (penalty_count increment is update)
        // But enforce also does select. So pattern: select, update, select
        // We'll detect by call order: 1=select, 2=update, 3=select
        if (ridersCalls === 1) return makeRidersSelectChain({ penalty_count: 0 }) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 2) return makeRidersUpdateChain(capturedRiders) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 3) return makeRidersSelectChain({ penalty_count: 1 }) as unknown as ReturnType<typeof mocks.from>;
        // suspension update if threshold met (not in this test)
        return makeRidersUpdateChain([]) as unknown as ReturnType<typeof mocks.from>;
      }
      return makeOrderReturnsChain(null) as unknown as ReturnType<typeof mocks.from>;
    });

    const res = await confirmFoodReturn(ORDER, { withPenalty: true, penaltyReason: 'Food wasted - rider did not return' });

    expect(res.success).toBe(true);
    expect(capturedReturns[0]).toEqual(
      expect.objectContaining({
        status: 'returned',
        confirmed_by: 'owner',
        penalty_amount: 590,
        penalty_reason: 'Food wasted - rider did not return',
      }),
    );
    expect(capturedRiders[0]).toEqual(expect.objectContaining({ penalty_count: 1 }));
  });

  it('4. penaltyAmount above cap clamped to cap', async () => {
    const capturedReturns: Record<string, unknown>[] = [];
    const capturedRiders: Record<string, unknown>[] = [];
    const retRow = { id: 'ret1', status: 'pending', return_leg_earning: 53, rider_id: RIDER };
    const orderRow = { cancellation_refund_amount: 590 };
    let orderReturnsCalls = 0;
    let ridersCalls = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === 'order_returns') {
        orderReturnsCalls += 1;
        if (orderReturnsCalls === 1) return makeOrderReturnsChain(retRow) as unknown as ReturnType<typeof mocks.from>;
        return makeOrderReturnsUpdateChain(capturedReturns) as unknown as ReturnType<typeof mocks.from>;
      }
      if (table === 'orders') return makeOrdersChain(orderRow) as unknown as ReturnType<typeof mocks.from>;
      if (table === 'riders') {
        ridersCalls += 1;
        if (ridersCalls === 1) return makeRidersSelectChain({ penalty_count: 0 }) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 2) return makeRidersUpdateChain(capturedRiders) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 3) return makeRidersSelectChain({ penalty_count: 1 }) as unknown as ReturnType<typeof mocks.from>;
        return makeRidersUpdateChain([]) as unknown as ReturnType<typeof mocks.from>;
      }
      return makeOrderReturnsChain(null) as unknown as ReturnType<typeof mocks.from>;
    });

    const res = await confirmFoodReturn(ORDER, { withPenalty: true, penaltyReason: 'Wasted', penaltyAmount: 9999 });

    expect(res.success).toBe(true);
    expect(capturedReturns[0].penalty_amount).toBe(590);
  });

  it('8. suspension on 3rd penalty deactivates rider', async () => {
    const capturedReturns: Record<string, unknown>[] = [];
    const capturedRiders: Record<string, unknown>[] = [];
    const retRow = { id: 'ret1', status: 'pending', return_leg_earning: 53, rider_id: RIDER };
    const orderRow = { cancellation_refund_amount: 590 };
    let orderReturnsCalls = 0;
    let ridersCalls = 0;
    const suspensionCaptured: Record<string, unknown>[] = [];
    mocks.from.mockImplementation((table: string) => {
      if (table === 'order_returns') {
        orderReturnsCalls += 1;
        if (orderReturnsCalls === 1) return makeOrderReturnsChain(retRow) as unknown as ReturnType<typeof mocks.from>;
        return makeOrderReturnsUpdateChain(capturedReturns) as unknown as ReturnType<typeof mocks.from>;
      }
      if (table === 'orders') return makeOrdersChain(orderRow) as unknown as ReturnType<typeof mocks.from>;
      if (table === 'riders') {
        ridersCalls += 1;
        if (ridersCalls === 1) return makeRidersSelectChain({ penalty_count: 2 }) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 2) return makeRidersUpdateChain(capturedRiders) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 3) return makeRidersSelectChain({ penalty_count: 3 }) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 4) return makeRidersUpdateChain(suspensionCaptured) as unknown as ReturnType<typeof mocks.from>;
        return makeRidersSelectChain({ penalty_count: 3 }) as unknown as ReturnType<typeof mocks.from>;
      }
      return makeOrderReturnsChain(null) as unknown as ReturnType<typeof mocks.from>;
    });

    const res = await confirmFoodReturn(ORDER, { withPenalty: true, penaltyReason: 'Third strike' });

    expect(res.success).toBe(true);
    expect(capturedRiders[0]).toEqual(expect.objectContaining({ penalty_count: 3 }));
    expect(suspensionCaptured[0]).toEqual(expect.objectContaining({ is_active: false, is_online: false }));
  });

  it('9. idempotency: already-resolved return returns success true unchanged', async () => {
    mocks.from.mockReturnValueOnce(
      makeOrderReturnsChain({ id: 'ret1', status: 'returned', return_leg_earning: 53, rider_id: RIDER }) as unknown as ReturnType<typeof mocks.from>,
    );

    const res = await confirmFoodReturn(ORDER, {});
    expect(res.success).toBe(true);
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });
});

describe('forceCloseReturn (Task 2)', () => {
  it('5. before 20 min -> error', async () => {
    mocks.from.mockReturnValueOnce(
      makeOrderReturnsChain({ id: 'ret1', status: 'pending', created_at: new Date().toISOString(), return_leg_earning: 53, rider_id: RIDER }) as unknown as ReturnType<typeof mocks.from>,
    );
    const res = await forceCloseReturn(ORDER, { reason: 'No handback' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(new RegExp(`force-close after.*${RETURN_FORCE_CLOSE_MINUTES}`, 'i'));
  });

  it('6. after 20 min without reason -> error Reason is required', async () => {
    const oldIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    mocks.from.mockReturnValueOnce(
      makeOrderReturnsChain({ id: 'ret1', status: 'pending', created_at: oldIso, return_leg_earning: 53, rider_id: RIDER }) as unknown as ReturnType<typeof mocks.from>,
    );
    const res = await forceCloseReturn(ORDER, {});
    expect(res.success).toBe(false);
    expect(res.error).toBe('Reason is required to force-close');
  });

  it('6b. after 20 min with short reason -> error', async () => {
    const oldIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    mocks.from.mockReturnValueOnce(
      makeOrderReturnsChain({ id: 'ret1', status: 'pending', created_at: oldIso, return_leg_earning: 53, rider_id: RIDER }) as unknown as ReturnType<typeof mocks.from>,
    );
    const res = await forceCloseReturn(ORDER, { reason: 'ab' });
    expect(res.success).toBe(false);
    expect(res.error).toBe('Reason is required to force-close');
  });

  it('7. after 20 min with reason + evidenceUrl -> force_closed, penalty 0, evidence stored', async () => {
    const capturedReturns: Record<string, unknown>[] = [];
    const capturedRiders: Record<string, unknown>[] = [];
    const oldIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    let orderReturnsCalls = 0;
    let ridersCalls = 0;
    mocks.from.mockReset();
    mocks.from.mockImplementation((table: string) => {
      if (table === 'order_returns') {
        orderReturnsCalls += 1;
        if (orderReturnsCalls === 1)
          return makeOrderReturnsChain({ id: 'ret1', status: 'pending', created_at: oldIso, return_leg_earning: 53, rider_id: RIDER }) as unknown as ReturnType<typeof mocks.from>;
        return makeOrderReturnsUpdateChain(capturedReturns) as unknown as ReturnType<typeof mocks.from>;
      }
      if (table === 'riders') {
        ridersCalls += 1;
        if (ridersCalls === 1) return makeRidersSelectChain({ penalty_count: 0 }) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 2) return makeRidersUpdateChain(capturedRiders) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 3) return makeRidersSelectChain({ penalty_count: 1 }) as unknown as ReturnType<typeof mocks.from>;
        return makeRidersUpdateChain([]) as unknown as ReturnType<typeof mocks.from>;
      }
      return makeOrderReturnsChain(null) as unknown as ReturnType<typeof mocks.from>;
    });

    const res = await forceCloseReturn(ORDER, { reason: 'Rider never came', evidenceUrl: 'https://example.com/photo.jpg' });

    expect(res.success).toBe(true);
    expect(capturedReturns[0]).toEqual(
      expect.objectContaining({
        status: 'force_closed',
        confirmed_by: 'owner_force',
        confirmed_at: expect.any(String),
        force_closed_at: expect.any(String),
        force_close_reason: 'Rider never came',
        evidence_url: 'https://example.com/photo.jpg',
        penalty_amount: 0,
        penalty_reason: null,
      }),
    );
    expect(capturedRiders[0]).toEqual(expect.objectContaining({ penalty_count: 1 }));
  });

  it('7b. deductFoodCost true -> penalty_amount equals cancellation_refund_amount', async () => {
    const capturedReturns: Record<string, unknown>[] = [];
    const capturedRiders: Record<string, unknown>[] = [];
    const oldIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const orderRow = { cancellation_refund_amount: 590 };
    let orderReturnsCalls = 0;
    let ridersCalls = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === 'order_returns') {
        orderReturnsCalls += 1;
        if (orderReturnsCalls === 1)
          return makeOrderReturnsChain({ id: 'ret1', status: 'pending', created_at: oldIso, return_leg_earning: 53, rider_id: RIDER }) as unknown as ReturnType<typeof mocks.from>;
        return makeOrderReturnsUpdateChain(capturedReturns) as unknown as ReturnType<typeof mocks.from>;
      }
      if (table === 'orders') {
        return makeOrdersChain(orderRow) as unknown as ReturnType<typeof mocks.from>;
      }
      if (table === 'riders') {
        ridersCalls += 1;
        if (ridersCalls === 1) return makeRidersSelectChain({ penalty_count: 0 }) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 2) return makeRidersUpdateChain(capturedRiders) as unknown as ReturnType<typeof mocks.from>;
        if (ridersCalls === 3) return makeRidersSelectChain({ penalty_count: 1 }) as unknown as ReturnType<typeof mocks.from>;
        return makeRidersUpdateChain([]) as unknown as ReturnType<typeof mocks.from>;
      }
      return makeOrderReturnsChain(null) as unknown as ReturnType<typeof mocks.from>;
    });

    const res = await forceCloseReturn(ORDER, { reason: 'Food wasted', deductFoodCost: true });

    expect(res.success).toBe(true);
    expect(capturedReturns[0].penalty_amount).toBe(590);
    expect(capturedReturns[0].penalty_reason).toBe('Force-closed without handback: Food wasted');
  });

  it('9b. idempotency: already force_closed returns success true', async () => {
    const oldIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    mocks.from.mockReturnValueOnce(
      makeOrderReturnsChain({ id: 'ret1', status: 'force_closed', created_at: oldIso, return_leg_earning: 53, rider_id: RIDER }) as unknown as ReturnType<typeof mocks.from>,
    );
    const res = await forceCloseReturn(ORDER, { reason: 'Any reason here' });
    expect(res.success).toBe(true);
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });
});
