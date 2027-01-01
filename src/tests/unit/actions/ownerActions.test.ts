import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockNot: vi.fn(),
  mockIs: vi.fn(),
  mockGte: vi.fn(),
  mockLte: vi.fn(),
  mockLt: vi.fn(),
  mockOrder: vi.fn(),
  mockIn: vi.fn(),
  mockUpdate: vi.fn(),
  mockSingle: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockLimit: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
}));

const tenantMocks = vi.hoisted(() => ({
  mockRequireTenant: vi.fn(),
  mockTenantDb: vi.fn(),
  mockTenantSelect: vi.fn(),
  mockTenantMaybeSingle: vi.fn(),
  mockTenantUpsert: vi.fn(),
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

const requestTenantMocks = vi.hoisted(() => ({
  mockGetRequestTenant: vi.fn(),
  mockResolveOrderTenant: vi.fn(),
}));

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: requestTenantMocks.mockGetRequestTenant,
  resolveOrderTenant: requestTenantMocks.mockResolveOrderTenant,
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/tenant', () => ({
  requireTenant: tenantMocks.mockRequireTenant,
  TenantResolutionError: tenantMocks.TenantResolutionError,
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: tenantMocks.mockTenantDb,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    perKmRate: 12,
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));

const razorpayMocks = vi.hoisted(() => ({
  payments: {
    fetch: vi.fn(),
    refund: vi.fn(),
    fetchMultipleRefund: vi.fn(),
  },
}));

const rzpFactory = vi.hoisted(() => ({ getRazorpayClient: vi.fn() }));

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: rzpFactory.getRazorpayClient,
}));

const tripMocks = vi.hoisted(() => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
  getGoogleMapsRouteMatrixData: vi.fn(),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: tripMocks.getGoogleMapsRouteData,
  getGoogleMapsTripRouteData: tripMocks.getGoogleMapsTripRouteData,
  getGoogleMapsRouteMatrixData: tripMocks.getGoogleMapsRouteMatrixData,
}));

const orderRouteMocks = vi.hoisted(() => ({
  ensureOrderRoutePolyline: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/orderRoute', () => ({
  ensureOrderRoutePolyline: orderRouteMocks.ensureOrderRoutePolyline,
}));

import { getWeeklyRiderPayouts, toggleOnlineStatus, updatePrepTime, updateCancellationPolicy, updateDeliveryRate, updateRiderBaseRate, updateReturnPaySettings, updatePeakPaySettings, updateBatchingEnabled, updateMinOrderAmount, updateOperatingHours, getRestaurantSettings, recoverStuckRefunds, getBatchRecommendations, combineAndDispatch, getLostBatchAlerts, combineHeldPair, dispatchOrder, markDeliveredByOwner, ownerConfirmDelivery, bookForRapido, unbookRapido, getAutoCompletedOrders, initiateRefund } from '@/app/actions/ownerActions';
import { revalidatePath } from 'next/cache';
import { clearTripRouteCaches } from '@/lib/tripRouteCache';
import { clearBatchMatrixCaches } from '@/lib/batchMatrix';

