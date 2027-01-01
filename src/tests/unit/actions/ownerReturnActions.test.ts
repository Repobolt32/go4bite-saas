import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
const refundMocks = vi.hoisted(() => ({
  executeRefund: vi.fn().mockResolvedValue({ success: true }),
}));
const tenantMocks = vi.hoisted(() => ({
  requestTenant: { kind: 'path', tenant: { id: 'tenant-a', slug: 'a' } } as unknown,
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
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
  getGoogleMapsRouteMatrixData: vi.fn(),
}));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn() }));
vi.mock('@/lib/razorpay', () => ({ getRazorpayClient: vi.fn() }));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: vi.fn() },
}));
vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: vi.fn(async () => tenantMocks.requestTenant),
  resolveOrderTenant: vi.fn(async () => null),
}));

import { confirmFoodReturn, fileReturnPenalty, forceCloseReturn } from '@/app/actions/ownerActions';
import { RETURN_FORCE_CLOSE_MINUTES, RETURN_PENALTY_WINDOW_DAYS } from '@/lib/cancellation';
import { computeSettlementBreakdown } from '@/lib/riderPayout';

const ORDER = '22222222-2222-4222-8222-222222222222';
const RIDER = '33333333-3333-4333-8333-333333333333';
const TENANT_A = 'tenant-a';
const PATH_A = { kind: 'path', tenant: { id: TENANT_A, slug: 'a' } };
const PATH_B = { kind: 'path', tenant: { id: 'tenant-b', slug: 'b' } };

type QueryResult = { data?: unknown; error?: unknown };

interface RecordedQuery {
  calls: Array<[string, unknown[]]>;
}

function makeQuery(result: QueryResult): RecordedQuery {
  const calls: Array<[string, unknown[]]> = [];
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in', 'is', 'not', 'lt', 'gte', 'limit', 'order']) {
    q[method] = vi.fn((...args: unknown[]) => {
      calls.push([method, args]);
      return q;
    });
  }
  q.update = vi.fn((patch: Record<string, unknown>) => {
    calls.push(['update', [patch]]);
    return q;
  });
  q.maybeSingle = vi.fn(async () => result);
  q.single = vi.fn(async () => result);
  (q as { then: (resolve: (value: QueryResult) => void) => void }).then = (resolve) => resolve(result);
  Object.defineProperty(q, 'calls', { value: calls });
  return q as unknown as RecordedQuery;
}

/** Program `from(table)` to hand back the next scripted query for that table. */
function programDb(script: Record<string, QueryResult[]>): RecordedQuery[] {
  const queues: Record<string, QueryResult[]> = Object.fromEntries(
    Object.entries(script).map(([table, results]) => [table, [...results]]),
  );
  const captured: RecordedQuery[] = [];
  mocks.from.mockImplementation((table: string) => {
    const queue = queues[table];
    const result = queue?.shift() ?? { data: null, error: null };
    const q = makeQuery(result);
    captured.push(q);
    return q;
  });
  return captured;
}

function eqArgs(query: RecordedQuery, column: string): unknown[][] {
  return query.calls.filter(([m, args]) => m === 'eq' && args[0] === column).map(([, args]) => args);
}

function updatePatch(query: RecordedQuery): Record<string, unknown> | undefined {
  const update = query.calls.find(([m]) => m === 'update');
  return update?.[1][0] as Record<string, unknown> | undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  refundMocks.executeRefund.mockResolvedValue({ success: true });
  tenantMocks.requestTenant = PATH_A;
});

