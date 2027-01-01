import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockVerifyAdminSession: vi.fn(),
  mockVerifyRiderSession: vi.fn(),
  mockVerifyRiderToken: vi.fn(),
  mockRequireRiderMembership: vi.fn(),
  mockRequireRiderMembershipFromCookie: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
  verifyRiderSession: mocks.mockVerifyRiderSession,
  verifyRiderToken: mocks.mockVerifyRiderToken,
  requireRiderMembership: mocks.mockRequireRiderMembership,
  requireRiderMembershipFromCookie: mocks.mockRequireRiderMembershipFromCookie,
}));

const supabaseMocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: supabaseMocks.mockFrom,
    rpc: supabaseMocks.mockRpc,
  },
}));

const payoutConfigMocks = vi.hoisted(() => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    perKmRate: 12,
  }),
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: payoutConfigMocks.getRiderPayoutConfig,
}));

const TENANT_ID = 'tenant-1';

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: vi.fn(async () => ({
    kind: 'path',
    tenant: { id: 'tenant-1', slug: 'tenant-1', name: 'Tenant 1', status: 'active' },
  })),
  resolveOrderTenant: vi.fn(async () => ({ tenantId: 'tenant-1', source: 'path' })),
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: (tenantId: string) => ({
    select: (table: string, columns: string) => supabaseMocks.mockFrom(table).select(columns),
    rpc: (name: string, args: Record<string, unknown> = {}) =>
      supabaseMocks.mockRpc(name, { ...args, p_restaurant_id: tenantId }),
  }),
}));

import { computeSettlementBreakdown } from '@/lib/riderPayout';
import { getRiderSettlementHistory, settleWeeklyPayout } from '@/app/actions/settlementActions';

const VALID_RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

const emptyChain = {
  select: () => emptyChain,
  eq: () => emptyChain,
  in: () => emptyChain,
  gte: () => emptyChain,
  lte: () => Promise.resolve({ data: [], error: null }),
  gt: () => emptyChain,
  is: () => emptyChain,
  then: (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve, reject),
};