describe('ownerActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    razorpayMocks.payments.fetchMultipleRefund.mockResolvedValue({ items: [] });
    mocks.mockRpc.mockReset();
    clearTripRouteCaches();
    clearBatchMatrixCaches();
    tripMocks.getGoogleMapsRouteMatrixData.mockResolvedValue(null);
    mocks.mockVerifyAdminSession.mockResolvedValue({
      success: true,
      session: { role: 'admin', tenantId: 'tenant-1' },
    });
    tenantMocks.mockRequireTenant.mockResolvedValue({
      id: 'tenant-1',
      slug: 'demo',
      name: 'Demo',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
    requestTenantMocks.mockGetRequestTenant.mockResolvedValue({ kind: 'apex' });
    requestTenantMocks.mockResolveOrderTenant.mockResolvedValue({
      tenantId: 'tenant-1',
      source: 'path',
    });
    tenantMocks.mockTenantMaybeSingle.mockResolvedValue({ data: null, error: null });
    tenantMocks.mockTenantSelect.mockReturnValue({ maybeSingle: tenantMocks.mockTenantMaybeSingle });
    tenantMocks.mockTenantUpsert.mockResolvedValue({ error: null });
    // tenantDb delegates order reads/writes/RPCs to the same mocks the actions
    // used before, but injects restaurant_id / p_restaurant_id like the real gatekeeper.
    tenantMocks.mockTenantDb.mockImplementation((tenantId: string) => ({
      select: (table: string, columns: string) =>
        table === 'orders' ||
        table === 'rider_settlements' ||
        table === 'order_returns' ||
        table === 'order_pickup_codes'
          ? mocks.mockFrom(table).select(columns).eq('restaurant_id', tenantId)
          : tenantMocks.mockTenantSelect(table, columns),
      upsert: tenantMocks.mockTenantUpsert,
      update: (table: string, patch: Record<string, unknown>) =>
        table === 'orders'
          ? mocks.mockFrom(table).update(patch).eq('restaurant_id', tenantId)
          : tenantMocks.mockTenantUpsert(table, patch),
      rpc: (name: string, args: Record<string, unknown> = {}) =>
        mocks.mockRpc(name, { ...args, p_restaurant_id: tenantId }),
    }));
    rzpFactory.getRazorpayClient.mockResolvedValue(razorpayMocks);

    const chain = {
      select: mocks.mockSelect,
      eq: mocks.mockEq,
      not: mocks.mockNot,
      is: mocks.mockIs,
      gte: mocks.mockGte,
      lte: mocks.mockLte,
      lt: mocks.mockLt,
      order: mocks.mockOrder,
      in: mocks.mockIn,
      update: mocks.mockUpdate,
      single: mocks.mockSingle,
      maybeSingle: mocks.mockMaybeSingle,
      limit: mocks.mockLimit,
    };

    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'order_returns') {
        const retChain = {
          select: () => retChain,
          eq: () => retChain,
          in: () => retChain,
          gte: () => Promise.resolve({ data: [], error: null }),
          lte: () => Promise.resolve({ data: [], error: null }),
        };
        return retChain;
      }
      return chain;
    });
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockNot.mockReturnValue(chain);
    mocks.mockIs.mockReturnValue(chain);
    mocks.mockGte.mockReturnValue(chain);
    mocks.mockLte.mockReturnValue(chain);
    mocks.mockLt.mockReturnValue(chain);
    mocks.mockOrder.mockReturnValue(chain);
    mocks.mockIn.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockSingle.mockReturnValue(chain);
    mocks.mockMaybeSingle.mockReturnValue(chain);
    mocks.mockLimit.mockReturnValue(chain);
  });

  function makeUpdateChain(data: unknown, err: unknown = null) {
    const chain: Record<string, unknown> = {};
    chain.eq = vi.fn().mockReturnValue(chain);
    chain.is = vi.fn().mockReturnValue(chain);
    chain.select = vi.fn().mockResolvedValue({ data, error: err });
    return { update: vi.fn().mockReturnValue(chain), eq: chain.eq };
  }

  describe('getWeeklyRiderPayouts', () => {
    type QueryResult = { data: unknown; error: unknown };

    function ownerChains(opts: {
      delivered?: QueryResult;
      cancelled?: QueryResult;
      returns?: QueryResult;
      settlements?: QueryResult;
      riders?: QueryResult;
    }) {
      const ordersChain: Record<string, unknown> = {
        select: () => ordersChain,
        is: () => ordersChain,
        eq: () => ordersChain,
        gte: () => ordersChain,
        not: () => ordersChain,
        in: () => ordersChain,
        order: () => Promise.resolve(opts.delivered ?? { data: [], error: null }),
        lte: () => Promise.resolve(opts.cancelled ?? { data: [], error: null }),
      };
      const returnsChain = {
        select: () => returnsChain,
        eq: () => returnsChain,
        in: () => returnsChain,
        gte: () => Promise.resolve(opts.returns ?? { data: [], error: null }),
      };
      const settlementsChain = {
        select: () => settlementsChain,
        eq: () => settlementsChain,
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          Promise.resolve(opts.settlements ?? { data: [], error: null }).then(resolve, reject),
      };
      const ridersChain = {
        select: () => ridersChain,
        in: () => Promise.resolve(opts.riders ?? { data: [], error: null }),
      };
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'orders') return ordersChain;
        if (table === 'order_returns') return returnsChain;
        if (table === 'rider_settlements') return settlementsChain;
        if (table === 'riders') return ridersChain;
        throw new Error(`unexpected table ${table}`);
      });
      return { ordersChain, returnsChain, settlementsChain, ridersChain };
    }

    const riderRow = { id: 'rider-1', name: 'Rider One', phone: '1', is_online: true };

    const errorCases: Array<[string, Parameters<typeof ownerChains>[0]]> = [
      ['delivered', { delivered: { data: null, error: { message: 'boom' } } }],
      ['cancelled', { cancelled: { data: null, error: { message: 'boom' } } }],
      ['returns', { returns: { data: null, error: { message: 'boom' } } }],
      ['settlements', { settlements: { data: null, error: { message: 'boom' } } }],
    ];

    it.each(errorCases)('fails closed when the %s query errors', async (_name, override) => {
      ownerChains(override);

      const result = await getWeeklyRiderPayouts();

      expect(result.success).toBe(false);
      expect(result.error).toBe('Could not load rider payouts');
      expect(result.data).toBeUndefined();
    });

    it('fails closed when the rider-name lookup errors', async () => {
      ownerChains({
        delivered: {
          data: [{ rider_id: 'rider-1', rider_earning: 100, distance_km: 2, delivered_at: '2026-05-31T10:00:00.000Z' }],
          error: null,
        },
        riders: { data: null, error: { message: 'boom' } },
      });

      const result = await getWeeklyRiderPayouts();

      expect(result.success).toBe(false);
      expect(result.error).toBe('Could not load rider payouts');
      expect(result.data).toBeUndefined();
    });

    it('marks a delivered-only week payable', async () => {
      ownerChains({
        delivered: {
          data: [{ rider_id: 'rider-1', rider_earning: 100, distance_km: 2, delivered_at: '2026-05-31T10:00:00.000Z' }],
          error: null,
        },
        riders: { data: [riderRow], error: null },
      });

      const result = await getWeeklyRiderPayouts();

      expect(result.data![0]).toMatchObject({
        weekDeliveries: 1,
        weekTotalDue: 100,
        deliveredEarnings: 100,
        deliveredBasePay: 100,
        deliveredReturnPay: 0,
        deliveredPeakPay: 0,
        cancelledLegEarnings: 0,
        hasPayableActivity: true,
      });
      // The preview reads through the tenant gatekeeper, not raw supabaseAdmin.
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
    });

    it('exposes delivered component breakdown with legacy fallback and cancelledLegEarnings', async () => {
      const selectedCols: string[] = [];
      const ordersChain: Record<string, unknown> = {
        select: (cols: string) => {
          selectedCols.push(cols);
          return ordersChain;
        },
        is: () => ordersChain,
        eq: () => ordersChain,
        gte: () => ordersChain,
        not: () => ordersChain,
        in: () => ordersChain,
        order: () =>
          Promise.resolve({
            data: [
              {
                rider_id: 'rider-1',
                rider_earning: 60,
                rider_base_pay: 36,
                rider_return_pay: 9,
                rider_peak_pay: 15,
                distance_km: 3,
                delivered_at: '2026-05-31T10:00:00.000Z',
              },
              {
                rider_id: 'rider-1',
                rider_earning: 48,
                rider_base_pay: null,
                distance_km: 4,
                delivered_at: '2026-05-31T11:00:00.000Z',
              },
            ],
            error: null,
          }),
        lte: () =>
          Promise.resolve({
            data: [{ rider_id: 'rider-1', rider_earning: 24, cancellation_stage: 3, utf_at: null }],
            error: null,
          }),
      };
      const returnsChain = {
        select: () => returnsChain,
        eq: () => returnsChain,
        in: () => returnsChain,
        gte: () => Promise.resolve({ data: [], error: null }),
      };
      const settlementsChain = {
        select: () => settlementsChain,
        eq: () => settlementsChain,
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          Promise.resolve({ data: [], error: null }).then(resolve, reject),
      };
      const ridersChain = {
        select: () => ridersChain,
        in: () => Promise.resolve({ data: [riderRow], error: null }),
      };
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'orders') return ordersChain;
        if (table === 'order_returns') return returnsChain;
        if (table === 'rider_settlements') return settlementsChain;
        if (table === 'riders') return ridersChain;
        throw new Error(`unexpected table ${table}`);
      });

      const result = await getWeeklyRiderPayouts();

      expect(result.success).toBe(true);
      expect(selectedCols[0]).toContain('rider_base_pay');
      expect(selectedCols[0]).toContain('rider_return_pay');
      expect(selectedCols[0]).toContain('rider_peak_pay');
      expect(result.data![0]).toMatchObject({
        weekDeliveries: 2,
        weekDeliveryFees: 108,
        deliveredEarnings: 108,
        deliveredBasePay: 84,
        deliveredReturnPay: 9,
        deliveredPeakPay: 15,
        cancelledLegEarnings: 24,
        weekTotalDue: 132,
        balance: 132,
        hasPayableActivity: true,
      });
    });

    it('marks a cancelled-only week payable with zero deliveries', async () => {
      ownerChains({
        cancelled: {
          data: [{ rider_id: 'rider-1', rider_earning: 49, cancellation_stage: 3, utf_at: null }],
          error: null,
        },
        riders: { data: [riderRow], error: null },
      });

      const result = await getWeeklyRiderPayouts();

      expect(result.data![0]).toMatchObject({
        weekDeliveries: 0,
        weekTotalDue: 49,
        balance: 49,
        hasPayableActivity: true,
      });
    });

    it('does not pay a customer stage-2 cancellation', async () => {
      ownerChains({
        cancelled: {
          data: [{ rider_id: 'rider-1', rider_earning: 49, cancellation_stage: 2, utf_at: null }],
          error: null,
        },
        riders: { data: [riderRow], error: null },
      });

      const result = await getWeeklyRiderPayouts();

      expect(result.data![0]).toMatchObject({
        weekDeliveries: 0,
        weekTotalDue: 0,
        hasPayableActivity: false,
      });
    });

    it('pays an owner Unable-to-Fulfil at stage 2', async () => {
      ownerChains({
        cancelled: {
          data: [{
            rider_id: 'rider-1',
            rider_earning: 40,
            cancellation_stage: 2,
            utf_at: '2026-12-12T03:00:00.000Z',
          }],
          error: null,
        },
        riders: { data: [riderRow], error: null },
      });

      const result = await getWeeklyRiderPayouts();

      expect(result.data![0]).toMatchObject({
        weekDeliveries: 0,
        weekTotalDue: 40,
        hasPayableActivity: true,
      });
    });

    it('never pays a return leg', async () => {
      ownerChains({
        returns: {
          data: [{ rider_id: 'rider-1', status: 'returned', penalty_amount: 0 }],
          error: null,
        },
        riders: { data: [riderRow], error: null },
      });

      const result = await getWeeklyRiderPayouts();

      expect(result.data![0]).toMatchObject({
        weekDeliveries: 0,
        weekTotalDue: 0,
        hasPayableActivity: false,
      });
    });

    it('does not mark a penalty-only week payable', async () => {
      ownerChains({
        returns: {
          data: [{ rider_id: 'rider-1', status: 'force_closed', penalty_amount: 100 }],
          error: null,
        },
        riders: { data: [riderRow], error: null },
      });

      const result = await getWeeklyRiderPayouts();

      expect(result.data![0]).toMatchObject({
        weekDeliveries: 0,
        weekTotalDue: -100,
        hasPayableActivity: false,
      });
    });

    it('returns no rows for an empty week', async () => {
      ownerChains({});

      const result = await getWeeklyRiderPayouts();

      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('should return empty array when no orders exist', async () => {
      mocks.mockOrder.mockResolvedValueOnce({ data: [], error: null });

      const result = await getWeeklyRiderPayouts();
      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('should return empty array when orders is null', async () => {
      mocks.mockOrder.mockResolvedValueOnce({ data: null, error: null });

      const result = await getWeeklyRiderPayouts();
      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('should return rider payouts grouped by rider', async () => {
      const mockOrders = [
        { rider_id: 'rider-1', rider_earning: 500, distance_km: 3.0, delivered_at: '2026-05-31T10:00:00.000Z' },
        { rider_id: 'rider-1', rider_earning: 600, distance_km: 8.0, delivered_at: '2026-05-31T14:00:00.000Z' },
        { rider_id: 'rider-2', rider_earning: 400, distance_km: 2.0, delivered_at: '2026-05-31T12:00:00.000Z' },
      ];
      const mockRiders = [
        { id: 'rider-1', name: 'Rider A', phone: '1111111111' },
        { id: 'rider-2', name: 'Rider B', phone: '2222222222' },
      ];

      mocks.mockOrder.mockResolvedValueOnce({ data: mockOrders, error: null });
      mocks.mockIn.mockResolvedValueOnce({ data: mockRiders, error: null });

      const result = await getWeeklyRiderPayouts();
      const payouts = result.data!;
      expect(payouts.length).toBe(2);
      expect(payouts[0].riderName).toBe('Rider A');
      expect(payouts[0].weekDeliveries).toBe(2);
      expect(payouts[0].weekTotalDue).toBe(1100);
      expect(payouts[1].riderName).toBe('Rider B');
      expect(payouts[1].weekDeliveries).toBe(1);
      expect(payouts[1].weekTotalDue).toBe(400);
    });

    it('should handle orders without distance_km', async () => {
      const mockOrders = [
        { rider_id: 'rider-1', rider_earning: 500, distance_km: null, delivered_at: '2026-05-31T10:00:00.000Z' },
      ];
      const mockRiders = [{ id: 'rider-1', name: 'Rider A', phone: '1111111111' }];

      mocks.mockOrder.mockResolvedValueOnce({ data: mockOrders, error: null });
      mocks.mockIn.mockResolvedValueOnce({ data: mockRiders, error: null });

      const result = await getWeeklyRiderPayouts();
      expect(result.data![0].weekDeliveryFees).toBe(500);
      expect(result.data![0].weekPickupPay).toBe(0);
    });

    it('should handle rider with no name/phone gracefully', async () => {
      const mockOrders = [
        { rider_id: 'rider-unknown', rider_earning: 300, distance_km: 1.5, delivered_at: '2026-05-31T10:00:00.000Z' },
      ];

      mocks.mockOrder.mockResolvedValueOnce({ data: mockOrders, error: null });
      mocks.mockIn.mockResolvedValueOnce({ data: [], error: null });

      const result = await getWeeklyRiderPayouts();
      expect(result.data![0].riderName).toBe('Unknown');
      expect(result.data![0].riderPhone).toBe('');
    });

    it('does not add a nightly bonus to the weekly payout', async () => {
      const mockOrders = Array.from({ length: 6 }, () => ({
        rider_id: 'rider-1', rider_earning: 50, distance_km: 2.0, delivered_at: '2026-05-31T10:00:00.000Z',
      })).concat(
        Array.from({ length: 4 }, () => ({
          rider_id: 'rider-1', rider_earning: 50, distance_km: 2.0, delivered_at: '2026-05-30T10:00:00.000Z',
        }))
      );
      const mockRiders = [{ id: 'rider-1', name: 'Slab Rider', phone: '9999999999' }];

      mocks.mockOrder.mockResolvedValueOnce({ data: mockOrders, error: null });
      mocks.mockIn.mockResolvedValueOnce({ data: mockRiders, error: null });

      const result = await getWeeklyRiderPayouts();
      const payout = result.data![0];
      expect(payout.weekBonus).toBe(0);
      expect(payout.weekDeliveries).toBe(10);
      expect(payout.weekTotalDue).toBe(500);
    });

    it('pays both stops of a batch in full', async () => {
      const mockOrders = [
        { rider_id: 'rider-1', rider_earning: 53, distance_km: 3.5, delivered_at: '2026-05-31T10:00:00.000Z', batch_id: 'batch-abc' },
        { rider_id: 'rider-1', rider_earning: 41, distance_km: 2.0, delivered_at: '2026-05-31T10:30:00.000Z', batch_id: 'batch-abc' },
      ];
      const mockRiders = [{ id: 'rider-1', name: 'Batch Rider', phone: '7777777777' }];

      mocks.mockOrder.mockResolvedValueOnce({ data: mockOrders, error: null });
      mocks.mockIn.mockResolvedValueOnce({ data: mockRiders, error: null });

      const result = await getWeeklyRiderPayouts();
      const payout = result.data![0];
      expect(payout.weekDeliveries).toBe(2);
      expect(payout.weekBonus).toBe(0);
      expect(payout.weekTotalDue).toBe(94);
      expect(payout.weekDeliveryFees).toBe(94);
      expect(payout.weekPickupPay).toBe(0);
    });

    it('should include settlement status for already-settled riders', async () => {
      // Use mockImplementation to handle multiple tables properly
      const mockOrders = [
        { rider_id: 'rider-1', rider_earning: 300, distance_km: 2.0, delivered_at: '2026-06-16T10:00:00.000Z' },
        { rider_id: 'rider-2', rider_earning: 400, distance_km: 2.0, delivered_at: '2026-06-16T12:00:00.000Z' },
      ];
      const mockRiders = [
        { id: 'rider-1', name: 'Settled Rider', phone: '1111111111' },
        { id: 'rider-2', name: 'Unsettled Rider', phone: '2222222222' },
      ];
      const mockSettlements = [
        { rider_id: 'rider-1', week_start: '2026-06-15', total_amount: 300 },
      ];

      const ordersChain = {
        select: () => ordersChain,
        is: () => ordersChain,
        eq: () => ordersChain,
        not: () => ordersChain,
        in: () => ordersChain,
        gte: () => ordersChain,
        lte: () => Promise.resolve({ data: [], error: null }),
        order: () => Promise.resolve({ data: mockOrders, error: null }),
      };

      const settlementChain = {
        select: () => settlementChain,
        in: () => settlementChain,
        eq: () => settlementChain,
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          Promise.resolve({ data: mockSettlements, error: null }).then(resolve, reject),
      };

      const ridersChain = {
        select: () => ridersChain,
        in: () => Promise.resolve({ data: mockRiders, error: null }),
      };

      const emptyReturnsChain = {
        select: () => emptyReturnsChain,
        eq: () => emptyReturnsChain,
        in: () => emptyReturnsChain,
        gte: () => Promise.resolve({ data: [], error: null }),
      };

      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'orders') return ordersChain;
        if (table === 'order_returns') return emptyReturnsChain;
        if (table === 'rider_settlements') return settlementChain;
        if (table === 'riders') return ridersChain;
        return {};
      });

      const result = await getWeeklyRiderPayouts();
      expect(result.success).toBe(true);
      const payouts = result.data!;
      expect(payouts.length).toBe(2);

      const settled = payouts.find(p => p.riderId === 'rider-1')!;
      expect(settled.isSettled).toBe(true);
      expect(settled.weekTotalDue).toBeGreaterThan(0);

      const unsettled = payouts.find(p => p.riderId === 'rider-2')!;
      expect(unsettled.isSettled).toBe(false);
    });

    it('returns remainingDue = weekTotalDue - settledAmount (F6)', async () => {
      const mockOrders = [
        { rider_id: 'r1', rider_earning: 1100, distance_km: null, delivered_at: '2026-06-16T10:00:00.000Z' },
      ];
      const mockRiders = [{ id: 'r1', name: 'Rider One', phone: '1111111111' }];
      const mockSettlements = [
        { rider_id: 'r1', week_start: '2026-06-15', total_amount: 1000 },
      ];

      const ordersChain = {
        select: () => ordersChain,
        is: () => ordersChain,
        eq: () => ordersChain,
        not: () => ordersChain,
        in: () => ordersChain,
        gte: () => ordersChain,
        lte: () => Promise.resolve({ data: [], error: null }),
        order: () => Promise.resolve({ data: mockOrders, error: null }),
      };

      const settlementChain = {
        select: () => settlementChain,
        in: () => settlementChain,
        eq: () => settlementChain,
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          Promise.resolve({ data: mockSettlements, error: null }).then(resolve, reject),
      };

      const ridersChain = {
        select: () => ridersChain,
        in: () => Promise.resolve({ data: mockRiders, error: null }),
      };

      const emptyReturnsChain = {
        select: () => emptyReturnsChain,
        eq: () => emptyReturnsChain,
        in: () => emptyReturnsChain,
        gte: () => Promise.resolve({ data: [], error: null }),
      };

      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'orders') return ordersChain;
        if (table === 'order_returns') return emptyReturnsChain;
        if (table === 'rider_settlements') return settlementChain;
        if (table === 'riders') return ridersChain;
        return {};
      });

      const result = await getWeeklyRiderPayouts();
      const payout = result.data!.find(p => p.riderId === 'r1')!;
      // weekTotalDue 1100 (earnings 1100 + bonus 0), settled 1000 => remaining 100
      expect(payout.balance).toBe(100);
    });

    it('deducts penalties and never pays a return leg', async () => {
      const mockOrders = [
        { rider_id: 'rider-1', rider_earning: 167, distance_km: 2.0, delivered_at: '2026-06-16T10:00:00.000Z' },
      ];
      const mockCancelled = [
        { rider_id: 'rider-1', rider_earning: 49, cancellation_stage: 3, utf_at: null },
      ];
      const mockReturns = [
        { rider_id: 'rider-1', status: 'returned', penalty_amount: 410 },
      ];
      const mockSettlements = [
        { rider_id: 'rider-1', total_amount: 69, settled_at: '2026-11-06T12:25:51.000Z' },
      ];

      const deliveredChain = {
        select: () => deliveredChain,
        is: () => deliveredChain,
        eq: () => deliveredChain,
        not: () => deliveredChain,
        gte: () => deliveredChain,
        order: () => Promise.resolve({ data: mockOrders, error: null }),
      };
      const cancelledChain = {
        select: () => cancelledChain,
        is: () => cancelledChain,
        eq: () => cancelledChain,
        not: () => cancelledChain,
        in: () => cancelledChain,
        gte: () => cancelledChain,
        lte: () => Promise.resolve({ data: mockCancelled, error: null }),
      };
      const returnsChain = {
        select: () => returnsChain,
        eq: () => returnsChain,
        in: () => returnsChain,
        gte: () => Promise.resolve({ data: mockReturns, error: null }),
        lte: () => Promise.resolve({ data: mockReturns, error: null }),
      };
      const settlementChain = {
        select: () => settlementChain,
        eq: () => settlementChain,
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          Promise.resolve({ data: mockSettlements, error: null }).then(resolve, reject),
      };
      const ridersChain = {
        select: () => ridersChain,
        in: () => Promise.resolve({ data: [{ id: 'rider-1', name: 'Rider One', phone: '1' }], error: null }),
      };

      let ordersCall = 0;
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'orders') {
          ordersCall += 1;
          return ordersCall === 1 ? deliveredChain : cancelledChain;
        }
        if (table === 'order_returns') return returnsChain;
        if (table === 'rider_settlements') return settlementChain;
        if (table === 'riders') return ridersChain;
        return {};
      });

      const result = await getWeeklyRiderPayouts();
      const payout = result.data!.find((p) => p.riderId === 'rider-1')!;

      expect(payout.weekDeliveries).toBe(1);
      expect(payout.weekTotalDue).toBe(167 + 49 - 410);
      expect(payout.penaltyTotal).toBe(410);
      expect(payout.settledAmount).toBe(69);
      expect(payout.settledAt).toBe('2026-11-06T12:25:51.000Z');
      expect(payout.balance).toBe(-194 - 69);
      expect(payout.isSettled).toBe(false);
    });
  });

  describe('toggleOnlineStatus', () => {
    it('writes delivery_enabled on app_settings (canonical toggle, spec D1)', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: { delivery_enabled: true }, error: null });
      const result = await toggleOnlineStatus(true);
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ delivery_enabled: true })
      );
      expect(mocks.mockEq).toHaveBeenCalledWith('id', 'global');
    });

    it('turns delivery off', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: { delivery_enabled: false }, error: null });
      const result = await toggleOnlineStatus(false);
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ delivery_enabled: false })
      );
    });

    it('rejects unauthenticated', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await toggleOnlineStatus(true);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should return error on DB failure', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'DB error' } });

      const result = await toggleOnlineStatus(true);
      expect(result.success).toBe(false);
      expect(result.error).toBe('DB error');
    });
  });

  describe('updatePrepTime', () => {
    const asPathTenant = () =>
      requestTenantMocks.mockGetRequestTenant.mockResolvedValue({
        kind: 'path',
        tenant: { id: 'tenant-1', slug: 'demo', name: 'Demo', status: 'active', timezone: 'Asia/Kolkata', currency: 'INR' },
      });

    it('writes prep time to the path tenant settings row', async () => {
      asPathTenant();

      const result = await updatePrepTime(25);
      expect(result.success).toBe(true);
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({
          restaurant_id: 'tenant-1',
          prep_time_minutes: 25,
          updated_at: expect.any(String),
        }),
        'restaurant_id',
      );
    });

    it('fails closed on an invalid slug instead of writing the deployment singleton', async () => {
      requestTenantMocks.mockGetRequestTenant.mockResolvedValue({
        kind: 'invalid',
        error: 'Unknown restaurant: nope',
      });

      const result = await updatePrepTime(25);
      expect(result).toEqual({ success: false, error: 'Unknown restaurant' });
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('keeps the legacy deployment bridge on apex', async () => {
      mocks.mockEq.mockResolvedValueOnce({ error: null });

      const result = await updatePrepTime(25);
      expect(result.success).toBe(true);
      expect(mocks.mockFrom).toHaveBeenCalledWith('restaurant_settings');
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ prep_time_minutes: 25 })
      );
      expect(mocks.mockEq).toHaveBeenCalledWith('id', 1);
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
    });

    it('should reject without admin session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await updatePrepTime(25);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
    });

    it('should reject negative prep time', async () => {
      const result = await updatePrepTime(-5);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Prep time must be between 5 and 120 minutes.');
    });

    it('should reject prep time of zero', async () => {
      const result = await updatePrepTime(0);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Prep time must be between 5 and 120 minutes.');
    });

    it('should reject prep time exceeding 120 minutes', async () => {
      const result = await updatePrepTime(999);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Prep time must be between 5 and 120 minutes.');
    });

    it('should accept boundary values (5 and 120)', async () => {
      asPathTenant();
      const result5 = await updatePrepTime(5);
      expect(result5.success).toBe(true);

      const result120 = await updatePrepTime(120);
      expect(result120.success).toBe(true);
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledTimes(2);
    });

    it('should return the tenant write error', async () => {
      asPathTenant();
      tenantMocks.mockTenantUpsert.mockResolvedValueOnce({ error: { message: 'Update failed' } });

      const result = await updatePrepTime(25);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Update failed');
    });
  });

  describe('recoverStuckRefunds', () => {
    it('should reject without admin session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await recoverStuckRefunds();
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should return zero recovered when no stuck refunds exist', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [], error: null }),
          }),
        })
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [], error: null }) }),
          }),
        });

      const result = await recoverStuckRefunds();
      expect(result.success).toBe(true);
      expect(result.recovered).toBe(0);
    });

    it('should recover stuck refund when Razorpay confirms refund exists', async () => {
      const stuckOrder = { id: 'order-1', razorpay_payment_id: 'pay_abc123', total_amount: 500 };

      mocks.mockFrom
        .mockReturnValueOnce({ // query stuck orders
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [stuckOrder], error: null }),
          }),
        })
        .mockReturnValueOnce({ // update to refunded
          update: mocks.mockUpdate.mockReturnValueOnce({
            eq: () => Promise.resolve({ error: null, count: 1 }),
          }),
        })
        .mockReturnValueOnce({ // stale sweep empty
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [], error: null }) }),
          }),
        });

      razorpayMocks.payments.fetch.mockResolvedValueOnce({
        id: 'pay_abc123',
        amount: 50000,
        amount_refunded: 50000,
      });

      const result = await recoverStuckRefunds();
      expect(result.success).toBe(true);
      expect(result.recovered).toBe(1);
      expect(razorpayMocks.payments.fetch).toHaveBeenCalledWith('pay_abc123');
    });

    it('should revert to paid when Razorpay has no refund', async () => {
      const stuckOrder = { id: 'order-2', razorpay_payment_id: 'pay_xyz789', total_amount: 300 };

      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [stuckOrder], error: null }),
          }),
        })
        .mockReturnValueOnce({ // revert to paid
          update: mocks.mockUpdate.mockReturnValueOnce({
            eq: () => Promise.resolve({ error: null, count: 1 }),
          }),
        })
        .mockReturnValueOnce({ // stale sweep empty
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [], error: null }) }),
          }),
        });

      razorpayMocks.payments.fetch.mockResolvedValueOnce({
        id: 'pay_xyz789',
        amount: 30000,
        amount_refunded: 0,
      });

      const result = await recoverStuckRefunds();
      expect(result.success).toBe(true);
      expect(result.recovered).toBe(0);
      expect(result.reverted).toBe(1);
    });

    it('should sweep stale requires_refund orders: auto-refund via Razorpay and mark refunded', async () => {
      const staleOrder = {
        id: 'order-rr1',
        razorpay_payment_id: 'pay_rr1',
        total_amount: 500,
        order_status: 'cancelled',
        delivered_at: null,
      };

      // 1st from(): sweep refund_processing (empty)
      // 2nd from(): sweep requires_refund (one stale order)
      // 3rd from(): atomic claim requires_refund -> refund_processing (won)
      // 4th from(): mark refunded after Razorpay refund
      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [], error: null }),
          }),
        })
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [staleOrder], error: null }) }),
          }),
        })
        .mockReturnValueOnce({
          update: mocks.mockUpdate.mockReturnValueOnce({
            eq: () => ({
              eq: () => ({
                select: () => ({
                  single: () => Promise.resolve({ data: { id: 'order-rr1' }, error: null }),
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: mocks.mockUpdate.mockReturnValueOnce({
            eq: () => Promise.resolve({ error: null, count: 1 }),
          }),
        });

      razorpayMocks.payments.fetch.mockResolvedValueOnce({
        id: 'pay_rr1',
        amount: 50000,
        amount_refunded: 0,
      });
      razorpayMocks.payments.refund.mockResolvedValueOnce({
        id: 'rfnd_rr1',
        amount: 50000,
        status: 'processed',
      });

      const result = await recoverStuckRefunds();
      expect(result.success).toBe(true);
      expect(result.autoRefunded).toBe(1);
      expect(razorpayMocks.payments.refund).toHaveBeenCalledWith('pay_rr1', { amount: 50000, speed: 'normal' });
      expect(mocks.mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ payment_status: 'refunded', refund_status: 'refunded', refunded_amount: 500 }), { count: 'exact' });
    });

    it('refunds the stored partial cancellation amount for a stale order', async () => {
      const staleOrder = {
        id: 'order-partial',
        razorpay_payment_id: 'pay_partial',
        total_amount: 500,
        cancellation_refund_amount: 190.48,
        order_status: 'cancelled',
        delivered_at: null,
      };

      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [], error: null }),
          }),
        })
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [staleOrder], error: null }) }),
          }),
        })
        .mockReturnValueOnce({
          update: mocks.mockUpdate.mockReturnValueOnce({
            eq: () => ({
              eq: () => ({
                select: () => ({
                  single: () => Promise.resolve({ data: { id: 'order-partial' }, error: null }),
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: mocks.mockUpdate.mockReturnValueOnce({
            eq: () => Promise.resolve({ error: null, count: 1 }),
          }),
        });

      razorpayMocks.payments.fetch.mockResolvedValueOnce({
        id: 'pay_partial',
        amount: 50000,
        amount_refunded: 0,
      });
      razorpayMocks.payments.refund.mockResolvedValueOnce({
        id: 'rfnd_partial',
        amount: 19048,
        status: 'processed',
      });

      const result = await recoverStuckRefunds();

      expect(result.success).toBe(true);
      expect(result.autoRefunded).toBe(1);
      expect(razorpayMocks.payments.refund).toHaveBeenCalledWith(
        'pay_partial',
        { amount: 19048, speed: 'normal' },
      );
    });

    it('P4: never auto-refunds a delivered order flagged requires_refund', async () => {
      const deliveredOrder = {
        id: 'order-delivered',
        razorpay_payment_id: 'pay_delivered',
        total_amount: 500,
        order_status: 'delivered',
        delivered_at: new Date().toISOString(),
      };

      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [], error: null }),
          }),
        })
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [deliveredOrder], error: null }) }),
          }),
        });

      const result = await recoverStuckRefunds();
      expect(result.success).toBe(true);
      expect(result.autoRefunded).toBe(0);
      expect(result.held).toBe(1);
      expect(razorpayMocks.payments.refund).not.toHaveBeenCalled();
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('P11: a cancelled refund claim with no provider refund is re-flagged, never restored to paid', async () => {
      const cancelledStuck = {
        id: 'order-cancelled',
        razorpay_payment_id: 'pay_cancelled',
        total_amount: 500,
        order_status: 'cancelled',
        delivered_at: null,
      };

      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [cancelledStuck], error: null }),
          }),
        })
        .mockReturnValueOnce({
          update: mocks.mockUpdate.mockReturnValueOnce({
            eq: () => Promise.resolve({ error: null, count: 1 }),
          }),
        })
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [], error: null }) }),
          }),
        });

      razorpayMocks.payments.fetch.mockResolvedValueOnce({
        id: 'pay_cancelled',
        amount: 50000,
        amount_refunded: 0,
      });

      const result = await recoverStuckRefunds();
      expect(result.success).toBe(true);
      expect(result.held).toBe(1);
      expect(result.reverted).toBe(0);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        { payment_status: 'requires_refund' },
        { count: 'exact' }
      );
      expect(mocks.mockUpdate).not.toHaveBeenCalledWith(
        { payment_status: 'paid' },
        { count: 'exact' }
      );
    });

    it('should skip fresh requires_refund orders (within the grace window)', async () => {
      // 1st from(): sweep refund_processing (empty)
      // 2nd from(): sweep requires_refund (fresh order — filtered out by the query)
      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [], error: null }),
          }),
        })
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [], error: null }) }),
          }),
        });

      const result = await recoverStuckRefunds();
      expect(result.success).toBe(true);
      expect(result.autoRefunded).toBe(0);
      expect(razorpayMocks.payments.refund).not.toHaveBeenCalled();
    });

    it('should flag requires_refund for manual follow-up when the auto sweep refund fails', async () => {
      const staleOrder = {
        id: 'order-rr2',
        razorpay_payment_id: 'pay_rr2',
        total_amount: 250,
        order_status: 'cancelled',
        delivered_at: null,
      };

      // 1st from(): sweep refund_processing (empty)
      // 2nd from(): sweep requires_refund (one stale order)
      // 3rd from(): atomic claim requires_refund -> refund_processing (won)
      // 4th from(): keep requires_refund (refund call failed)
      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [], error: null }),
          }),
        })
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [staleOrder], error: null }) }),
          }),
        })
        .mockReturnValueOnce({
          update: mocks.mockUpdate.mockReturnValueOnce({
            eq: () => ({
              eq: () => ({
                select: () => ({
                  single: () => Promise.resolve({ data: { id: 'order-rr2' }, error: null }),
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: mocks.mockUpdate.mockReturnValueOnce({
            eq: () => Promise.resolve({ error: null, count: 1 }),
          }),
        });

      razorpayMocks.payments.fetch.mockResolvedValueOnce({
        id: 'pay_rr2',
        amount: 25000,
        amount_refunded: 0,
      });
      razorpayMocks.payments.refund.mockRejectedValueOnce(new Error('Razorpay down'));

      const result = await recoverStuckRefunds();
      expect(result.success).toBe(true);
      expect(result.autoRefunded).toBe(0);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ payment_status: 'requires_refund' }, { count: 'exact' });
    });

    it('HUNT-014: provider fetch failure keeps refund_processing (never reverts to paid)', async () => {
      const stuckOrder = { id: 'order-3', razorpay_payment_id: 'pay_down', total_amount: 300 };

      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [stuckOrder], error: null }),
          }),
        })
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [], error: null }) }),
          }),
        });

      razorpayMocks.payments.fetch.mockRejectedValueOnce(new Error('provider down'));

      const result = await recoverStuckRefunds();
      expect(result.success).toBe(true);
      expect(result.reverted).toBe(0);
      expect(result.recovered).toBe(0);
      // No status write happened for the stuck order: it stays refund_processing.
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });
  });

  describe('getBatchRecommendations', () => {
    beforeEach(() => {
      // Slug-routed dashboard: path tenant scopes every advisory read.
      requestTenantMocks.mockGetRequestTenant.mockResolvedValue({
        kind: 'path',
        tenant: { id: 'tenant-1', slug: 'demo', name: 'Demo', status: 'active', timezone: 'Asia/Kolkata', currency: 'INR' },
      });
    });
    const ORDER_A_ID = '11111111-2222-3333-4444-555555555555';
    const ORDER_B_ID = '22222222-3333-4444-5555-666666666666';
    const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    const orderBRow = {
      id: ORDER_B_ID,
      order_status: 'ready',
      rider_id: null,
      batch_id: null,
      lat: 24.806,
      lng: 85.026,
      distance_km: 2.2,
      duration_seconds: 480,
      prep_deadline: '2099-01-01T00:00:00.000Z',
      rider_accepted_at: null,
      food_ready_at: null,
      restaurant_id: 'tenant-1',
    };
    const anchorRow = {
      id: ORDER_A_ID,
      order_status: 'ready',
      rider_id: RIDER_ID,
      batch_id: null,
      lat: 24.80,
      lng: 85.02,
      distance_km: 1.5,
      duration_seconds: 300,
      prep_deadline: '2099-01-01T00:00:00.000Z',
      rider_accepted_at: '2026-05-31T10:00:00.000Z',
      food_ready_at: null,
      restaurant_id: 'tenant-1',
    };
    const riderRow = {
      id: RIDER_ID,
      name: 'Rider X',
      current_location: { lat: 24.791, lng: 85.011 },
      is_online: true,
      is_active: true,
    };

    // candidates: select → eq('restaurant_id') → eq('order_status') → is × 4(promise)
    const candidatesChain = (data: unknown) => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            is: () => ({
              is: () => ({
                is: () => ({
                  is: () => Promise.resolve({ data, error: null }),
                }),
              }),
            }),
          }),
        }),
      }),
    });
    // anchors: select → eq('restaurant_id') → in → not → is → is(promise)
    const anchorsChain = (data: unknown) => ({
      select: () => ({
        eq: () => ({
          in: () => ({
            not: () => ({
              is: () => ({
                is: () => Promise.resolve({ data, error: null }),
              }),
            }),
          }),
        }),
      }),
    });
    // riders: select → in(promise)
    const ridersChain = (data: unknown) => ({
      select: () => ({
        in: () => Promise.resolve({ data, error: null }),
      }),
    });

    it('should reject without admin session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await getBatchRecommendations();
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should return empty array when no B-candidates exist', async () => {
      mocks.mockFrom.mockReturnValueOnce(candidatesChain([]));

      const result = await getBatchRecommendations();
      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('should return a recommendation wiring engine output for a batchable pair', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(candidatesChain([orderBRow]))
        .mockReturnValueOnce(anchorsChain([anchorRow]))
        .mockReturnValueOnce(ridersChain([riderRow]));

      const result = await getBatchRecommendations();
      expect(result.success).toBe(true);
      expect(tripMocks.getGoogleMapsRouteMatrixData).not.toHaveBeenCalled();
      expect(result.data).toHaveLength(1);
      const rec = result.data![0];
      expect(rec.orderBId).toBe(ORDER_B_ID);
      expect(rec.orderAId).toBe(ORDER_A_ID);
      expect(rec.riderId).toBe(RIDER_ID);
      expect(rec.riderName).toBe('Rider X');
      expect(typeof rec.tripKm).toBe('number');
      expect(rec.tripKm).toBeGreaterThan(0);
    });

    it('should return empty when the anchor rider is offline', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(candidatesChain([orderBRow]))
        .mockReturnValueOnce(anchorsChain([anchorRow]))
        .mockReturnValueOnce(ridersChain([{ ...riderRow, is_online: false }]));

      const result = await getBatchRecommendations();
      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('should price the chip from the real Google route — trip ETA misses promise is suppressed (fail closed)', async () => {
      const farOrder = { ...orderBRow, lat: 24.95, lng: 85.15, distance_km: 8, duration_seconds: 1300 };
      mocks.mockFrom
        .mockReturnValueOnce(candidatesChain([farOrder]))
        .mockReturnValueOnce(anchorsChain([anchorRow]))
        .mockReturnValueOnce(ridersChain([riderRow]));

      const result = await getBatchRecommendations();
      expect(result.success).toBe(true);
      expect(tripMocks.getGoogleMapsRouteMatrixData).not.toHaveBeenCalled();
      expect(result.data).toEqual([]);
    });

    it('should suppress chips when trip ETA misses stop-2 promise', async () => {
      const farOrder = { ...orderBRow, lat: 24.95, lng: 85.15, distance_km: 8, duration_seconds: 1300 };
      mocks.mockFrom
        .mockReturnValueOnce(candidatesChain([farOrder]))
        .mockReturnValueOnce(anchorsChain([anchorRow]))
        .mockReturnValueOnce(ridersChain([riderRow]));

      const result = await getBatchRecommendations();
      expect(result.success).toBe(true);
      expect(tripMocks.getGoogleMapsRouteMatrixData).not.toHaveBeenCalled();
      expect(result.data).toEqual([]);
    });

    it('BUG-017: matrix unavailable falls back to haversine estimate so still batchable (advisory)', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(candidatesChain([{ ...orderBRow, distance_km: null }]))
        .mockReturnValueOnce(anchorsChain([anchorRow]))
        .mockReturnValueOnce(ridersChain([riderRow]));

      const result = await getBatchRecommendations();
      expect(result.success).toBe(true);
      expect(tripMocks.getGoogleMapsRouteMatrixData).not.toHaveBeenCalled();
      // fallback estimate for these coords is ~3.12km and still within promise, so advisory chip appears
      expect(result.data).toHaveLength(1);
      expect(result.data![0].orderBId).toBe(ORDER_B_ID);
    });

    it('chip suppression on ETA miss via estimate fallback still holds', async () => {
      // use far coordinates so even estimate is infeasible
      const farOrder = { ...orderBRow, lat: 24.95, lng: 85.15, distance_km: 8, duration_seconds: 1300 };
      const farAnchor = { ...anchorRow, lat: 24.80, lng: 85.02 };
      mocks.mockFrom
        .mockReturnValueOnce(candidatesChain([farOrder]))
        .mockReturnValueOnce(anchorsChain([farAnchor]))
        .mockReturnValueOnce(ridersChain([riderRow]));
      // matrix returns null, fallback estimate: resto->far ~25km, trip ~27km => ~4400s >> promise => suppressed
      tripMocks.getGoogleMapsRouteMatrixData.mockResolvedValueOnce(null);

      const result = await getBatchRecommendations();
      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('getBatchRecommendations excludes Rapido-booked orders', async () => {
      const isSpy = vi.fn();
      const promise = Object.assign(Promise.resolve({ data: [], error: null }), { is: isSpy }) as unknown as Promise<{ data: unknown; error: unknown }> & { is: typeof isSpy };
      isSpy.mockReturnValue(promise as unknown as ReturnType<typeof isSpy>);
      const spyChain = {
        select: () => ({
          eq: () => ({
            eq: () => ({
              is: isSpy,
            }),
          }),
        }),
      };
      mocks.mockFrom.mockReturnValueOnce(spyChain as unknown as ReturnType<typeof mocks.mockFrom>);

      await getBatchRecommendations();

      expect(isSpy).toHaveBeenCalledWith('rapido_booked_at', null);
    });

    it('V2.9: never recommends combining orders from different restaurants', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(candidatesChain([orderBRow]))
        .mockReturnValueOnce(anchorsChain([{ ...anchorRow, restaurant_id: 'tenant-2' }]))
        .mockReturnValueOnce(ridersChain([riderRow]));

      const result = await getBatchRecommendations();
      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });
  });

  describe('combineAndDispatch', () => {
    const ORDER_A_ID = '11111111-2222-3333-4444-555555555555';
    const ORDER_B_ID = '22222222-3333-4444-5555-666666666666';
    const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    const orderARow = {
      id: ORDER_A_ID,
      order_status: 'ready',
      rider_id: RIDER_ID,
      batch_id: null,
      lat: 24.80,
      lng: 85.02,
      distance_km: 1.5,
      duration_seconds: 300,
      prep_deadline: '2099-01-01T00:00:00.000Z',
      rider_accepted_at: '2026-05-31T10:00:00.000Z',
      food_ready_at: null,
      delivery_fee: 99,
      rider_earning: 24,
      rider_base_pay: 24,
      eta_minutes: 10,
      restaurant_id: 'tenant-1',
    };
    const orderBRow = {
      id: ORDER_B_ID,
      order_status: 'ready',
      rider_id: null,
      batch_id: null,
      lat: 24.806,
      lng: 85.026,
      distance_km: 2.2,
      duration_seconds: 480,
      prep_deadline: '2099-01-01T00:00:00.000Z',
      rider_accepted_at: null,
      food_ready_at: null,
      delivery_fee: 99,
      rider_earning: 36,
      rider_base_pay: 36,
      eta_minutes: 12,
      restaurant_id: 'tenant-1',
    };
    const riderRow = {
      id: RIDER_ID,
      name: 'Rider X',
      phone: '9999999999',
      current_location: { lat: 24.791, lng: 85.011 },
      is_online: true,
      is_active: true,
      rider_memberships: [{ id: 'membership-1', restaurant_id: 'tenant-1', status: 'active' }],
    };
    const tripRoute = {
      distanceKm: 3.2,
      durationSeconds: 600,
      legs: [
        { distanceKm: 1.5, durationSeconds: 300 },
        { distanceKm: 1.7, durationSeconds: 300 },
      ],
    };

    it('should reject invalid order IDs', async () => {
      const result = await combineAndDispatch('not-a-uuid', ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid order ID');
    });

    it('should reject batching an order with itself', async () => {
      const result = await combineAndDispatch(ORDER_A_ID, ORDER_A_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Cannot batch an order with itself');
    });

    it('V2.9: should reject combining orders from different restaurants', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: { ...orderBRow, restaurant_id: 'tenant-2' }, error: null });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/different restaurants/i);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('V2.9: should reject combining orders belonging to another restaurant', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { ...orderARow, restaurant_id: 'tenant-2' }, error: null })
        .mockResolvedValueOnce({ data: { ...orderBRow, restaurant_id: 'tenant-2' }, error: null });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/do not belong to this restaurant/i);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('should reject when Order A is not held by a rider', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { ...orderARow, rider_id: null }, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('A not held by rider');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('should reject when the rider is offline', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: { ...riderRow, is_online: false }, error: null });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Rider is offline or inactive');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('S2-10: rejects a rider whose active membership is at another restaurant', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({
          data: {
            ...riderRow,
            rider_memberships: [{ id: 'membership-2', restaurant_id: 'tenant-2', status: 'active' }],
          },
          error: null,
        });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not an active member/i);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('S2-10: rejects a rider with no active membership at all', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: { ...riderRow, rider_memberships: [] }, error: null });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not an active member/i);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('should block combine when the trip route is unavailable', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce(null);

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Route unavailable');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('reuses the cached trip route for a repeated combine of the same pair within TTL', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null })
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ ...tripRoute, distanceKm: 3.0 });
      mocks.mockRpc.mockResolvedValue({ error: null });

      const first = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      const second = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);

      expect(first.success).toBe(true);
      expect(second.success).toBe(true);
      expect(tripMocks.getGoogleMapsTripRouteData).toHaveBeenCalledTimes(1);
    });

    it('never caches a failed trip lookup so a retry re-validates live', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null })
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      tripMocks.getGoogleMapsTripRouteData
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...tripRoute, distanceKm: 3.0 });
      mocks.mockRpc.mockResolvedValue({ error: null });

      const first = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      const second = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);

      expect(first.success).toBe(false);
      expect(first.error).toContain('Route unavailable');
      expect(second.success).toBe(true);
      expect(tripMocks.getGoogleMapsTripRouteData).toHaveBeenCalledTimes(2);
    });

    it('should block combine when trip ETA misses stop-2 promise', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({
        ...tripRoute,
        distanceKm: 99,
        durationSeconds: 3000,
      });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/miss its promise/i);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('should block combine when stop-2 misses promise (fail closed)', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({
        ...tripRoute,
        distanceKm: 4.0,
        durationSeconds: 3000,
      });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/miss its promise/i);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('should join via join_batch with trip pricing split onto the final stop', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      // 3.0 km: passes the BUG-001 detour guard (≤ 1.4 × 2.2 = 3.08) AND the
      // savings gate (saving = 75 − 71 = 4 > 0). The old 3.2 km fixture
      // violated the 1.4× rule the combine now enforces.
      const successRoute = { ...tripRoute, distanceKm: 3.0 };
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce(successRoute);
      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(true);

      // S2-10 / ADR-0005: each stop is paid its own stored delivery fee.
      expect(mocks.mockRpc).toHaveBeenCalledWith(
        'join_batch',
        expect.objectContaining({
          p_order_a_id: ORDER_A_ID,
          p_order_b_id: ORDER_B_ID,
          p_rider_id: RIDER_ID,
          p_stop_order: [ORDER_A_ID, ORDER_B_ID],
          p_earning_a: 24,
          p_earning_b: 36,
          p_trip_km: successRoute.distanceKm,
          p_batched_eta_min_stop2: 600 / 60,
          p_solo_eta_min_stop2: 480 / 60,
          p_promise_min_stop2: 480 / 60 + 10,
          p_trip_dead_miles: 0,
          p_created_by: 'admin',
        })
      );
      expect(result.data).toEqual(
        expect.objectContaining({
          orderAId: ORDER_A_ID,
          orderBId: ORDER_B_ID,
          riderId: RIDER_ID,
          riderName: 'Rider X',
          tripKm: successRoute.distanceKm,
        })
      );
      expect(typeof result.data!.batchId).toBe('string');
    });

    it('should surface join_batch RPC errors', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderARow, error: null })
        .mockResolvedValueOnce({ data: orderBRow, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ ...tripRoute, distanceKm: 3.0 });
      mocks.mockRpc.mockResolvedValueOnce({ error: { message: 'batch cap exceeded' } });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('batch cap exceeded');
    });

    it('passes the stop order as the canonical A/B — B-first trip sends order B as p_order_a_id', async () => {
      const orderAFar = { ...orderARow, lat: 24.85, lng: 85.07 };
      const orderBNear = { ...orderBRow, lat: 24.791, lng: 85.012 };
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAFar, error: null })
        .mockResolvedValueOnce({ data: orderBNear, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      const successRoute = { ...tripRoute, distanceKm: 3.0, durationSeconds: 600 };
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce(successRoute);
      mocks.mockRpc.mockResolvedValueOnce({ error: null });
      mocks.mockIn.mockResolvedValueOnce({ error: null });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledWith(
        'join_batch',
        expect.objectContaining({
          p_order_a_id: ORDER_B_ID,
          p_order_b_id: ORDER_A_ID,
          p_stop_order: [ORDER_B_ID, ORDER_A_ID],
          p_earning_a: 36,
          p_earning_b: 24,
        }),
      );
    });

    it('rewrites stop-2 distance/eta from the batched trip after joining (F9)', async () => {
      const orderAForF9 = { ...orderARow, duration_seconds: 600 };
      const orderBForF9 = { ...orderBRow, duration_seconds: 720 };
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAForF9, error: null })
        .mockResolvedValueOnce({ data: orderBForF9, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      const f9Route = { ...tripRoute, distanceKm: 3.0, durationSeconds: 1200 };
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce(f9Route);
      mocks.mockRpc.mockResolvedValueOnce({ error: null });
      mocks.mockIn.mockResolvedValueOnce({ error: null });

      await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        { duration_seconds: 1200, eta_minutes: 30 },
        { count: 'exact' },
      );
    });

    it('rounds the batched trip duration before writing stop-2 duration_seconds (T-006 class)', async () => {
      const orderAForRound = { ...orderARow, duration_seconds: 600 };
      const orderBForRound = { ...orderBRow, duration_seconds: 720 };
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAForRound, error: null })
        .mockResolvedValueOnce({ data: orderBForRound, error: null })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({
        ...tripRoute,
        distanceKm: 3.0,
        durationSeconds: 1199.6,
      });
      mocks.mockRpc.mockResolvedValueOnce({ error: null });
      mocks.mockIn.mockResolvedValueOnce({ error: null });

      await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ duration_seconds: 1200 }),
        { count: 'exact' },
      );
    });

    it('applies return pay to stop 2 only and preserves each stop frozen peak pay (#150)', async () => {
      const { getRiderPayoutConfig } = await import('@/lib/riderPayoutConfig');
      vi.mocked(getRiderPayoutConfig).mockResolvedValueOnce({
        perKmRate: 12,
        returnPayEnabled: true,
        returnPayPerKm: 3,
      });
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: { ...orderARow, rider_peak_pay: 15 },
          error: null,
        })
        .mockResolvedValueOnce({
          data: { ...orderBRow, rider_peak_pay: 20 },
          error: null,
        })
        .mockResolvedValueOnce({ data: riderRow, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ ...tripRoute, distanceKm: 3.0 });
      mocks.mockRpc.mockResolvedValueOnce({ error: null });
      mocks.mockIn.mockResolvedValueOnce({ error: null });

      const result = await combineAndDispatch(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(true);
      // Stop 1 (A, 1.5 km): base 24 + return 0 + peak 15 = 39
      // Stop 2 (B, 2.2 km): base 36 + round(2.2 * 3) = 7 + peak 20 = 63
      expect(mocks.mockRpc).toHaveBeenCalledWith(
        'join_batch',
        expect.objectContaining({
          p_earning_a: 39,
          p_base_pay_a: 24,
          p_return_pay_a: 0,
          p_earning_b: 63,
          p_base_pay_b: 36,
          p_return_pay_b: 7,
        }),
      );
    });
  });

  describe('getLostBatchAlerts', () => {
    beforeEach(() => {
      requestTenantMocks.mockGetRequestTenant.mockResolvedValue({
        kind: 'path',
        tenant: { id: 'tenant-1', slug: 'demo', name: 'Demo', status: 'active', timezone: 'Asia/Kolkata', currency: 'INR' },
      });
    });
    it('should return empty array when no held orders exist', async () => {
      mocks.mockIs.mockReturnValueOnce(mocks.mockFrom()).mockReturnValueOnce(mocks.mockFrom()).mockResolvedValueOnce({ data: [], error: null });

      const result = await getLostBatchAlerts();
      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('should return error when session verification fails', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await getLostBatchAlerts();
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('getLostBatchAlerts excludes Rapido-booked orders', async () => {
      const isSpy = vi.fn();
      const promise = Object.assign(Promise.resolve({ data: [], error: null }), { is: isSpy }) as unknown as Promise<{ data: unknown; error: unknown }> & { is: typeof isSpy };
      isSpy.mockReturnValue(promise as unknown as ReturnType<typeof isSpy>);
      const spyChain = {
        select: () => ({
          eq: () => ({
            in: () => ({
              not: () => ({
                is: isSpy,
              }),
            }),
          }),
        }),
      };
      mocks.mockFrom.mockReturnValueOnce(spyChain as unknown as ReturnType<typeof mocks.mockFrom>);

      await getLostBatchAlerts();

      expect(isSpy).toHaveBeenCalledWith('rapido_booked_at', null);
    });
  });

  describe('getAutoCompletedOrders', () => {
    it('P10: returns [] without an admin session and never queries orders', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
      const result = await getAutoCompletedOrders();
      expect(result).toEqual([]);
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('getAutoCompletedOrders queries only recent marked orders', async () => {
      mocks.mockLimit.mockResolvedValueOnce({ data: [], error: null });
      await getAutoCompletedOrders();
      expect(mocks.mockNot).toHaveBeenCalledWith('auto_completed_at', 'is', null);
      expect(mocks.mockGte).toHaveBeenCalledWith('auto_completed_at', expect.any(String));
    });

    it('returns empty array on error', async () => {
      mocks.mockLimit.mockResolvedValueOnce({ data: null, error: { message: 'db error' } } as unknown as { data: null; error: { message: string } });
      const result = await getAutoCompletedOrders();
      expect(result).toEqual([]);
    });

    it('returns data on success', async () => {
      const mockData = [{ id: 'abc-123', auto_completed_at: new Date().toISOString() }];
      mocks.mockLimit.mockResolvedValueOnce({ data: mockData, error: null });
      const result = await getAutoCompletedOrders();
      expect(result).toEqual(mockData);
    });
  });

  describe('getRestaurantSettings (per-tenant settings round-trip)', () => {
    it('returns the fee, hours, and prep time for the path tenant', async () => {
      requestTenantMocks.mockGetRequestTenant.mockResolvedValue({
        kind: 'path',
        tenant: { id: 'tenant-1', slug: 'demo', name: 'Demo', status: 'active', timezone: 'Asia/Kolkata', currency: 'INR' },
      });
      mocks.mockSingle.mockResolvedValueOnce({
        data: {
          auto_reject_minutes: 15,
          min_order_amount: 199,
          open_time: '08:00:00',
          close_time: '20:00:00',
          prep_time_minutes: 10,
        },
        error: null,
      });
      tenantMocks.mockTenantMaybeSingle.mockResolvedValueOnce({
        data: {
          auto_reject_minutes: 15,
          cancellation_fee_type: 'percentage',
          cancellation_fee: 40,
          min_order_amount: 199,
          open_time: '09:30:00',
          close_time: '22:45:00',
          prep_time_minutes: 35,
        },
        error: null,
      });

      const result = await getRestaurantSettings();

      expect(result).toMatchObject({
        success: true,
        data: {
          cancellation_fee_type: 'percentage',
          cancellation_fee: 40,
          min_order_amount: 199,
          open_time: '09:30:00',
          close_time: '22:45:00',
          prep_time_minutes: 35,
        },
      });
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(tenantMocks.mockTenantSelect).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.stringContaining('cancellation_fee_type'),
      );
      expect(tenantMocks.mockTenantSelect).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.stringContaining('open_time'),
      );
    });

    it('fails closed on an invalid slug instead of reading the deployment row', async () => {
      requestTenantMocks.mockGetRequestTenant.mockResolvedValue({
        kind: 'invalid',
        error: 'Unknown restaurant: nope',
      });

      await expect(getRestaurantSettings()).resolves.toEqual({
        success: false,
        error: 'Unknown restaurant',
      });
      expect(mocks.mockFrom).not.toHaveBeenCalled();
      expect(tenantMocks.mockTenantSelect).not.toHaveBeenCalled();
    });

    it('keeps the legacy deployment bridge on apex', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { open_time: '08:00:00', close_time: '20:00:00', prep_time_minutes: 10 },
        error: null,
      });

      const result = await getRestaurantSettings();

      expect(result).toMatchObject({
        success: true,
        data: { open_time: '08:00:00', close_time: '20:00:00', prep_time_minutes: 10 },
      });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });
  });

  describe('updateDeliveryRate (S2-02)', () => {
    it('rejects a non-admin session without touching tenant settings', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      await expect(updateDeliveryRate(18)).resolves.toEqual({ success: false, error: 'Unauthorized' });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('rejects a zero, fractional, or out-of-range rate', async () => {
      await expect(updateDeliveryRate(0)).resolves.toMatchObject({ success: false });
      await expect(updateDeliveryRate(12.5)).resolves.toMatchObject({ success: false });
      await expect(updateDeliveryRate(1001)).resolves.toMatchObject({ success: false });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('writes the whole-rupee rate to the path tenant only', async () => {
      await expect(updateDeliveryRate(18)).resolves.toEqual({
        success: true,
        data: { ratePerKm: 18 },
      });
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({
          restaurant_id: 'tenant-1',
          delivery_rate_per_km: 18,
          updated_at: expect.any(String),
        }),
        'restaurant_id',
      );
      expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
      expect(revalidatePath).toHaveBeenCalledWith('/checkout');
    });

    it('fails closed when the path tenant cannot be resolved', async () => {
      tenantMocks.mockRequireTenant.mockRejectedValueOnce(
        new tenantMocks.TenantResolutionError('Unknown restaurant'),
      );
      await expect(updateDeliveryRate(18)).resolves.toEqual({ success: false, error: 'Unknown restaurant' });
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
    });
  });

  describe('updateRiderBaseRate (#148)', () => {
    it('rejects a non-admin session without touching tenant settings', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      await expect(updateRiderBaseRate(15)).resolves.toEqual({ success: false, error: 'Unauthorized' });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('rejects a zero, negative, fractional, boolean, or out-of-range rate', async () => {
      await expect(updateRiderBaseRate(0)).resolves.toMatchObject({ success: false });
      await expect(updateRiderBaseRate(-1)).resolves.toMatchObject({ success: false });
      await expect(updateRiderBaseRate(12.5)).resolves.toMatchObject({ success: false });
      await expect(updateRiderBaseRate(1001)).resolves.toMatchObject({ success: false });
      await expect(updateRiderBaseRate(true as unknown as number)).resolves.toMatchObject({ success: false });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('writes rider_base_rate_per_km to the path tenant only without touching delivery_rate_per_km or app_settings', async () => {
      await expect(updateRiderBaseRate(16)).resolves.toEqual({
        success: true,
        data: { ratePerKm: 16 },
      });
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({
          restaurant_id: 'tenant-1',
          rider_base_rate_per_km: 16,
          updated_at: expect.any(String),
        }),
        'restaurant_id',
      );
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({ delivery_rate_per_km: expect.anything() }),
        expect.anything(),
      );
      expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
    });

    it('getRestaurantSettings selects and returns rider_base_rate_per_km and peak pay columns', async () => {
      requestTenantMocks.mockGetRequestTenant.mockResolvedValueOnce({
        kind: 'path',
        tenant: { id: 'tenant-1', slug: 'demo', name: 'Demo', status: 'active' },
      });
      mocks.mockSingle.mockResolvedValueOnce({ data: { id: 1 }, error: null });
      tenantMocks.mockTenantMaybeSingle.mockResolvedValueOnce({
        data: {
          delivery_rate_per_km: 18,
          rider_base_rate_per_km: 14,
          return_pay_enabled: true,
          return_pay_per_km: 4,
          peak_pay_enabled: true,
          peak_pay_start: '19:00',
          peak_pay_end: '22:00',
          peak_pay_amount: 25,
        },
        error: null,
      });

      const res = await getRestaurantSettings();
      expect(res.success).toBe(true);
      expect(tenantMocks.mockTenantSelect).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.stringMatching(/peak_pay_enabled.*peak_pay_start.*peak_pay_end.*peak_pay_amount/),
      );
      expect(res.data).toMatchObject({
        delivery_rate_per_km: 18,
        rider_base_rate_per_km: 14,
        return_pay_enabled: true,
        return_pay_per_km: 4,
        peak_pay_enabled: true,
        peak_pay_start: '19:00',
        peak_pay_end: '22:00',
        peak_pay_amount: 25,
      });
    });

    it('getRestaurantSettings selects and returns the per-tenant batching switch, defaulting on when absent', async () => {
      requestTenantMocks.mockGetRequestTenant.mockResolvedValueOnce({
        kind: 'path',
        tenant: { id: 'tenant-1', slug: 'demo', name: 'Demo', status: 'active' },
      });
      mocks.mockSingle.mockResolvedValueOnce({ data: { id: 1 }, error: null });
      tenantMocks.mockTenantMaybeSingle.mockResolvedValueOnce({
        data: { delivery_rate_per_km: 18, batching_enabled: false },
        error: null,
      });

      const offRes = await getRestaurantSettings();
      expect(offRes.success).toBe(true);
      expect(tenantMocks.mockTenantSelect).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.stringContaining('batching_enabled'),
      );
      expect(offRes.data).toMatchObject({ batching_enabled: false, batchingEnabled: false });

      requestTenantMocks.mockGetRequestTenant.mockResolvedValueOnce({
        kind: 'path',
        tenant: { id: 'tenant-1', slug: 'demo', name: 'Demo', status: 'active' },
      });
      mocks.mockSingle.mockResolvedValueOnce({ data: { id: 1 }, error: null });
      tenantMocks.mockTenantMaybeSingle.mockResolvedValueOnce({
        data: { delivery_rate_per_km: 18 },
        error: null,
      });

      const defaultRes = await getRestaurantSettings();
      expect(defaultRes.success).toBe(true);
      expect(defaultRes.data).toMatchObject({ batching_enabled: true, batchingEnabled: true });
    });
  });

  describe('updateBatchingEnabled (#205)', () => {
    it('rejects a non-admin session without touching tenant settings', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      await expect(updateBatchingEnabled(false)).resolves.toEqual({
        success: false,
        error: 'Unauthorized',
      });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('rejects a non-admin role without touching tenant settings', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: true, session: { role: 'staff' } });
      await expect(updateBatchingEnabled(false)).resolves.toEqual({
        success: false,
        error: 'Unauthorized',
      });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('validates the boolean toggle server-side and rejects non-booleans before any write', async () => {
      for (const bad of ['false', 0, 1, null, undefined, [], {}]) {
        await expect(
          updateBatchingEnabled(bad as unknown as boolean),
        ).resolves.toMatchObject({ success: false });
      }
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
    });

    it('writes batching_enabled to the path tenant restaurant_settings_v2 via tenantDb only', async () => {
      for (const value of [false, true]) {
        vi.clearAllMocks();
        mocks.mockVerifyAdminSession.mockResolvedValue({
          success: true,
          session: { role: 'admin', tenantId: 'tenant-1' },
        });
        tenantMocks.mockRequireTenant.mockResolvedValue({
          id: 'tenant-1',
          slug: 'demo',
          name: 'Demo',
          status: 'active',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
        });
        tenantMocks.mockTenantUpsert.mockResolvedValue({ error: null });

        await expect(updateBatchingEnabled(value)).resolves.toEqual({
          success: true,
          data: { enabled: value },
        });
        expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
        expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
          'restaurant_settings_v2',
          expect.objectContaining({
            restaurant_id: 'tenant-1',
            batching_enabled: value,
            updated_at: expect.any(String),
          }),
          'restaurant_id',
        );
        expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
        expect(revalidatePath).toHaveBeenCalledWith('/admin/orders');
      }
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({ delivery_rate_per_km: expect.anything() }),
        expect.anything(),
      );
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('writes only the resolved path tenant (A-vs-B isolation)', async () => {
      tenantMocks.mockRequireTenant.mockResolvedValueOnce({
        id: 'tenant-2',
        slug: 'other',
        name: 'Other',
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      });

      await expect(updateBatchingEnabled(false)).resolves.toEqual({
        success: true,
        data: { enabled: false },
      });
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-2');
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({ restaurant_id: 'tenant-2', batching_enabled: false }),
        'restaurant_id',
      );
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({ restaurant_id: 'tenant-1' }),
        expect.anything(),
      );
    });

    it('fails closed when the path tenant cannot be resolved', async () => {
      tenantMocks.mockRequireTenant.mockRejectedValueOnce(
        new tenantMocks.TenantResolutionError('Unknown restaurant'),
      );
      await expect(updateBatchingEnabled(false)).resolves.toEqual({
        success: false,
        error: 'Unknown restaurant',
      });
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
    });

    it('returns a save error without revalidating when the upsert fails', async () => {
      tenantMocks.mockTenantUpsert.mockResolvedValueOnce({ error: { message: 'boom' } });
      const res = await updateBatchingEnabled(false);
      expect(res).toEqual({ success: false, error: 'Failed to save automatic batching setting' });
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  });

  describe('updatePeakPaySettings (#151)', () => {
    it('rejects a non-admin session without touching tenant settings', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      await expect(
        updatePeakPaySettings({ enabled: true, startTime: '19:00', endTime: '22:00', amount: 25 }),
      ).resolves.toEqual({ success: false, error: 'Unauthorized' });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('validates 24h HH:MM window, start < end, and amount bounds server-side', async () => {
      await expect(
        updatePeakPaySettings({ enabled: true, startTime: null, endTime: '22:00', amount: 25 }),
      ).resolves.toMatchObject({ success: false });
      await expect(
        updatePeakPaySettings({ enabled: true, startTime: '22:00', endTime: '19:00', amount: 25 }),
      ).resolves.toMatchObject({ success: false });
      await expect(
        updatePeakPaySettings({ enabled: true, startTime: '19:00', endTime: '24:00', amount: 25 }),
      ).resolves.toMatchObject({ success: false });
      await expect(
        updatePeakPaySettings({ enabled: true, startTime: '19:00', endTime: '22:00', amount: 0 }),
      ).resolves.toMatchObject({ success: false });
      await expect(
        updatePeakPaySettings({ enabled: true, startTime: '19:00', endTime: '22:00', amount: 1001 }),
      ).resolves.toMatchObject({ success: false });
      await expect(
        updatePeakPaySettings({ enabled: false, startTime: null, endTime: null, amount: 25 }),
      ).resolves.toMatchObject({ success: false });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('writes peak pay columns to restaurant_settings_v2 via tenantDb', async () => {
      await expect(
        updatePeakPaySettings({ enabled: true, startTime: '19:00', endTime: '22:00', amount: 25 }),
      ).resolves.toEqual({
        success: true,
        data: { enabled: true, startTime: '19:00', endTime: '22:00', amount: 25 },
      });
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({
          restaurant_id: 'tenant-1',
          peak_pay_enabled: true,
          peak_pay_start: '19:00',
          peak_pay_end: '22:00',
          peak_pay_amount: 25,
          updated_at: expect.any(String),
        }),
        'restaurant_id',
      );
      expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');

      await expect(
        updatePeakPaySettings({ enabled: false, startTime: null, endTime: null, amount: 0 }),
      ).resolves.toEqual({
        success: true,
        data: { enabled: false, startTime: null, endTime: null, amount: 0 },
      });
    });
  });

  describe('updateReturnPaySettings (#150)', () => {
    it('rejects a non-admin session without touching tenant settings', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      await expect(updateReturnPaySettings({ enabled: true, perKmRate: 4 })).resolves.toEqual({
        success: false,
        error: 'Unauthorized',
      });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('validates boolean toggle and integer rate 1..1000 server-side', async () => {
      await expect(updateReturnPaySettings({ enabled: true, perKmRate: 0 })).resolves.toMatchObject({ success: false });
      await expect(updateReturnPaySettings({ enabled: true, perKmRate: 1001 })).resolves.toMatchObject({ success: false });
      await expect(updateReturnPaySettings({ enabled: true, perKmRate: 2.5 })).resolves.toMatchObject({ success: false });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('writes return_pay_enabled and return_pay_per_km to restaurant_settings_v2 via tenantDb', async () => {
      await expect(updateReturnPaySettings({ enabled: true, perKmRate: 4 })).resolves.toEqual({
        success: true,
        data: { enabled: true, perKmRate: 4 },
      });
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({
          restaurant_id: 'tenant-1',
          return_pay_enabled: true,
          return_pay_per_km: 4,
          updated_at: expect.any(String),
        }),
        'restaurant_id',
      );
      expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
    });
  });

  describe('updateCancellationPolicy + updateMinOrderAmount', () => {
    it('rejects a non-admin session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      await expect(updateCancellationPolicy('flat', 25)).resolves.toEqual({
        success: false,
        error: 'Unauthorized',
      });
      await expect(updateMinOrderAmount(-5)).resolves.toEqual({ success: false, error: 'Unauthorized' });
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: true, session: { role: 'staff' } });
      await expect(updateCancellationPolicy('percentage', 40)).resolves.toEqual({
        success: false,
        error: 'Unauthorized',
      });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('rejects an unknown fee type', async () => {
      await expect(updateCancellationPolicy('bogus' as never, 25)).resolves.toEqual({
        success: false,
        error: 'Invalid cancellation fee type',
      });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('rejects a negative or non-finite fee', async () => {
      await expect(updateCancellationPolicy('flat', -1)).resolves.toEqual({
        success: false,
        error: 'Invalid cancellation fee',
      });
      await expect(updateCancellationPolicy('flat', Number.NaN)).resolves.toEqual({
        success: false,
        error: 'Invalid cancellation fee',
      });
      await expect(updateCancellationPolicy('flat', 10_000_000)).resolves.toEqual({
        success: false,
        error: 'Invalid cancellation fee',
      });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('rejects a percentage above 100', async () => {
      await expect(updateCancellationPolicy('percentage', 101)).resolves.toEqual({
        success: false,
        error: 'Cancellation percentage must be between 0 and 100.',
      });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('round-trips a percentage policy to restaurant_settings_v2 for the current tenant', async () => {
      await expect(updateCancellationPolicy('percentage', 40)).resolves.toEqual({
        success: true,
        data: { type: 'percentage', value: 40 },
      });
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({
          restaurant_id: 'tenant-1',
          cancellation_fee_type: 'percentage',
          cancellation_fee: 40,
          updated_at: expect.any(String),
        }),
        'restaurant_id',
      );
      expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
      expect(revalidatePath).toHaveBeenCalledWith('/admin/orders');
      expect(revalidatePath).toHaveBeenCalledWith('/checkout');
    });

    it('round-trips a flat policy to restaurant_settings_v2 for the current tenant', async () => {
      await expect(updateCancellationPolicy('flat', 25)).resolves.toEqual({
        success: true,
        data: { type: 'flat', value: 25 },
      });
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({
          restaurant_id: 'tenant-1',
          cancellation_fee_type: 'flat',
          cancellation_fee: 25,
        }),
        'restaurant_id',
      );
    });

    it('rejects a negative or non-finite minimum order value', async () => {
      await expect(updateMinOrderAmount(-1)).resolves.toEqual({ success: false, error: 'Invalid minimum order value' });
      await expect(updateMinOrderAmount(Number.NaN)).resolves.toEqual({ success: false, error: 'Invalid minimum order value' });
      await expect(updateMinOrderAmount(10_000_000)).resolves.toEqual({ success: false, error: 'Invalid minimum order value' });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
    });

    it('saves a valid minimum order value to restaurant_settings_v2 for the current tenant', async () => {
      await expect(updateMinOrderAmount(199)).resolves.toEqual({ success: true });
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({
          restaurant_id: 'tenant-1',
          min_order_amount: 199,
          updated_at: expect.any(String),
        }),
        'restaurant_id',
      );
      expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
      expect(revalidatePath).toHaveBeenCalledWith('/admin/orders');
      expect(revalidatePath).toHaveBeenCalledWith('/checkout');
    });

    it('returns sanitized error messages on DB update failures', async () => {
      tenantMocks.mockTenantUpsert
        .mockResolvedValueOnce({ error: { message: 'db timeout' } })
        .mockResolvedValueOnce({ error: { message: 'db timeout' } });
      await expect(updateCancellationPolicy('flat', 25)).resolves.toEqual({
        success: false,
        error: 'Failed to save cancellation policy',
      });
      await expect(updateMinOrderAmount(199)).resolves.toEqual({
        success: false,
        error: 'Failed to save minimum order value',
      });
    });
  });

  describe('updateOperatingHours (B2)', () => {
    const asPathTenant = () =>
      requestTenantMocks.mockGetRequestTenant.mockResolvedValue({
        kind: 'path',
        tenant: { id: 'tenant-1', slug: 'demo', name: 'Demo', status: 'active', timezone: 'Asia/Kolkata', currency: 'INR' },
      });

    it('rejects unauthorized callers without touching settings', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await updateOperatingHours('09:00', '22:00');
      expect(result.success).toBe(false);
      expect(mocks.mockFrom).not.toHaveBeenCalled();
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
    });

    it('requires both or neither', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      const open = await updateOperatingHours('09:00', null);
      const close = await updateOperatingHours(null, '22:00');
      expect(open.error).toContain('Both'); expect(close.error).toContain('Both');
      expect(mocks.mockFrom).not.toHaveBeenCalled();
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
    });

    it('enforces strict HH:MM', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      for (const bad of ['9:00', '24:00', 'ab:cd', '9:000', '0900', '', '   ']) {
        expect((await updateOperatingHours(bad, '22:00')).success).toBe(false);
      }
      expect(mocks.mockFrom).not.toHaveBeenCalled();
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
    });

    it('treats empty strings as cleared hours instead of persisting them', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      asPathTenant();

      const halfEmpty = await updateOperatingHours('', '22:00');
      expect(halfEmpty.success).toBe(false);
      expect(halfEmpty.error).toContain('Both');
      expect(mocks.mockFrom).not.toHaveBeenCalled();

      const cleared = await updateOperatingHours('', '');
      expect(cleared.success).toBe(true);
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({ restaurant_id: 'tenant-1', open_time: null, close_time: null }),
        'restaurant_id',
      );
    });

    it('refuses open === close (ambiguous 24h window)', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      const result = await updateOperatingHours('10:00', '10:00');
      expect(result.success).toBe(false);
      expect(mocks.mockFrom).not.toHaveBeenCalled();
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
    });

    it('persists hours on the path tenant settings row and revalidates checkout', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      asPathTenant();
      const result = await updateOperatingHours('09:00', '22:00');
      expect(result.success).toBe(true);
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({
          restaurant_id: 'tenant-1',
          open_time: '09:00',
          close_time: '22:00',
          updated_at: expect.any(String),
        }),
        'restaurant_id',
      );
      // The deployment singleton is never written for a slug-routed request.
      expect(mocks.mockFrom).not.toHaveBeenCalledWith('restaurant_settings');
      expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
      expect(revalidatePath).toHaveBeenCalledWith('/checkout');
    });

    it('clearing hours to always-open passes nulls through to the tenant row', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      asPathTenant();
      const result = await updateOperatingHours(null, null);
      expect(result.success).toBe(true);
      expect(tenantMocks.mockTenantUpsert).toHaveBeenCalledWith(
        'restaurant_settings_v2',
        expect.objectContaining({ open_time: null, close_time: null }),
        'restaurant_id',
      );
    });

    it('fails closed on an invalid slug instead of writing the deployment singleton', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      requestTenantMocks.mockGetRequestTenant.mockResolvedValue({
        kind: 'invalid',
        error: 'Unknown restaurant: nope',
      });

      const result = await updateOperatingHours('09:00', '22:00');
      expect(result).toEqual({ success: false, error: 'Unknown restaurant' });
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('keeps the legacy deployment bridge on apex', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      const updateChain = makeUpdateChain([{ id: 1 }], null);
      mocks.mockFrom.mockReturnValueOnce(updateChain as unknown as ReturnType<typeof mocks.mockFrom>);

      const result = await updateOperatingHours('09:00', '22:00');
      expect(result.success).toBe(true);
      expect(mocks.mockFrom).toHaveBeenCalledWith('restaurant_settings');
      const payload = (updateChain.update as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(payload).toMatchObject({ open_time: '09:00', close_time: '22:00' });
      expect(payload.updated_at).toBeDefined();
      expect(updateChain.eq as ReturnType<typeof vi.fn>).toHaveBeenCalledWith('id', 1);
      expect(tenantMocks.mockTenantUpsert).not.toHaveBeenCalled();
    });

    it('returns the tenant write error', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      asPathTenant();
      tenantMocks.mockTenantUpsert.mockResolvedValueOnce({ error: { message: 'DB down' } });

      const result = await updateOperatingHours('09:00', '22:00');
      expect(result).toEqual({ success: false, error: 'DB down' });
    });
  });

  describe('combineHeldPair', () => {
    const ORDER_A_ID = '11111111-1111-1111-1111-111111111111';
    const ORDER_B_ID = '22222222-2222-2222-2222-222222222222';
    const RIDER_ID = '33333333-3333-3333-3333-333333333333';

    const orderAHeld = {
      id: ORDER_A_ID,
      order_status: 'ready',
      rider_id: RIDER_ID,
      batch_id: null,
      lat: 24.8,
      lng: 85.02,
      distance_km: 1.5,
      duration_seconds: 300,
      prep_deadline: '2099-01-01T00:00:00.000Z',
      delivery_fee: 99,
      rider_earning: 24,
      rider_base_pay: 24,
      eta_minutes: 10,
      restaurant_id: 'tenant-1',
    };

    const orderBHeld = {
      id: ORDER_B_ID,
      order_status: 'ready',
      rider_id: RIDER_ID,
      batch_id: null,
      lat: 24.806,
      lng: 85.026,
      distance_km: 2.2,
      duration_seconds: 480,
      prep_deadline: '2099-01-01T00:00:00.000Z',
      delivery_fee: 99,
      rider_earning: 36,
      rider_base_pay: 36,
      eta_minutes: 12,
      restaurant_id: 'tenant-1',
    };

    const riderHeld = {
      id: RIDER_ID,
      name: 'Held Rider',
      phone: '9998887777',
      current_location: { lat: 24.79, lng: 85.01 },
      is_online: true,
      is_active: true,
      rider_memberships: [{ id: 'membership-1', restaurant_id: 'tenant-1', status: 'active' }],
    };

    it('should reject invalid order UUIDs or matching IDs', async () => {
      const res1 = await combineHeldPair('invalid', ORDER_B_ID);
      expect(res1.success).toBe(false);
      expect(res1.error).toBe('Invalid order ID');

      const res2 = await combineHeldPair(ORDER_A_ID, ORDER_A_ID);
      expect(res2.success).toBe(false);
      expect(res2.error).toBe('Cannot batch an order with itself');
    });

    it('should reject when orders are held by different riders', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAHeld, error: null })
        .mockResolvedValueOnce({ data: { ...orderBHeld, rider_id: 'other-rider' }, error: null });

      const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/different riders/);
    });

    it('should reject when rider is inactive', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAHeld, error: null })
        .mockResolvedValueOnce({ data: orderBHeld, error: null })
        .mockResolvedValueOnce({ data: { ...riderHeld, is_active: false }, error: null });

      const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Rider is inactive');
    });

    it('S2-10: rejects a rider whose active membership is at another restaurant', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAHeld, error: null })
        .mockResolvedValueOnce({ data: orderBHeld, error: null })
        .mockResolvedValueOnce({
          data: {
            ...riderHeld,
            rider_memberships: [{ id: 'membership-2', restaurant_id: 'tenant-2', status: 'active' }],
          },
          error: null,
        });

      const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not an active member/i);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('should block when route API fails', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAHeld, error: null })
        .mockResolvedValueOnce({ data: orderBHeld, error: null })
        .mockResolvedValueOnce({ data: riderHeld, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce(null);

      const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Route unavailable/);
    });

    it('reuses the cached trip route for a repeated merge of the same pair within TTL', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAHeld, error: null })
        .mockResolvedValueOnce({ data: orderBHeld, error: null })
        .mockResolvedValueOnce({ data: riderHeld, error: null })
        .mockResolvedValueOnce({ data: orderAHeld, error: null })
        .mockResolvedValueOnce({ data: orderBHeld, error: null })
        .mockResolvedValueOnce({ data: riderHeld, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ distanceKm: 2.5, durationSeconds: 600 });
      mocks.mockRpc.mockResolvedValue({ error: null });

      const first = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
      const second = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);

      expect(first.success).toBe(true);
      expect(second.success).toBe(true);
      expect(tripMocks.getGoogleMapsTripRouteData).toHaveBeenCalledTimes(1);
    });

    it('should block when trip ETA misses promise', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAHeld, error: null })
        .mockResolvedValueOnce({ data: orderBHeld, error: null })
        .mockResolvedValueOnce({ data: riderHeld, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ distanceKm: 25.0, durationSeconds: 3000 });

      const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/miss its promise/i);
    });

    it('should call join_batch_held_pair RPC on happy path and return success', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAHeld, error: null })
        .mockResolvedValueOnce({ data: orderBHeld, error: null })
        .mockResolvedValueOnce({ data: riderHeld, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ distanceKm: 2.5, durationSeconds: 600 });
      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(true);
      expect(result.data).toEqual(
        expect.objectContaining({
          orderAId: ORDER_A_ID,
          orderBId: ORDER_B_ID,
          riderId: RIDER_ID,
          riderName: 'Held Rider',
          tripKm: 2.5,
        })
      );
      expect(mocks.mockRpc).toHaveBeenCalledWith(
        'join_batch_held_pair',
        expect.objectContaining({
          p_order_a_id: ORDER_A_ID,
          p_order_b_id: ORDER_B_ID,
          p_rider_id: RIDER_ID,
          p_stop_order: [ORDER_A_ID, ORDER_B_ID],
          p_trip_km: 2.5,
          p_batched_eta_min_stop2: 600 / 60,
          p_solo_eta_min_stop2: 480 / 60,
          p_promise_min_stop2: 480 / 60 + 10,
          p_created_by: 'admin',
        })
      );
    });

    it('should surface RPC raise errors', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAHeld, error: null })
        .mockResolvedValueOnce({ data: orderBHeld, error: null })
        .mockResolvedValueOnce({ data: riderHeld, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ distanceKm: 2.5, durationSeconds: 600 });
      mocks.mockRpc.mockResolvedValueOnce({ error: { message: 'join_batch_held_pair: order A not eligible' } });

      const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('join_batch_held_pair: order A not eligible');
    });

    it('blocks the combine when the first stop is still far from ready (F8)', async () => {
      const now = Date.now();
      const orderAPreparing = {
        ...orderAHeld,
        order_status: 'preparing',
        prep_deadline: new Date(now + 15 * 60 * 1000).toISOString(),
        lat: 24.791,
        lng: 85.012,
        duration_seconds: 480,
      };
      const orderBReady = {
        ...orderBHeld,
        order_status: 'ready',
        prep_deadline: null,
        lat: 24.85,
        lng: 85.07,
        duration_seconds: 720,
      };
      mocks.mockSingle
        .mockResolvedValueOnce({ data: orderAPreparing, error: null })
        .mockResolvedValueOnce({ data: orderBReady, error: null })
        .mockResolvedValueOnce({ data: riderHeld, error: null });
      tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ distanceKm: 3.0, durationSeconds: 1200 });
      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Merge blocked: stop-2 would miss its promise');
    });
  });

  describe('dispatchOrder riderless branch', () => {
    const ORDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    // tenantDb injects .eq('restaurant_id', tenantId); the action then adds
    // .eq('id' | 'order_id') before the terminal maybeSingle().
    function makeOrderChain(order: unknown, err: unknown = null) {
      const maybeSingle = vi.fn().mockResolvedValue({ data: order, error: err });
      const secondEq = { maybeSingle };
      const firstEq = { eq: vi.fn().mockReturnValue(secondEq) };
      const selectChain = { eq: vi.fn().mockReturnValue(firstEq) };
      return { select: vi.fn().mockReturnValue(selectChain) };
    }

    function makeCodeChain(data: unknown, err: unknown = null) {
      const maybeSingle = vi.fn().mockResolvedValue({ data, error: err });
      const secondEq = { maybeSingle };
      const firstEq = { eq: vi.fn().mockReturnValue(secondEq) };
      const selectChain = { eq: vi.fn().mockReturnValue(firstEq) };
      return { select: vi.fn().mockReturnValue(selectChain) };
    }

    it('should reject unauthenticated', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await dispatchOrder(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should return Order not found when fetch fails', async () => {
      mocks.mockFrom.mockReturnValueOnce(makeOrderChain(null, { message: 'not found' }) as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await dispatchOrder(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order not found');
    });

    it('should reject when order status is not ready', async () => {
      const order = { id: ORDER_ID, order_status: 'preparing', rider_id: null, restaurant_id: 'tenant-1' };
      mocks.mockFrom.mockReturnValueOnce(makeOrderChain(order, null) as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await dispatchOrder(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Can only dispatch ready orders');
    });

    it('should dispatch riderless ready order with dispatchedVia owner', async () => {
      const order = { id: ORDER_ID, order_status: 'ready', rider_id: null, batch_id: null, restaurant_id: 'tenant-1' };
      mocks.mockFrom
        .mockReturnValueOnce(makeOrderChain(order, null) as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(makeCodeChain({ order_id: ORDER_ID }, null) as unknown as ReturnType<typeof mocks.mockFrom>);
      mocks.mockRpc.mockResolvedValueOnce({
        data: [{ order_id: ORDER_ID, dispatched: true }],
        error: null,
      });
      const result = await dispatchOrder(ORDER_ID);
      expect(result.success).toBe(true);
      expect(result.dispatchedVia).toBe('owner');
      expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_order_pickup', {
        p_restaurant_id: 'tenant-1',
        p_order_id: ORDER_ID,
        p_dispatched_by: 'owner',
      });
      // Manual dispatch must ensure the road-route polyline (straight-line + frozen-ETA fix)
      expect(orderRouteMocks.ensureOrderRoutePolyline).toHaveBeenCalledWith(ORDER_ID);
    });

    it('should fail when guarded riderless update returns zero rows', async () => {
      const order = { id: ORDER_ID, order_status: 'ready', rider_id: null, batch_id: null, restaurant_id: 'tenant-1' };
      mocks.mockFrom
        .mockReturnValueOnce(makeOrderChain(order, null) as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(makeCodeChain({ order_id: ORDER_ID }, null) as unknown as ReturnType<typeof mocks.mockFrom>);
      mocks.mockRpc.mockResolvedValueOnce({
        data: [{ order_id: ORDER_ID, dispatched: false }],
        error: null,
      });
      const result = await dispatchOrder(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order is not ready to dispatch');
    });
  });

  describe('markDeliveredByOwner', () => {
    const ORDER_ID = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';

    function makeFetchChain(order: unknown, err: unknown = null) {
      const single = vi.fn().mockResolvedValue({ data: order, error: err });
      const eqChain: Record<string, unknown> = { single };
      const selectChain = { eq: vi.fn().mockReturnValue(eqChain) };
      return { select: vi.fn().mockReturnValue(selectChain) };
    }

    it('should reject unauthenticated', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await markDeliveredByOwner(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should reject invalid UUID', async () => {
      const result = await markDeliveredByOwner('bad-id');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid order ID');
    });

    it('should reject when order is not out_for_delivery', async () => {
      const order = { id: ORDER_ID, order_status: 'ready', rider_id: null, payment_method: 'cod', payment_status: 'pending' };
      mocks.mockFrom.mockReturnValueOnce(makeFetchChain(order, null) as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await markDeliveredByOwner(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Only out-for-delivery orders can be marked delivered');
    });

    it('should reject rider-assigned order with RIDER_SETTLES', async () => {
      const order = { id: ORDER_ID, order_status: 'out_for_delivery', rider_id: 'rider-123', payment_method: 'cod', payment_status: 'pending' };
      mocks.mockFrom.mockReturnValueOnce(makeFetchChain(order, null) as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await markDeliveredByOwner(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Rider completes delivery — use the rider app');
      expect(result.code).toBe('RIDER_SETTLES');
    });

    it('COD order: update payload sets payment_status to paid', async () => {
      const order = { id: ORDER_ID, order_status: 'out_for_delivery', rider_id: null, payment_method: 'cod', payment_status: 'pending' };
      const updateChain = makeUpdateChain([{ id: ORDER_ID }], null);
      mocks.mockFrom
        .mockReturnValueOnce(makeFetchChain(order, null) as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(updateChain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await markDeliveredByOwner(ORDER_ID);
      expect(result.success).toBe(true);
      const payload = (updateChain.update as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(payload.payment_status).toBe('paid');
      expect(payload.order_status).toBe('delivered');
    });

    it('non-COD (Razorpay) order: update payload preserves existing payment_status', async () => {
      const order = { id: ORDER_ID, order_status: 'out_for_delivery', rider_id: null, payment_method: 'razorpay', payment_status: 'paid' };
      const updateChain = makeUpdateChain([{ id: ORDER_ID }], null);
      mocks.mockFrom
        .mockReturnValueOnce(makeFetchChain(order, null) as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(updateChain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await markDeliveredByOwner(ORDER_ID);
      expect(result.success).toBe(true);
      const payload = (updateChain.update as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(payload.payment_status).toBe('paid');
      expect(payload.order_status).toBe('delivered');
    });

    it('should update on happy path (generic)', async () => {
      const order = { id: ORDER_ID, order_status: 'out_for_delivery', rider_id: null, payment_method: 'cod', payment_status: 'pending' };
      mocks.mockFrom
        .mockReturnValueOnce(makeFetchChain(order, null) as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(makeUpdateChain([{ id: ORDER_ID }], null) as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await markDeliveredByOwner(ORDER_ID);
      expect(result.success).toBe(true);
    });

    it('should fail when guarded update returns zero rows', async () => {
      const order = { id: ORDER_ID, order_status: 'out_for_delivery', rider_id: null, payment_method: 'cod', payment_status: 'pending' };
      mocks.mockFrom
        .mockReturnValueOnce(makeFetchChain(order, null) as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(makeUpdateChain([], null) as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await markDeliveredByOwner(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order state changed — refresh');
    });

    it('should surface DB update error', async () => {
      const order = { id: ORDER_ID, order_status: 'out_for_delivery', rider_id: null, payment_method: 'cod', payment_status: 'pending' };
      mocks.mockFrom
        .mockReturnValueOnce(makeFetchChain(order, null) as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(makeUpdateChain(null, { message: 'DB down' }) as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await markDeliveredByOwner(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('DB down');
    });

    it('should return Order not found when fetch fails', async () => {
      mocks.mockFrom.mockReturnValueOnce(makeFetchChain(null, { message: 'not found' }) as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await markDeliveredByOwner(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order not found');
    });
  });

  describe('ownerConfirmDelivery (P-8)', () => {
    const ORDER_ID = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
    const RIDER_ID = '11111111-1111-1111-1111-111111111111';
    const baseOrder = {
      id: ORDER_ID, order_status: 'out_for_delivery', rider_id: RIDER_ID,
      rider_earning: 0, delivery_fee: 55, distance_km: 4, pickup_otp_verified_at: '2026-10-31T10:00:00.000Z',
      delivery_override_at: null, payment_method: 'cod',
      batch_id: null, batch_index: null, lat: 24.79, lng: 85.01,
      restaurant_id: 'tenant-1',
    };

    function overrideFetch(order: unknown, err: unknown = null) {
      const single = vi.fn().mockResolvedValue({ data: order, error: err });
      const eqChain: Record<string, unknown> = { single };
      eqChain.eq = () => eqChain;
      return { select: vi.fn().mockReturnValue(eqChain) };
    }

    it('requires an admin session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('requires a reason of at least 3 chars', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      for (const bad of ['', 'no', 'x'.repeat(501)]) {
        const result = await ownerConfirmDelivery(ORDER_ID, bad);
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/reason/i);
      }
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('refuses non-out_for_delivery orders', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, order_status: 'preparing' }));
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('refuses an order without a rider (use the standard Delivered button)', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, rider_id: null }));
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order has no rider — use the standard delivered button');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('refuses unverified pickup proof — the rider may not be at the door', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, pickup_otp_verified_at: null }));
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Delivery proof missing: pickup code was not verified — override refused');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('settles through deliver_order using the ORDER rider id and stamps the audit triple', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch(baseOrder));
      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door, GPS stale');
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
        p_restaurant_id: 'tenant-1',
        p_order_id: ORDER_ID,
        p_rider_id: RIDER_ID,
        p_override_reason: 'rider stuck at door, GPS stale',
        p_override_by: 'owner',
      });
    });

    it('is idempotent on retry: delivered + already stamped → success, ZERO writes', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({
        ...baseOrder, order_status: 'delivered', rider_earning: 60,
        delivery_override_at: '2026-10-31T10:05:00.000Z',
        delivery_override_reason: 'first run', delivery_override_by: 'owner',
      }));
      const result = await ownerConfirmDelivery(ORDER_ID, 'second tap');
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
      expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
    });

    it('delivered but unstamped (crash between RPC and stamp) → stamps ONLY, no second credit', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, order_status: 'delivered', rider_earning: 60 }));
      const stampChain = makeUpdateChain([{ id: ORDER_ID }], null);
      mocks.mockFrom.mockReturnValueOnce(stampChain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await ownerConfirmDelivery(ORDER_ID, 'retry after crash');
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
      expect((stampChain.update as ReturnType<typeof vi.fn>).mock.calls[0][0].delivery_override_reason).toBe('retry after crash');
    });

    it('batch stop-2 cannot override before stop 1 is delivered', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, batch_id: 'b1', batch_index: 2 }));
      const firstStopNode: Record<string, unknown> = {
        single: async () => ({ data: { order_status: 'out_for_delivery' }, error: null }),
      };
      firstStopNode.eq = () => firstStopNode;
      mocks.mockFrom.mockReturnValueOnce({ select: () => firstStopNode });
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Batch: deliver stop 1 first');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('prefers rider_earning over delivery_fee when both are present', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, rider_earning: 36, delivery_fee: null }));
      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', expect.objectContaining({ p_order_id: ORDER_ID }));
    });

    it('no distance → no payable earning → actionable refusal, no credit', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, distance_km: null, rider_earning: 0, delivery_fee: null }));
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Delivery pay unavailable — ask the owner to re-dispatch this order');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });
  });

  // --- Rapido isolation tests (migrated from src/app/actions/ownerActions.test.ts) ---

  function buildRapidoChain(overrides: Record<string, unknown> = {}) {
    const chain: Record<string, unknown> = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      not: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: null, error: null }),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      ...overrides,
    };
    Object.keys(chain).forEach((k) => {
      if (typeof chain[k] === 'function' && k !== 'single' && k !== 'maybeSingle') {
        (chain[k] as ReturnType<typeof vi.fn>).mockReturnValue(chain);
      }
    });
    return chain;
  }

  describe('bookForRapido', () => {
    it('returns error for invalid UUID', async () => {
      const result = await bookForRapido('not-a-uuid');
      expect(result).toMatchObject({ success: false, error: 'Invalid order ID' });
    });

    it('returns error when order not found', async () => {
      const chain = buildRapidoChain({
        single: vi.fn().mockResolvedValue({ data: null, error: { message: 'not found' } }),
      });
      mocks.mockFrom.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await bookForRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Order not found' });
    });

    it('returns error when order has a rider already', async () => {
      const chain = buildRapidoChain({
        single: vi.fn().mockResolvedValue({
          data: { id: '00000000-0000-0000-0000-000000000001', rider_id: 'some-rider', order_status: 'ready', rapido_booked_at: null },
          error: null,
        }),
      });
      mocks.mockFrom.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await bookForRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Cannot book for Rapido: order already has a rider assigned' });
    });

    it('returns error when order status is not preparing or ready', async () => {
      const chain = buildRapidoChain({
        single: vi.fn().mockResolvedValue({
          data: { id: '00000000-0000-0000-0000-000000000001', rider_id: null, order_status: 'confirmed', rapido_booked_at: null },
          error: null,
        }),
      });
      mocks.mockFrom.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await bookForRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Can only book Rapido for orders in preparing or ready state' });
    });

    it('sets rapido_booked_at on a valid preparing order', async () => {
      const selectChain = buildRapidoChain({
        single: vi.fn().mockResolvedValue({
          data: { id: '00000000-0000-0000-0000-000000000001', rider_id: null, order_status: 'preparing', rapido_booked_at: null },
          error: null,
        }),
      });
      const updateChain = buildRapidoChain({
        select: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({
          data: { id: '00000000-0000-0000-0000-000000000001', rapido_booked_at: '2026-09-21T17:00:00Z' },
          error: null,
        }),
      });
      mocks.mockFrom
        .mockReturnValueOnce(selectChain as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(updateChain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await bookForRapido('00000000-0000-0000-0000-000000000001');
      expect(result.success).toBe(true);
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(selectChain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
      expect(updateChain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
    });

    it('fails closed when session tenantId is missing', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({
        success: true,
        session: { role: 'admin' },
      } as never);
      const result = await bookForRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Unauthorized' });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('rejects session/tenant mismatch before querying orders', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({
        success: true,
        session: { role: 'admin', tenantId: 'other-tenant' },
      } as never);
      const result = await bookForRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Unauthorized' });
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('returns error when already booked for Rapido', async () => {
      const chain = buildRapidoChain({
        single: vi.fn().mockResolvedValue({
          data: { id: '00000000-0000-0000-0000-000000000001', rider_id: null, order_status: 'ready', rapido_booked_at: '2026-09-21T16:00:00Z' },
          error: null,
        }),
      });
      mocks.mockFrom.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await bookForRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Order is already booked for Rapido' });
    });

    it('returns error when admin session is invalid', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' } as never);
      const result = await bookForRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Unauthorized' });
    });
  });

  describe('unbookRapido', () => {
    it('returns error for invalid UUID', async () => {
      const result = await unbookRapido('bad');
      expect(result).toMatchObject({ success: false, error: 'Invalid order ID' });
    });

    it('blocks unbook after out_for_delivery', async () => {
      const chain = buildRapidoChain({
        single: vi.fn().mockResolvedValue({
          data: { id: '00000000-0000-0000-0000-000000000001', order_status: 'out_for_delivery', rapido_booked_at: '2026-09-21T16:00:00Z' },
          error: null,
        }),
      });
      mocks.mockFrom.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await unbookRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Cannot unbook: order is already dispatched' });
    });

    it('clears rapido_booked_at on a valid order', async () => {
      const selectChain = buildRapidoChain({
        single: vi.fn().mockResolvedValue({
          data: { id: '00000000-0000-0000-0000-000000000001', order_status: 'ready', rapido_booked_at: '2026-09-21T16:00:00Z' },
          error: null,
        }),
      });
      const updateChain = buildRapidoChain({
        select: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({
          data: { id: '00000000-0000-0000-0000-000000000001', rapido_booked_at: null },
          error: null,
        }),
      });
      mocks.mockFrom
        .mockReturnValueOnce(selectChain as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(updateChain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await unbookRapido('00000000-0000-0000-0000-000000000001');
      expect(result.success).toBe(true);
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
      expect(selectChain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
      expect(updateChain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
    });

    it('fails closed when session tenantId is missing', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({
        success: true,
        session: { role: 'admin' },
      } as never);
      const result = await unbookRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Unauthorized' });
      expect(tenantMocks.mockTenantDb).not.toHaveBeenCalled();
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('rejects session/tenant mismatch before querying orders', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({
        success: true,
        session: { role: 'admin', tenantId: 'other-tenant' },
      } as never);
      const result = await unbookRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Unauthorized' });
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('returns error for delivered status', async () => {
      const chain = buildRapidoChain({
        single: vi.fn().mockResolvedValue({
          data: { id: '00000000-0000-0000-0000-000000000001', order_status: 'delivered', rapido_booked_at: '2026-09-21T16:00:00Z' },
          error: null,
        }),
      });
      mocks.mockFrom.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await unbookRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Cannot unbook: order is already dispatched' });
    });

    it('returns error when order not found', async () => {
      const chain = buildRapidoChain({
        single: vi.fn().mockResolvedValue({ data: null, error: { message: 'not found' } }),
      });
      mocks.mockFrom.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await unbookRapido('00000000-0000-0000-0000-000000000001');
      expect(result).toMatchObject({ success: false, error: 'Order not found' });
    });
  });

  describe('initiateRefund ambiguous failures (F21)', () => {
    const ORDER_ID = '11111111-2222-3333-4444-555555555555';
    const orderRow = { id: ORDER_ID, payment_status: 'paid', razorpay_payment_id: 'pay_1' };

    function orderFetchChain(data: unknown, error: unknown = null) {
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValue({ data, error }),
          }),
        }),
      };
    }

    function claimChain(data: unknown, error: unknown = null) {
      return {
        update: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            in: vi.fn().mockReturnValue({
              select: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({ data, error }),
              }),
            }),
          }),
        }),
      };
    }

    function refundedUpdateChain() {
      const updateSpy = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          in: vi.fn().mockResolvedValue({ error: null, count: 1 }),
        }),
      });
      return { update: updateSpy, spy: updateSpy };
    }

    function requiresRefundUpdateChain() {
      const updateSpy = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          in: vi.fn().mockResolvedValue({ error: null, count: 1 }),
        }),
      });
      return { update: updateSpy, spy: updateSpy };
    }

    it('verifies via provider fetch when refund() throws after acceptance; marks refunded', async () => {
      const orderFetch = orderFetchChain(orderRow, null);
      const claim = claimChain({ id: ORDER_ID }, null);
      const verification = refundedUpdateChain();

      mocks.mockFrom
        .mockReturnValueOnce(orderFetch as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(claim as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(verification as unknown as ReturnType<typeof mocks.mockFrom>);

      // first fetch = capturedAmount, second fetch = verification
      razorpayMocks.payments.fetch
        .mockResolvedValueOnce({ amount: 40000, amount_refunded: 0 })
        .mockResolvedValueOnce({ amount: 40000, amount_refunded: 40000 });
      razorpayMocks.payments.refund.mockRejectedValueOnce(new Error('timeout'));

      const result = await initiateRefund(ORDER_ID);

      expect(result.success).toBe(true);
      expect(verification.spy).toHaveBeenCalledWith(expect.objectContaining({ payment_status: 'refunded', refund_status: 'refunded', refunded_amount: 400 }), { count: 'exact' });
      // and never back to 'paid':
      const allUpdates = [claim.update, verification.spy] as unknown as ReturnType<typeof vi.fn>[];
      const paidCalls = allUpdates.some(fn => {
        const calls = (fn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
        return calls.some(c => JSON.stringify(c).includes('"paid"'));
      });
      // direct check: no update with paid in this flow
      expect(paidCalls).toBe(false);
      // explicit global check via mocks.mockUpdate if used elsewhere should not have paid
      // but our chain spies already prove it; also check verification spy not paid
      expect(verification.spy).not.toHaveBeenCalledWith({ payment_status: 'paid' } as unknown as never);
    });

    it('moves claim to requires_refund when provider confirms no refund landed', async () => {
      const orderFetch = orderFetchChain(orderRow, null);
      const claim = claimChain({ id: ORDER_ID }, null);
      const verification = requiresRefundUpdateChain();

      mocks.mockFrom
        .mockReturnValueOnce(orderFetch as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(claim as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(verification as unknown as ReturnType<typeof mocks.mockFrom>);

      razorpayMocks.payments.fetch
        .mockResolvedValueOnce({ amount: 40000, amount_refunded: 0 })
        .mockResolvedValueOnce({ amount: 40000, amount_refunded: 0 });
      razorpayMocks.payments.refund.mockRejectedValueOnce(new Error('timeout'));

      const result = await initiateRefund(ORDER_ID);
      expect(result.success).toBe(false);
      expect(verification.spy).toHaveBeenCalledWith({ payment_status: 'requires_refund' }, { count: 'exact' });
      expect(verification.spy).not.toHaveBeenCalledWith({ payment_status: 'paid' } as unknown as never);
    });

    it('keeps refund_processing when even the verification fetch fails', async () => {
      const orderFetch = orderFetchChain(orderRow, null);
      const claim = claimChain({ id: ORDER_ID }, null);

      mocks.mockFrom
        .mockReturnValueOnce(orderFetch as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(claim as unknown as ReturnType<typeof mocks.mockFrom>);

      razorpayMocks.payments.fetch
        .mockResolvedValueOnce({ amount: 40000, amount_refunded: 0 })
        .mockRejectedValueOnce(new Error('fetch down'));
      razorpayMocks.payments.refund.mockRejectedValueOnce(new Error('timeout'));

      const result = await initiateRefund(ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Refund status unclear — recovery sweep will retry');
      // no third from call should have happened with paid
      expect(mocks.mockFrom).toHaveBeenCalledTimes(2);
    });

    it('P11: accepts a cancellation-flagged requires_refund order as a refund entry point', async () => {
      const orderFetch = orderFetchChain({ ...orderRow, payment_status: 'requires_refund' }, null);
      const claim = claimChain({ id: ORDER_ID }, null);

      mocks.mockFrom
        .mockReturnValueOnce(orderFetch as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(claim as unknown as ReturnType<typeof mocks.mockFrom>);

      razorpayMocks.payments.fetch.mockResolvedValueOnce({ amount: 24000, amount_refunded: 0 });
      razorpayMocks.payments.refund.mockResolvedValueOnce({ id: 'rfnd_1' });

      const result = await initiateRefund(ORDER_ID);

      expect(result.success).toBe(true);
      expect(razorpayMocks.payments.refund).toHaveBeenCalledTimes(1);
    });

    it('P11: losing the atomic claim refunds exactly zero times', async () => {
      const orderFetch = orderFetchChain(orderRow, null);
      const claim = claimChain(null, { message: 'no rows' });

      mocks.mockFrom
        .mockReturnValueOnce(orderFetch as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(claim as unknown as ReturnType<typeof mocks.mockFrom>);

      razorpayMocks.payments.fetch.mockResolvedValueOnce({ amount: 40000, amount_refunded: 0 });

      const result = await initiateRefund(ORDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toContain('already in progress');
      expect(razorpayMocks.payments.refund).not.toHaveBeenCalled();
    });

    it('threads the order-row tenant into the refund client (VC-10)', async () => {
      const orderFetch = orderFetchChain({ ...orderRow, restaurant_id: 'tenant-a' }, null);
      const claim = claimChain({ id: ORDER_ID }, null);
      const verification = refundedUpdateChain();

      mocks.mockFrom
        .mockReturnValueOnce(orderFetch as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(claim as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce(verification as unknown as ReturnType<typeof mocks.mockFrom>);

      razorpayMocks.payments.fetch
        .mockResolvedValueOnce({ amount: 40000, amount_refunded: 0 })
        .mockResolvedValueOnce({ amount: 40000, amount_refunded: 40000 });
      razorpayMocks.payments.refund.mockRejectedValueOnce(new Error('timeout'));

      const result = await initiateRefund(ORDER_ID);

      expect(result.success).toBe(true);
      expect(rzpFactory.getRazorpayClient).toHaveBeenCalledWith('tenant-a');
      expect(verification.spy).toHaveBeenCalledWith(
        expect.objectContaining({ payment_status: 'refunded', refund_status: 'refunded', refunded_amount: 400 }),
        { count: 'exact' }
      );
    });
  });

  describe('runRefundRecovery write verification (F24)', () => {
    it('does not count recovered/failed updates toward success counters and reports failed', async () => {
      // arrange: one refund_processing order with no payment_id whose 'paid' revert write resolves { error: { message: 'row gone' }, count: 0 }
      const stuckOrder = { id: 'order-no-pay', razorpay_payment_id: null, total_amount: 500 };
      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [stuckOrder], error: null }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce({
          update: mocks.mockUpdate.mockReturnValueOnce({
            eq: () => Promise.resolve({ error: { message: 'row gone' }, count: 0 }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [], error: null }) }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>);

      const { runRefundRecovery } = await import('@/lib/refundRecovery');
      const result = await runRefundRecovery();
      expect(result.failed).toBe(1);
      expect(result.reverted).toBe(0);
      expect(result.success).toBe(true);
    });

    it('returns success:false when the stale requires_refund select errors', async () => {
      // arrange: first select OK with empty array; stale select resolves { error: { message: 'read failed' } }
      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [], error: null }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: null, error: { message: 'read failed' } }) }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>);

      const { runRefundRecovery } = await import('@/lib/refundRecovery');
      const result = await runRefundRecovery();
      expect(result.success).toBe(false);
      expect(result.error).toBe('read failed');
    });

    it('holds a stage-3 refund whose return row is still pending', async () => {
      const staleOrder = {
        id: 'b2222222-2222-4222-8222-222222222222',
        razorpay_payment_id: 'pay_hold',
        total_amount: 240,
        restaurant_id: null,
        order_status: 'cancelled',
        delivered_at: null,
        cancellation_refund_amount: 200,
        cancellation_stage: 3,
        rider_id: '11111111-2222-3333-4444-555555555555',
        updated_at: new Date(Date.now() - 40 * 60 * 1000).toISOString(),
      };

      mocks.mockFrom
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => Promise.resolve({ data: [], error: null }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({ lt: () => Promise.resolve({ data: [staleOrder], error: null }) }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>)
        .mockReturnValueOnce({
          select: mocks.mockSelect.mockReturnValueOnce({
            eq: () => ({
              maybeSingle: () => Promise.resolve({ data: { status: 'pending' }, error: null }),
            }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>);

      const { runRefundRecovery } = await import('@/lib/refundRecovery');
      const result = await runRefundRecovery();

      expect(result.success).toBe(true);
      expect((result as { held?: number }).held).toBe(1);
      expect(razorpayMocks.payments.refund).not.toHaveBeenCalled();
    });

    it('pays the stored stage-3 refund in full — the gateway fee is not netted', async () => {
      const returnedOrder = {
        id: 'c3333333-3333-4333-8333-333333333333',
        razorpay_payment_id: 'pay_ret_3',
        total_amount: 240,
        restaurant_id: null,
        order_status: 'cancelled',
        delivered_at: null,
        cancellation_refund_amount: 200,
        cancellation_stage: 3,
        rider_id: '11111111-2222-3333-4444-555555555555',
        updated_at: new Date(Date.now() - 40 * 60 * 1000).toISOString(),
      };

      rzpFactory.getRazorpayClient.mockResolvedValue({ payments: razorpayMocks.payments });
      razorpayMocks.payments.fetch.mockResolvedValueOnce({
        amount: 24000,
        amount_refunded: 0,
        fee: 566,
      });
      razorpayMocks.payments.refund.mockResolvedValueOnce({ id: 'rfnd_3', status: 'processed' });

      let orderSelectCalls = 0;
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'order_returns') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({ data: { status: 'returned' }, error: null }),
              }),
            }),
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return {
          select: vi.fn().mockImplementation(() => {
            orderSelectCalls += 1;
            return orderSelectCalls === 1
              ? { eq: vi.fn().mockResolvedValue({ data: [], error: null }) }
              : {
                  eq: vi.fn().mockReturnValue({
                    lt: vi.fn().mockResolvedValue({ data: [returnedOrder], error: null }),
                  }),
                };
          }),
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockImplementation(() => ({
              eq: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValue({ data: { id: returnedOrder.id }, error: null }),
                }),
              }),
              then: (resolve: (v: unknown) => void) => resolve({ error: null, count: 1 }),
            })),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>;
      });

      const { runRefundRecovery } = await import('@/lib/refundRecovery');
      const result = await runRefundRecovery();

      expect(result.success).toBe(true);
      expect(result.autoRefunded).toBe(1);
      expect(razorpayMocks.payments.refund).toHaveBeenCalledWith('pay_ret_3', {
        amount: 20000,
        speed: 'normal',
      });
    });

    it('releases a refund when the stage-3 return was force_closed', async () => {
      const forceClosedOrder = {
        id: 'c4444444-4444-4444-8444-444444444444',
        razorpay_payment_id: 'pay_ret_4',
        total_amount: 240,
        restaurant_id: null,
        order_status: 'cancelled',
        delivered_at: null,
        cancellation_refund_amount: 200,
        cancellation_stage: 3,
        rider_id: '11111111-2222-3333-4444-555555555555',
        updated_at: new Date(Date.now() - 40 * 60 * 1000).toISOString(),
      };

      rzpFactory.getRazorpayClient.mockResolvedValue({ payments: razorpayMocks.payments });
      razorpayMocks.payments.fetch.mockResolvedValueOnce({
        amount: 24000,
        amount_refunded: 0,
        fee: 566,
      });
      razorpayMocks.payments.refund.mockResolvedValueOnce({ id: 'rfnd_4', status: 'processed' });

      let orderSelectCalls = 0;
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'order_returns') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({ data: { status: 'force_closed' }, error: null }),
              }),
            }),
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return {
          select: vi.fn().mockImplementation(() => {
            orderSelectCalls += 1;
            return orderSelectCalls === 1
              ? { eq: vi.fn().mockResolvedValue({ data: [], error: null }) }
              : {
                  eq: vi.fn().mockReturnValue({
                    lt: vi.fn().mockResolvedValue({ data: [forceClosedOrder], error: null }),
                  }),
                };
          }),
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockImplementation(() => ({
              eq: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValue({ data: { id: forceClosedOrder.id }, error: null }),
                }),
              }),
              then: (resolve: (v: unknown) => void) => resolve({ error: null, count: 1 }),
            })),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>;
      });

      const { runRefundRecovery } = await import('@/lib/refundRecovery');
      const result = await runRefundRecovery();

      expect(result.success).toBe(true);
      expect(result.autoRefunded).toBe(1);
      expect(razorpayMocks.payments.refund).toHaveBeenCalledWith('pay_ret_4', {
        amount: 20000,
        speed: 'normal',
      });
    });
  });
});