describe('confirmFoodReturn (S2-07)', () => {
  it('asserts the parent-order tenant and resolves without a penalty', async () => {
    const captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
            handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 0,
            restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
    });

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(true);
    const returnsRead = captured[1];
    expect(eqArgs(returnsRead, 'order_id')).toContainEqual(['order_id', ORDER]);
    expect(eqArgs(returnsRead, 'restaurant_id')).toContainEqual(['restaurant_id', TENANT_A]);

    const patch = updatePatch(captured[2]);
    expect(patch).toEqual(expect.objectContaining({ status: 'returned', confirmed_by: 'owner' }));
    expect(patch?.penalty_amount).toBeUndefined();
    expect(patch?.penalty_reason).toBeUndefined();
    expect(eqArgs(captured[2], 'restaurant_id')).toContainEqual(['restaurant_id', TENANT_A]);
    expect(refundMocks.executeRefund).toHaveBeenCalledWith(ORDER);
  });

  it('refuses a cross-tenant order without reading or writing a return', async () => {
    tenantMocks.requestTenant = PATH_B;
    const captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [{ data: null, error: null }],
    });

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Order not found');
    expect(captured).toHaveLength(1);
    expect(mocks.from).toHaveBeenCalledWith('orders');
    expect(mocks.from).not.toHaveBeenCalledWith('order_returns');
    expect(refundMocks.executeRefund).not.toHaveBeenCalled();
  });

  it('is idempotent for an already-resolved return', async () => {
    const captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [{
        data: {
          id: 'ret1', status: 'returned', created_at: new Date().toISOString(),
          handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 0,
          restaurant_id: TENANT_A,
        },
        error: null,
      }],
    });

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(true);
    expect(captured).toHaveLength(2);
    expect(refundMocks.executeRefund).not.toHaveBeenCalled();
  });

  it('requires a penalty reason before touching the database', async () => {
    const captured = programDb({});
    const res = await confirmFoodReturn(ORDER, { withPenalty: true, penaltyReason: 'no' });
    expect(res).toEqual({ success: false, error: 'Penalty reason is required' });
    expect(captured).toHaveLength(0);
  });

  it('records a 100% capped penalty and increments the rider penalty counter', async () => {
    const captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
            handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 0,
            restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
      riders: [
        { data: { penalty_count: 0 }, error: null },
        { data: null, error: null },
        { data: { penalty_count: 1 }, error: null },
      ],
    });

    const res = await confirmFoodReturn(ORDER, {
      withPenalty: true,
      penaltyReason: '  Rider damaged the packaging  ',
    });

    expect(res.success).toBe(true);
    const patch = updatePatch(captured[2]);
    expect(patch).toEqual(expect.objectContaining({
      status: 'returned',
      confirmed_by: 'owner',
      penalty_amount: 590,
      penalty_reason: 'Rider damaged the packaging',
      penalty_applied_at: null,
      penalty_applied_settlement_id: null,
    }));
    const riderUpdate = captured[4];
    expect(updatePatch(riderUpdate)).toEqual({ penalty_count: 1 });
    expect(eqArgs(riderUpdate, 'id')).toContainEqual(['id', RIDER]);
    expect(refundMocks.executeRefund).toHaveBeenCalledWith(ORDER);
  });

  it('honors a custom penalty amount capped at the order refund entitlement', async () => {
    const captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
            handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 0,
            restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
      riders: [
        { data: { penalty_count: 0 }, error: null },
        { data: null, error: null },
        { data: { penalty_count: 1 }, error: null },
      ],
    });

    const res = await confirmFoodReturn(ORDER, {
      withPenalty: true,
      penaltyReason: 'Partial damage',
      penaltyAmount: 999,
    });

    expect(res.success).toBe(true);
    expect(updatePatch(captured[2])?.penalty_amount).toBe(590);
  });

  it('refuses a penalty when the order has no refundable entitlement or an invalid amount', async () => {
    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 0 }, error: null }],
      order_returns: [{
        data: {
          id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
          handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 0,
          restaurant_id: TENANT_A,
        },
        error: null,
      }],
    });
    expect(await confirmFoodReturn(ORDER, { withPenalty: true, penaltyReason: 'Damage' })).toEqual({
      success: false,
      error: 'No penalty possible on this order',
    });

    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 500 }, error: null }],
      order_returns: [{
        data: {
          id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
          handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 0,
          restaurant_id: TENANT_A,
        },
        error: null,
      }],
    });
    expect(await confirmFoodReturn(ORDER, { withPenalty: true, penaltyReason: 'Damage', penaltyAmount: 0 })).toEqual({
      success: false,
      error: 'Enter a penalty amount between ₹1 and ₹500',
    });
  });

  it('rejects fractional custom penalty amounts', async () => {
    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 500 }, error: null }],
      order_returns: [{
        data: {
          id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
          handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 0,
          restaurant_id: TENANT_A,
        },
        error: null,
      }],
    });
    expect(await confirmFoodReturn(ORDER, { withPenalty: true, penaltyReason: 'Damage', penaltyAmount: 0.5 })).toEqual({
      success: false,
      error: 'Enter a penalty amount between ₹1 and ₹500',
    });
  });

  it('rejects malformed options objects instead of throwing', async () => {
    const captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
            handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 0,
            restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
    });

    const res = await confirmFoodReturn(
      ORDER,
      null as unknown as Parameters<typeof confirmFoodReturn>[1],
    );
    expect(res.success).toBe(true);
    const patch = updatePatch(captured[2]);
    expect(patch?.penalty_amount).toBeUndefined();
  });

  it('returns a warning when the deferred refund fails after recording the return', async () => {
    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
            handed_back_at: new Date().toISOString(), rider_id: null, penalty_amount: 0,
            restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
    });
    refundMocks.executeRefund.mockResolvedValueOnce({ success: false, error: 'gateway timeout' });

    const res = await confirmFoodReturn(ORDER);
    expect(res.success).toBe(true);
    expect((res as { warning?: string }).warning).toContain('refund failed');
    expect((res as { warning?: string }).warning).toContain('gateway timeout');
  });

  it('returns idempotent success when the update loses a race', async () => {
    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
            handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 0,
            restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [], error: null },
      ],
    });
    const res = await confirmFoodReturn(ORDER, { withPenalty: true, penaltyReason: 'Damage' });
    expect(res).toEqual({ success: true });
    expect(mocks.from).not.toHaveBeenCalledWith('riders');
    expect(refundMocks.executeRefund).not.toHaveBeenCalled();
  });
});