function makeSettlementOrdersChain(opts: {
  delivered?: { data: unknown; error: unknown };
  active?: { data: unknown; error: unknown };
  cancelled?: { data: unknown; error: unknown };
} = {}) {
  let awaitCount = 0;
  const chain: Record<string, unknown> = {
    select: () => chain,
    is: () => chain,
    eq: () => chain,
    not: () => chain,
    in: () => chain,
    gte: () => chain,
    lte: () => chain,
    order: () => Promise.resolve(opts.delivered ?? { data: [], error: null }),
    then: (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
      awaitCount += 1;
      const result = awaitCount === 1
        ? (opts.active ?? { data: [], error: null })
        : (opts.cancelled ?? { data: [], error: null });
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return chain;
}

describe('computeSettlementBreakdown', () => {
  const config = { perKmRate: 12 };

  it('pays the distance slab when rider_earning is null', () => {
    const result = computeSettlementBreakdown(
      [{ rider_earning: null, distance_km: 4 }],
      [],
      [],
      config,
    );
    expect(result.deliveredEarnings).toBe(48);
    expect(result.netTotal).toBe(48);
  });

  it('pays stage-3 and owner-UTF stage-2 only, deducts penalties, never pays a return leg', () => {
    const result = computeSettlementBreakdown(
      [{ rider_earning: 100, distance_km: 2 }],
      [
        { rider_earning: 49, cancellation_stage: 3 },
        { rider_earning: 40, cancellation_stage: 2, utf_at: '2026-12-12T03:00:00.000Z' },
        { rider_earning: 77, cancellation_stage: 2, utf_at: null },
      ],
      [
        { status: 'returned', penalty_amount: 410 },
        { status: 'force_closed', penalty_amount: 100 },
      ],
      config,
    );
    expect(result).toEqual({
      deliveredEarnings: 100,
      deliveredBasePay: 100,
      deliveredReturnPay: 0,
      deliveredPeakPay: 0,
      cancelledLegEarnings: 89,
      penaltyTotal: 510,
      // A customer stage-2 line (77) and every return leg pay nothing.
      netTotal: 100 + 89 - 510,
    });
    expect(
      result.deliveredEarnings + result.cancelledLegEarnings - result.penaltyTotal,
    ).toBe(result.netTotal);
  });
});

describe('settleWeeklyPayout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    supabaseMocks.mockRpc.mockResolvedValue({ error: null });
  });

  it('excludes soft-deleted cancelled orders from the settlement payload', async () => {
    const mockOrders = [
      { rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T10:00:00.000Z' },
    ];

    let deletedAtFilters = 0;
    let lteCalls = 0;
    const ordersChain: Record<string, unknown> = {
      select: () => ordersChain,
      is: (column: string, value: unknown) => {
        if (column === 'deleted_at' && value === null) deletedAtFilters += 1;
        return ordersChain;
      },
      eq: () => ordersChain,
      not: () => ordersChain,
      in: () => ordersChain,
      gte: () => ordersChain,
      // Delivered query chains .order after .lte; cancelled query awaits .lte.
      lte: () => {
        lteCalls += 1;
        if (lteCalls === 1) return ordersChain;
        return Promise.resolve({
          data: [{ id: 'c1', rider_earning: 49, cancellation_stage: 3, utf_at: null }],
          error: null,
        });
      },
      order: () => Promise.resolve({ data: mockOrders, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
    };

    const settlementChain = {
      select: () => settlementChain,
      eq: () => settlementChain,
      neq: () => settlementChain,
      lt: () => settlementChain,
      gt: () => settlementChain,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      single: () => Promise.resolve({ data: { id: 'settlement-1' }, error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'rider_settlements') return settlementChain;
      return emptyChain;
    });
    supabaseMocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(true);
    expect(payoutConfigMocks.getRiderPayoutConfig).toHaveBeenCalledWith(TENANT_ID);
    // Delivered 41 + non-deleted cancelled 49; the deleted row never reaches the payload.
    expect(deletedAtFilters).toBe(2);
    expect(supabaseMocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', expect.objectContaining({
      p_restaurant_id: TENANT_ID,
      p_total_deliveries: 1,
      p_total_earnings: 90,
      p_total_amount: 0,
    }));
  });

  it('rejects a week with no payable activity', async () => {
    const ordersChain = makeSettlementOrdersChain();

    const overlapChain = {
      select: () => overlapChain,
      eq: () => overlapChain,
      neq: () => overlapChain,
      lt: () => overlapChain,
      gt: () => overlapChain,
      limit: () => Promise.resolve({ data: [], error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'rider_settlements') return overlapChain;
      return emptyChain;
    });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('No payable activity found for this rider in the specified week');
    expect(supabaseMocks.mockRpc).not.toHaveBeenCalled();
  });

  it('settles a cancelled-only week with zero deliveries', async () => {
    const ordersChain = makeSettlementOrdersChain({
      cancelled: {
        data: [{ id: 'c1', rider_earning: 49, cancellation_stage: 3, utf_at: null }],
        error: null,
      },
    });

    const settlementChain = {
      select: () => settlementChain,
      eq: () => settlementChain,
      neq: () => settlementChain,
      lt: () => settlementChain,
      gt: () => settlementChain,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      single: () => Promise.resolve({ data: { id: 'settlement-1' }, error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'rider_settlements') return settlementChain;
      return emptyChain;
    });
    supabaseMocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(true);
    expect(supabaseMocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', expect.objectContaining({
      p_restaurant_id: TENANT_ID,
      p_total_deliveries: 0,
      p_total_earnings: 49,
      p_total_amount: 0,
    }));
  });

  it('refuses a week with only zero-penalty returns because a return leg is never paid', async () => {
    const ordersChain = makeSettlementOrdersChain();

    const returnsChain = {
      select: () => returnsChain,
      eq: () => returnsChain,
      gt: () => returnsChain,
      is: () => returnsChain,
      then: (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve),
    };

    const overlapChain = {
      select: () => overlapChain,
      eq: () => overlapChain,
      neq: () => overlapChain,
      lt: () => overlapChain,
      gt: () => overlapChain,
      limit: () => Promise.resolve({ data: [], error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'order_returns') return returnsChain;
      if (table === 'rider_settlements') return overlapChain;
      return emptyChain;
    });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('No payable activity found for this rider in the specified week');
    expect(supabaseMocks.mockRpc).not.toHaveBeenCalled();
  });

  it('settles a force_closed-penalty-only week as ₹0 cash + debt via the RPC', async () => {
    const ordersChain = makeSettlementOrdersChain();
    const filters: Array<[string, string, unknown]> = [];

    const returnsChain = {
      select: () => returnsChain,
      eq: (column: string, value: unknown) => {
        filters.push(['eq', column, value]);
        return returnsChain;
      },
      gt: (column: string, value: unknown) => {
        filters.push(['gt', column, value]);
        return returnsChain;
      },
      is: (column: string, value: unknown) => {
        filters.push(['is', column, value]);
        return returnsChain;
      },
      then: (resolve: (v: unknown) => unknown) =>
        Promise.resolve({
          data: [{ id: 'r1', penalty_amount: 100 }],
          error: null,
        }).then(resolve),
    };

    const overlapChain = {
      select: () => overlapChain,
      eq: () => overlapChain,
      neq: () => overlapChain,
      lt: () => overlapChain,
      gt: () => overlapChain,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      single: () => Promise.resolve({ data: { id: 'settlement-1' }, error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'order_returns') return returnsChain;
      if (table === 'rider_settlements') return overlapChain;
      return emptyChain;
    });
    supabaseMocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(true);
    // Selects every unapplied tenant penalty regardless of confirmation week.
    expect(filters).toContainEqual(['eq', 'rider_id', VALID_RIDER_ID]);
    expect(filters).toContainEqual(['gt', 'penalty_amount', 0]);
    expect(filters).toContainEqual(['is', 'penalty_applied_at', null]);
    expect(filters).toContainEqual(['is', 'penalty_applied_settlement_id', null]);
    expect(supabaseMocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', expect.objectContaining({
      p_restaurant_id: TENANT_ID,
      p_total_deliveries: 0,
      p_total_earnings: 0,
      p_total_amount: 0,
    }));
  });

  it.each(['active', 'cancelled', 'penalties', 'notes'] as const)(
    'aborts before the RPC when the %s read errors',
    async (kind) => {
      const delivered = [{
        rider_id: VALID_RIDER_ID,
        rider_earning: 41,
        distance_km: 2,
        delivered_at: '2026-06-15T10:00:00.000Z',
      }];

      const ordersChain = makeSettlementOrdersChain({
        delivered: { data: delivered, error: null },
        active: kind === 'active' ? { data: null, error: { message: 'boom' } } : undefined,
        cancelled: kind === 'cancelled' ? { data: null, error: { message: 'boom' } } : undefined,
      });

      const returnsChain = {
        select: () => returnsChain,
        eq: () => returnsChain,
        gt: () => returnsChain,
        is: () => returnsChain,
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({
            data: null,
            error: kind === 'penalties' ? { message: 'boom' } : null,
          }).then(resolve),
      };

      const settlementChain = {
        select: () => settlementChain,
        eq: () => settlementChain,
        neq: () => settlementChain,
        lt: () => settlementChain,
        gt: () => settlementChain,
        limit: () => Promise.resolve({ data: [], error: null }),
        maybeSingle: () => Promise.resolve({
          data: null,
          error: kind === 'notes' ? { message: 'boom' } : null,
        }),
        single: () => Promise.resolve({ data: { id: 'settlement-1' }, error: null }),
      };

      supabaseMocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'orders') return ordersChain;
        if (table === 'order_returns') return returnsChain;
        if (table === 'rider_settlements') return settlementChain;
        return emptyChain;
      });

      const result = await settleWeeklyPayout({
        riderId: VALID_RIDER_ID,
        weekStart: '2026-06-15',
        weekEnd: '2026-06-21',
      });

      expect(result.success).toBe(false);
      expect(supabaseMocks.mockRpc).not.toHaveBeenCalled();
    },
  );

  it('should calculate amounts from actual orders and settle via one atomic RPC', async () => {
    const mockOrders = [
      { rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T10:00:00.000Z' },
      { rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T11:00:00.000Z' },
      { rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T12:00:00.000Z' },
      { rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T13:00:00.000Z' },
      { rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T14:00:00.000Z' },
      { rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T15:00:00.000Z' },
    ];

    const ordersChain: Record<string, unknown> = {
      select: () => ordersChain,
      is: () => ordersChain,
      eq: () => ordersChain,
      not: () => ordersChain,
      in: () => ordersChain,
      gte: () => ordersChain,
      lte: () => ordersChain,
      order: () => Promise.resolve({ data: mockOrders, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
    };

    let upsertCalled = false;
    const settlementChain = {
      select: () => settlementChain,
      eq: () => settlementChain,
      neq: () => settlementChain,
      lt: () => settlementChain,
      gt: () => settlementChain,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      upsert: () => {
        upsertCalled = true;
        return settlementChain;
      },
      single: () => Promise.resolve({ data: { id: 'settlement-1' }, error: null }),
    };

    let updatedAmount: number | null = null;
    const ridersChain = {
      select: () => ridersChain,
      update: (values: Record<string, unknown>) => {
        updatedAmount = values.total_settled as number;
        return ridersChain;
      },
      eq: () => ridersChain,
      single: () => Promise.resolve({ data: { total_settled: 0 }, error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'rider_settlements') return settlementChain;
      if (table === 'riders') return ridersChain;
      return emptyChain;
    });

    supabaseMocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(true);

    // HUNT-008: exactly one write roundtrip — the atomic settle_rider_week RPC
    // carrying the app-computed totals (6 deliveries x stored ₹41 = ₹246; no
    // nightly bonus under slab payout).
    expect(supabaseMocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(supabaseMocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', {
      p_restaurant_id: TENANT_ID,
      p_rider_id: VALID_RIDER_ID,
      p_week_start: '2026-06-15',
      p_week_end: '2026-06-21',
      p_total_deliveries: 6,
      p_total_earnings: 246,
      p_total_bonus: 0,
      p_total_amount: 0,
      p_notes: null,
      p_delivered_base_pay: 246,
      p_delivered_return_pay: 0,
      p_delivered_peak_pay: 0,
    });

    // No separate upsert or ledger write from the app layer.
    expect(upsertCalled).toBe(false);
    expect(updatedAmount).toBeNull();
  });

  it('recomputes earning from distance_km for a NULL rider_earning instead of silently paying 0', async () => {
    const mockOrders = [
      { id: 'order-a1', rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T10:00:00.000Z' },
      { id: 'order-b2', rider_id: VALID_RIDER_ID, rider_earning: null, distance_km: 5.0, delivered_at: '2026-06-15T11:00:00.000Z' },
    ];

    const ordersChain: Record<string, unknown> = {
      select: () => ordersChain,
      is: () => ordersChain,
      eq: () => ordersChain,
      not: () => ordersChain,
      in: () => ordersChain,
      gte: () => ordersChain,
      lte: () => ordersChain,
      order: () => Promise.resolve({ data: mockOrders, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
    };

    const settlementChain = {
      select: () => settlementChain,
      eq: () => settlementChain,
      neq: () => settlementChain,
      lt: () => settlementChain,
      gt: () => settlementChain,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      single: () => Promise.resolve({ data: { id: 'settlement-1' }, error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'rider_settlements') return settlementChain;
      return emptyChain;
    });

    supabaseMocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(true);
    // order1: stored 41. order2: NULL stored earning -> 5.0 km slab = rate x km
    // = 12 x 5 = 60. Total 101, no bonus.
    expect(supabaseMocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(supabaseMocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', {
      p_restaurant_id: TENANT_ID,
      p_rider_id: VALID_RIDER_ID,
      p_week_start: '2026-06-15',
      p_week_end: '2026-06-21',
      p_total_deliveries: 2,
      p_total_earnings: 101,
      p_total_bonus: 0,
      p_total_amount: 0,
      p_notes: null,
      p_delivered_base_pay: 101,
      p_delivered_return_pay: 0,
      p_delivered_peak_pay: 0,
    });
  });

  it('refuses the settlement loudly when a delivered order has NULL earning AND no distance', async () => {
    const mockOrders = [
      { id: 'order-good', rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T10:00:00.000Z' },
      { id: 'order-broken', rider_id: VALID_RIDER_ID, rider_earning: null, distance_km: null, delivered_at: '2026-06-15T11:00:00.000Z' },
    ];

    const ordersChain: Record<string, unknown> = {
      select: () => ordersChain,
      is: () => ordersChain,
      eq: () => ordersChain,
      not: () => ordersChain,
      in: () => ordersChain,
      gte: () => ordersChain,
      lte: () => ordersChain,
      order: () => Promise.resolve({ data: mockOrders, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
    };

    const settlementChain = {
      select: () => settlementChain,
      eq: () => settlementChain,
      neq: () => settlementChain,
      lt: () => settlementChain,
      gt: () => settlementChain,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'rider_settlements') return settlementChain;
      return emptyChain;
    });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('order-broken');
    expect(result.error).toContain('rider_earning');
    // Money must never move while the week is unreconcilable.
    expect(supabaseMocks.mockRpc).not.toHaveBeenCalled();
  });

  it('BUG-044: surfaces an error when the settle RPC fails instead of a racy read-modify-write', async () => {
    const mockOrders = [
      { rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T10:00:00.000Z' },
    ];

    const ordersChain: Record<string, unknown> = {
      select: () => ordersChain,
      is: () => ordersChain,
      eq: () => ordersChain,
      not: () => ordersChain,
      in: () => ordersChain,
      gte: () => ordersChain,
      lte: () => ordersChain,
      order: () => Promise.resolve({ data: mockOrders, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
    };

    const settlementChain = {
      select: () => settlementChain,
      eq: () => settlementChain,
      neq: () => settlementChain,
      lt: () => settlementChain,
      gt: () => settlementChain,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      upsert: () => settlementChain,
      single: () => Promise.resolve({ data: { id: 'settlement-1' }, error: null }),
    };

    let updatedAmount: number | null = null;
    const ridersChain = {
      select: () => ridersChain,
      update: (values: Record<string, unknown>) => {
        updatedAmount = values.total_settled as number;
        return ridersChain;
      },
      eq: () => ridersChain,
      single: () => Promise.resolve({ data: { total_settled: 0 }, error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'rider_settlements') return settlementChain;
      if (table === 'riders') return ridersChain;
      return emptyChain;
    });

    supabaseMocks.mockRpc.mockResolvedValueOnce({ error: { message: 'RPC failed' } });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('settlement balance');
    expect(updatedAmount).toBeNull();
  });

  it('should reject when admin session is invalid', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(false);
  });

  it('should reject with missing riderId', async () => {
    const result = await settleWeeklyPayout({
      riderId: '',
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(false);
  });

  it('should reject settlement if the rider has active orders in flight', async () => {
    const activeOrdersChain = {
      select: () => activeOrdersChain,
      is: () => activeOrdersChain,
      eq: () => activeOrdersChain,
      not: () => Promise.resolve({ data: [{ id: 'active-order-1' }], error: null }),
      gte: () => activeOrdersChain,
      lte: () => activeOrdersChain,
      order: () => Promise.resolve({ data: [{ rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-06-15T10:00:00.000Z' }], error: null }),
    };

    const overlapChain = {
      select: () => overlapChain,
      eq: () => overlapChain,
      neq: () => overlapChain,
      lt: () => overlapChain,
      gt: () => overlapChain,
      limit: () => Promise.resolve({ data: [], error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return activeOrdersChain;
      if (table === 'rider_settlements') return overlapChain;
      return emptyChain;
    });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('active orders in flight');
  });

  it('passes gross earnings to the RPC and never pays return legs (penalties applied in RPC)', async () => {
    const mockOrders = [
      { rider_id: VALID_RIDER_ID, rider_earning: 10, distance_km: 1, delivered_at: '2026-06-15T10:00:00.000Z' },
    ];
    const mockReturnRows = [
      { id: 'ret1', penalty_amount: 50 },
      { id: 'ret2', penalty_amount: 20 },
    ];

    const ordersChain: Record<string, unknown> = {
      select: () => ordersChain,
      is: () => ordersChain,
      eq: () => ordersChain,
      not: () => ordersChain,
      in: () => ordersChain,
      gte: () => ordersChain,
      lte: () => ordersChain,
      order: () => Promise.resolve({ data: mockOrders, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
    };

    const orderReturnsChain = {
      select: () => orderReturnsChain,
      eq: () => orderReturnsChain,
      gt: () => orderReturnsChain,
      is: () => orderReturnsChain,
      then: (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: mockReturnRows, error: null }).then(resolve),
    };

    const settlementChain = {
      select: () => settlementChain,
      eq: () => settlementChain,
      neq: () => settlementChain,
      lt: () => settlementChain,
      gt: () => settlementChain,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      single: () => Promise.resolve({ data: { id: 'settlement-1' }, error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'order_returns') return orderReturnsChain;
      if (table === 'rider_settlements') return settlementChain;
      return emptyChain;
    });

    supabaseMocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(true);
    // Gross earnings 10; penalties 50+20=70 apply inside the RPC (cash floored
    // at 0, 60 carried as tenant debt). p_total_amount is ignored.
    expect(supabaseMocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', expect.objectContaining({
      p_restaurant_id: TENANT_ID,
      p_total_earnings: 10,
      p_total_amount: 0,
      p_delivered_base_pay: 10,
      p_delivered_return_pay: 0,
      p_delivered_peak_pay: 0,
    }));
  });

  it('passes snapshotted delivered_base_pay, delivered_return_pay, and delivered_peak_pay with legacy fallback to settle_rider_week', async () => {
    const selectedCols: string[] = [];
    const mockOrders = [
      {
        id: 'o-1',
        rider_id: VALID_RIDER_ID,
        rider_earning: 60,
        rider_base_pay: 36,
        rider_return_pay: 9,
        rider_peak_pay: 15,
        distance_km: 3.0,
        delivered_at: '2026-06-15T10:00:00.000Z',
      },
      {
        id: 'o-2',
        rider_id: VALID_RIDER_ID,
        rider_earning: 50,
        rider_base_pay: 30,
        rider_return_pay: 0,
        rider_peak_pay: 20,
        distance_km: 2.5,
        delivered_at: '2026-06-15T11:00:00.000Z',
      },
      {
        id: 'o-3',
        rider_id: VALID_RIDER_ID,
        rider_earning: 30,
        rider_base_pay: null,
        distance_km: 2.5,
        delivered_at: '2026-06-15T12:00:00.000Z',
      },
    ];

    const ordersChain: Record<string, unknown> = {
      select: (cols: string) => {
        selectedCols.push(cols);
        return ordersChain;
      },
      is: () => ordersChain,
      eq: () => ordersChain,
      not: () => ordersChain,
      in: () => ordersChain,
      gte: () => ordersChain,
      lte: () => ordersChain,
      order: () => Promise.resolve({ data: mockOrders, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
    };
    const settlementChain = {
      select: () => settlementChain,
      eq: () => settlementChain,
      neq: () => settlementChain,
      lt: () => settlementChain,
      gt: () => settlementChain,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      single: () => Promise.resolve({
        data: {
          id: 'settlement-1',
          delivered_base_pay: 96,
          delivered_return_pay: 9,
          delivered_peak_pay: 35,
        },
        error: null,
      }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'rider_settlements') return settlementChain;
      return emptyChain;
    });
    supabaseMocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(true);
    expect(selectedCols[0]).toContain('rider_base_pay');
    expect(selectedCols[0]).toContain('rider_return_pay');
    expect(selectedCols[0]).toContain('rider_peak_pay');
    expect(supabaseMocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', {
      p_restaurant_id: TENANT_ID,
      p_rider_id: VALID_RIDER_ID,
      p_week_start: '2026-06-15',
      p_week_end: '2026-06-21',
      p_total_deliveries: 3,
      p_total_earnings: 140,
      p_total_bonus: 0,
      p_total_amount: 0,
      p_notes: null,
      p_delivered_base_pay: 96,
      p_delivered_return_pay: 9,
      p_delivered_peak_pay: 35,
    });
  });
});

describe('settleWeeklyPayout window validation (F5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    supabaseMocks.mockRpc.mockResolvedValue({ error: null });
  });

  it('rejects a non-Monday weekStart', async () => {
    const result = await settleWeeklyPayout({ riderId: VALID_RIDER_ID, weekStart: '2026-09-29', weekEnd: '2026-10-05' });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Monday/);
    expect(supabaseMocks.mockFrom).not.toHaveBeenCalled();
    expect(supabaseMocks.mockRpc).not.toHaveBeenCalled();
  });

  it('rejects an overlapping settled week before the RPC', async () => {
    const overlappingChain = {
      select: () => overlappingChain,
      eq: () => overlappingChain,
      neq: () => overlappingChain,
      lt: () => overlappingChain,
      gt: () => overlappingChain,
      limit: () => Promise.resolve({ data: [{ id: 's1' }], error: null }),
      is: () => overlappingChain,
      gte: () => overlappingChain,
      lte: () => overlappingChain,
      order: () => Promise.resolve({ data: [], error: null }),
      not: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      single: () => Promise.resolve({ data: { id: 'settlement-1' }, error: null }),
    };
    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'rider_settlements') return overlappingChain;
      // orders fallback — should not be reached after F5 fix, but provides chain for RED
      return overlappingChain;
    });

    const result = await settleWeeklyPayout({ riderId: VALID_RIDER_ID, weekStart: '2026-09-28', weekEnd: '2026-10-04' });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/overlap/i);
    expect(supabaseMocks.mockRpc).not.toHaveBeenCalled();
  });

  it('same-key re-settle (self-overlap) is allowed to converge via delta', async () => {
    const mockOrders = [
      { rider_id: VALID_RIDER_ID, rider_earning: 41, distance_km: 2.0, delivered_at: '2026-09-28T10:00:00.000Z' },
    ];

    const ordersChain: Record<string, unknown> = {
      select: () => ordersChain,
      is: () => ordersChain,
      eq: () => ordersChain,
      not: () => ordersChain,
      in: () => ordersChain,
      gte: () => ordersChain,
      lte: () => ordersChain,
      order: () => Promise.resolve({ data: mockOrders, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
    };

    // rider_settlements chain that returns [] for overlap (limit) and proper data for other calls
    const settlementChain = {
      select: () => settlementChain,
      eq: () => settlementChain,
      neq: () => settlementChain,
      lt: () => settlementChain,
      gt: () => settlementChain,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      single: () => Promise.resolve({ data: { id: 'settlement-1' }, error: null }),
    };

    supabaseMocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') return ordersChain;
      if (table === 'rider_settlements') return settlementChain;
      return emptyChain;
    });

    supabaseMocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await settleWeeklyPayout({ riderId: VALID_RIDER_ID, weekStart: '2026-09-28', weekEnd: '2026-10-04' });
    expect(result.success).toBe(true);
    expect(supabaseMocks.mockRpc).toHaveBeenCalledTimes(1);
  });
});

describe('getRiderSettlementHistory', () => {
  const historyChain = (data: unknown, error: unknown = null) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => Promise.resolve({ data, error }),
    };
    return chain;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: VALID_RIDER_ID },
    });
  });

  it('returns rider-scoped settlement rows newest first', async () => {
    const rows = [
      { week_start: '2026-11-02', week_end: '2026-11-08', total_amount: 69, total_deliveries: 5, settled_at: '2026-11-06T12:25:51.000Z', notes: null },
      { week_start: '2026-10-12', week_end: '2026-10-18', total_amount: 1313, total_deliveries: 24, settled_at: '2026-10-18T10:00:00.000Z', notes: 'cash' },
    ];
    supabaseMocks.mockFrom.mockReturnValue(historyChain(rows));

    const result = await getRiderSettlementHistory('valid_token', VALID_RIDER_ID, 8);

    expect(result.success).toBe(true);
    expect(result.data).toEqual(rows);
    expect(supabaseMocks.mockFrom).toHaveBeenCalledWith('rider_settlements');
  });

  it('rejects a session whose rider id does not match', async () => {
    mocks.mockVerifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: 'different-rider-id' },
    });

    const result = await getRiderSettlementHistory('valid_token', VALID_RIDER_ID, 8);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Unauthorized/i);
    expect(supabaseMocks.mockFrom).not.toHaveBeenCalled();
  });

  it('rejects invalid input without querying', async () => {
    const result = await getRiderSettlementHistory('', 'not-a-uuid');

    expect(result.success).toBe(false);
    expect(supabaseMocks.mockFrom).not.toHaveBeenCalled();
  });

  it('S4-04: gates a tenant-bound token on a live membership epoch', async () => {
    mocks.mockVerifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: VALID_RIDER_ID, tenantId: TENANT_ID, membershipEpoch: 3 },
    });
    mocks.mockRequireRiderMembership.mockResolvedValue({
      success: false,
      error: 'Unauthorized',
    });

    const result = await getRiderSettlementHistory('valid_token', VALID_RIDER_ID, 8);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect(mocks.mockRequireRiderMembership).toHaveBeenCalledWith('valid_token');
    expect(supabaseMocks.mockFrom).not.toHaveBeenCalled();
  });

  it('S4-04: refuses a token bound to another restaurant', async () => {
    mocks.mockVerifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: VALID_RIDER_ID, tenantId: 'another-tenant', membershipEpoch: 3 },
    });
    mocks.mockRequireRiderMembership.mockResolvedValue({
      success: true,
      tenantId: 'another-tenant',
      membership: { id: 'm-1', restaurantId: 'another-tenant', epoch: 3 },
    });

    const result = await getRiderSettlementHistory('valid_token', VALID_RIDER_ID, 8);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Forbidden');
    expect(supabaseMocks.mockFrom).not.toHaveBeenCalled();
  });
});
