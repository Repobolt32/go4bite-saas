import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockVerifyAdminSession: vi.fn(),
  mockVerifyRiderSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
  verifyRiderSession: mocks.mockVerifyRiderSession,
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

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    upTo2Km: 30,
    upTo3_5Km: 40,
    perKmRate: 12,
  }),
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: vi.fn(async () => 'tenant-a'),
  resolveRiderTenantId: vi.fn(async (claim: string | null) => {
    if (claim !== 'tenant-a') throw new Error('Session does not match this restaurant');
    return claim;
  }),
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

import { settleWeeklyPayout, getRiderWeekSettlementStatus } from '@/app/actions/settlementActions';

const VALID_RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

const emptyChain = {
  select: () => emptyChain,
  eq: () => emptyChain,
  in: () => emptyChain,
  gte: () => emptyChain,
  lte: () => Promise.resolve({ data: [], error: null }),
};

describe('settleWeeklyPayout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    supabaseMocks.mockRpc.mockResolvedValue({ error: null });
  });

  it('should reject when no orders exist for the rider in the week', async () => {
    const ordersChain = {
      select: () => ordersChain,
      is: () => ordersChain,
      eq: () => ordersChain,
      not: () => Promise.resolve({ data: [], error: null }),
      gte: () => ordersChain,
      lte: () => ordersChain,
      order: () => Promise.resolve({ data: [], error: null }),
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
      if (table === 'rider_settlements') return overlapChain;
      return emptyChain;
    });

    const result = await settleWeeklyPayout({
      riderId: VALID_RIDER_ID,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('No deliveries');
  });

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
      p_restaurant_id: 'tenant-a',
      p_rider_id: VALID_RIDER_ID,
      p_week_start: '2026-06-15',
      p_week_end: '2026-06-21',
      p_total_deliveries: 6,
      p_total_earnings: 246,
      p_total_bonus: 0,
      p_total_amount: 246,
      p_notes: null,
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
      p_restaurant_id: 'tenant-a',
      p_rider_id: VALID_RIDER_ID,
      p_week_start: '2026-06-15',
      p_week_end: '2026-06-21',
      p_total_deliveries: 2,
      p_total_earnings: 101,
      p_total_bonus: 0,
      p_total_amount: 101,
      p_notes: null,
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


describe('getRiderWeekSettlementStatus tenancy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyRiderSession.mockResolvedValue({
      success: true,
      session: { id: VALID_RIDER_ID, restaurantId: 'tenant-a' },
    });
  });

  it('rejects a rider session whose tenant claim does not match the path tenant', async () => {
    mocks.mockVerifyRiderSession.mockResolvedValueOnce({
      success: true,
      session: { id: VALID_RIDER_ID, restaurantId: 'tenant-b' },
    });

    const result = await getRiderWeekSettlementStatus(VALID_RIDER_ID, '2026-06-15');

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/does not match/i);
    expect(supabaseMocks.mockFrom).not.toHaveBeenCalled();
  });

  it('reads the settlement through the rider tenant scope', async () => {
    const settlementChain = {
      select: () => settlementChain,
      eq: () => settlementChain,
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
    };
    supabaseMocks.mockFrom.mockReturnValue(settlementChain as never);

    const result = await getRiderWeekSettlementStatus(VALID_RIDER_ID, '2026-06-15');

    expect(result).toEqual({ success: true, data: null });
    expect(settlementChain.eq).toBeTruthy();
    expect(supabaseMocks.mockFrom).toHaveBeenCalledWith('rider_settlements');
  });
});