describe('fileReturnPenalty (S2-07)', () => {
  it('records a capped, evidence-backed penalty on a resolved return', async () => {
    const captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'returned', created_at: new Date().toISOString(),
            handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 0,
            restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
      riders: [
        { data: { penalty_count: 0 }, error: null },
        { data: null, error: null },
        { data: { penalty_count: 1 }, error: null },
      ],
    });

    const res = await fileReturnPenalty(ORDER, {
      amount: 9999,
      reason: 'Food never came back',
      evidenceUrl: 'https://example.com/photo.jpg',
    });

    expect(res.success).toBe(true);
    expect(res.data).toEqual({ penaltyAmount: 590 });
    const patch = updatePatch(captured[2]);
    expect(patch).toEqual({
      penalty_amount: 590,
      penalty_reason: 'Food never came back',
      evidence_url: 'https://example.com/photo.jpg',
      penalty_applied_at: null,
      penalty_applied_settlement_id: null,
    });
    expect(eqArgs(captured[2], 'restaurant_id')).toContainEqual(['restaurant_id', TENANT_A]);
    expect(eqArgs(captured[2], 'penalty_amount')).toContainEqual(['penalty_amount', 0]);
    expect(captured.some((q) => updatePatch(q)?.penalty_count === 1)).toBe(true);
  });

  it('refuses a missing reason before touching the database', async () => {
    programDb({});
    const res = await fileReturnPenalty(ORDER, {
      reason: '  ',
      evidenceUrl: 'https://example.com/photo.jpg',
    });
    expect(res.success).toBe(false);
    expect(res.error).toBe('Penalty reason is required');
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('refuses missing or malformed evidence', async () => {
    programDb({});
    const missing = await fileReturnPenalty(ORDER, { reason: 'Food wasted' });
    expect(missing.success).toBe(false);
    expect(missing.error).toBe('Evidence is required');

    const malformed = await fileReturnPenalty(ORDER, { reason: 'Food wasted', evidenceUrl: 'not-a-url' });
    expect(malformed.success).toBe(false);
    expect(malformed.error).toBe('Evidence must be a valid URL');
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('refuses a penalty while the return is still pending', async () => {
    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [{
        data: {
          id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
          handed_back_at: null, rider_id: RIDER, penalty_amount: 0, restaurant_id: TENANT_A,
        },
        error: null,
      }],
    });
    const res = await fileReturnPenalty(ORDER, {
      reason: 'Food wasted', evidenceUrl: 'https://example.com/photo.jpg',
    });
    expect(res.success).toBe(false);
    expect(res.error).toBe('Confirm or close the return before filing a penalty');
  });

  it('refuses a claim after the seven-day window', async () => {
    const old = new Date(Date.now() - (RETURN_PENALTY_WINDOW_DAYS + 1) * 24 * 60 * 60 * 1000).toISOString();
    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [{
        data: {
          id: 'ret1', status: 'returned', created_at: old,
          handed_back_at: old, rider_id: RIDER, penalty_amount: 0, restaurant_id: TENANT_A,
        },
        error: null,
      }],
    });
    const res = await fileReturnPenalty(ORDER, {
      reason: 'Food wasted', evidenceUrl: 'https://example.com/photo.jpg',
    });
    expect(res.success).toBe(false);
    expect(res.error).toBe('The seven-day penalty window has closed');
  });

  it('refuses a second penalty for the same return', async () => {
    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [{
        data: {
          id: 'ret1', status: 'returned', created_at: new Date().toISOString(),
          handed_back_at: new Date().toISOString(), rider_id: RIDER, penalty_amount: 100,
          restaurant_id: TENANT_A,
        },
        error: null,
      }],
    });
    const res = await fileReturnPenalty(ORDER, {
      reason: 'Food wasted', evidenceUrl: 'https://example.com/photo.jpg',
    });
    expect(res.success).toBe(false);
    expect(res.error).toBe('A penalty has already been filed for this return');
  });

  it('the recorded penalty is deducted from the settlement net total', () => {
    const breakdown = computeSettlementBreakdown(
      [],
      [],
      [{ status: 'returned', return_leg_earning: 0, penalty_amount: 590 }],
    );
    expect(breakdown.penaltyTotal).toBe(590);
    expect(breakdown.netTotal).toBe(-590);
  });
});

describe('forceCloseReturn (S2-07)', () => {
  it('refuses before the 20-minute window', async () => {
    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [{
        data: {
          id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
          handed_back_at: null, rider_id: RIDER, penalty_amount: 0, restaurant_id: TENANT_A,
        },
        error: null,
      }],
    });
    const res = await forceCloseReturn(ORDER, { reason: 'No handback' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(new RegExp(`force-close after\\s*${RETURN_FORCE_CLOSE_MINUTES}`, 'i'));
  });

  it('force-closes after the window without recording a penalty', async () => {
    const old = new Date(Date.now() - (RETURN_FORCE_CLOSE_MINUTES + 5) * 60_000).toISOString();
    const captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: old,
            handed_back_at: null, rider_id: RIDER, penalty_amount: 0, restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
    });

    const res = await forceCloseReturn(ORDER, {
      reason: 'Rider never came',
      evidenceUrl: 'https://example.com/photo.jpg',
    });

    expect(res.success).toBe(true);
    const patch = updatePatch(captured[2]);
    expect(patch).toEqual(expect.objectContaining({
      status: 'force_closed',
      confirmed_by: 'owner_force',
      force_close_reason: 'Rider never came',
      evidence_url: 'https://example.com/photo.jpg',
      penalty_amount: 0,
      penalty_applied_at: null,
      penalty_applied_settlement_id: null,
    }));
    expect(captured.some((q) => q.calls.some(([m]) => m === 'update'))).toBe(true);
    expect(mocks.from).not.toHaveBeenCalledWith('riders');
    expect(refundMocks.executeRefund).toHaveBeenCalledWith(ORDER);
  });

  it('rejects a force-close without a meaningful reason before touching the database', async () => {
    const captured = programDb({});
    const res = await forceCloseReturn(ORDER, { reason: ' x ' });
    expect(res).toEqual({ success: false, error: 'Reason is required to force-close' });
    expect(captured).toHaveLength(0);
  });

  it('deducts the full food cost and increments the rider penalty counter when requested', async () => {
    const old = new Date(Date.now() - (RETURN_FORCE_CLOSE_MINUTES + 5) * 60_000).toISOString();
    const captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: old,
            handed_back_at: null, rider_id: RIDER, penalty_amount: 0, restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
      riders: [
        { data: { penalty_count: 2 }, error: null },
        { data: null, error: null },
        { data: { penalty_count: 3 }, error: null },
        { data: null, error: null },
      ],
    });

    const res = await forceCloseReturn(ORDER, {
      reason: 'Rider kept the food',
      deductFoodCost: true,
    });

    expect(res.success).toBe(true);
    const patch = updatePatch(captured[2]);
    expect(patch).toEqual(expect.objectContaining({
      status: 'force_closed',
      confirmed_by: 'owner_force',
      force_close_reason: 'Rider kept the food',
      evidence_url: null,
      penalty_amount: 590,
      penalty_reason: 'Force-closed without handback: Rider kept the food',
    }));
    expect(updatePatch(captured[4])).toEqual({ penalty_count: 3 });
    // Third penalty count (3) reaches the default threshold, so the rider is suspended.
    expect(updatePatch(captured[6])).toEqual({ is_active: false, is_online: false });
    expect(refundMocks.executeRefund).toHaveBeenCalledWith(ORDER);
  });

  it('force-closes without a penalty when the entitlement is zero or deductFoodCost is false', async () => {
    const old = new Date(Date.now() - (RETURN_FORCE_CLOSE_MINUTES + 5) * 60_000).toISOString();
    let captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 0 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: old,
            handed_back_at: null, rider_id: RIDER, penalty_amount: 0, restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
    });
    expect((await forceCloseReturn(ORDER, { reason: 'No handback', deductFoodCost: true })).success).toBe(true);
    expect(updatePatch(captured[2])?.penalty_amount).toBe(0);
    expect(mocks.from).not.toHaveBeenCalledWith('riders');

    captured = programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: old,
            handed_back_at: null, rider_id: RIDER, penalty_amount: 0, restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
    });
    expect((await forceCloseReturn(ORDER, { reason: 'No handback' })).success).toBe(true);
    expect(updatePatch(captured[2])?.penalty_amount).toBe(0);
    expect(updatePatch(captured[2])?.penalty_reason).toBeNull();
  });

  it('returns a warning when the post-force-close refund fails or throws', async () => {
    const old = new Date(Date.now() - (RETURN_FORCE_CLOSE_MINUTES + 5) * 60_000).toISOString();
    const script = () => ({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: old,
            handed_back_at: null, rider_id: null, penalty_amount: 0, restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [{ id: 'ret1' }], error: null },
      ],
    });

    programDb(script());
    refundMocks.executeRefund.mockResolvedValueOnce({ success: false, error: 'gateway down' });
    const failed = await forceCloseReturn(ORDER, { reason: 'No handback' });
    expect(failed.success).toBe(true);
    expect((failed as { warning?: string }).warning).toContain('gateway down');

    programDb(script());
    refundMocks.executeRefund.mockRejectedValueOnce(new Error('network'));
    const thrown = await forceCloseReturn(ORDER, { reason: 'No handback' });
    expect(thrown.success).toBe(true);
    expect((thrown as { warning?: string }).warning).toContain('could not be started');
  });

  it('is idempotent when the force-close update loses a race', async () => {
    const old = new Date(Date.now() - (RETURN_FORCE_CLOSE_MINUTES + 5) * 60_000).toISOString();
    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT_A, cancellation_refund_amount: 590 }, error: null }],
      order_returns: [
        {
          data: {
            id: 'ret1', status: 'pending', created_at: old,
            handed_back_at: null, rider_id: RIDER, penalty_amount: 0, restaurant_id: TENANT_A,
          },
          error: null,
        },
        { data: [], error: null },
      ],
    });
    expect(await forceCloseReturn(ORDER, { reason: 'No handback', deductFoodCost: true })).toEqual({
      success: true,
    });
    expect(mocks.from).not.toHaveBeenCalledWith('riders');
    expect(refundMocks.executeRefund).not.toHaveBeenCalled();
  });
});
