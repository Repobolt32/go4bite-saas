import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockNot: vi.fn(),
  mockIs: vi.fn(),
  mockGte: vi.fn(),
  mockOrder: vi.fn(),
  mockIn: vi.fn(),
  mockUpdate: vi.fn(),
  mockSingle: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: vi.fn(async () => ({
    kind: 'path',
    tenant: { id: 'tenant-1', slug: 'demo', name: 'Demo', status: 'active' },
  })),
  resolveReadTenant: vi.fn(async () => ({ ok: true, tenantId: 'tenant-1', source: 'path' })),
  resolveOrderTenant: vi.fn(async () => ({ tenantId: 'tenant-1', source: 'path' })),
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
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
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

import { getLostBatchAlerts, combineHeldPair } from '@/app/actions/ownerActions';
import { clearTripRouteCaches, matrixLegKey } from '@/lib/tripRouteCache';
import { clearBatchMatrixCaches } from '@/lib/batchMatrix';

const ORDER_A_ID = '11111111-2222-3333-4444-555555555555';
const ORDER_B_ID = '22222222-3333-4444-5555-666666666666';
const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const OTHER_RIDER_ID = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';

const heldRowA = {
  id: ORDER_A_ID,
  order_status: 'preparing',
  rider_id: RIDER_ID,
  batch_id: null,
  lat: 24.8,
  lng: 85.02,
  distance_km: 1.5,
  duration_seconds: 240,            // A: 4 min solo
  prep_deadline: null,
  rider_accepted_at: '2026-05-31T10:00:00.000Z',
  food_ready_at: null,
  delivery_fee: 99,
  rider_earning: 24,
  rider_base_pay: 24,
  eta_minutes: 10,
  restaurant_id: 'tenant-1',
};
const heldRowB = {
  id: ORDER_B_ID,
  order_status: 'ready',
  rider_id: RIDER_ID,
  batch_id: null,
  lat: 24.806,
  lng: 85.026,
  distance_km: 2.2,
  duration_seconds: 300,            // B: 5 min solo (B is stop-2: farther, 2.2km)
  prep_deadline: '2099-01-01T00:00:00.000Z',
  rider_accepted_at: null,
  food_ready_at: null,
  delivery_fee: 99,
  rider_earning: 36,
  rider_base_pay: 36,
  eta_minutes: 12,
  restaurant_id: 'tenant-1',
};
const activeRiderRow = {
  id: RIDER_ID,
  name: 'Rider X',
  phone: '9999999999',
  current_location: { lat: 24.791, lng: 85.011 },
  is_online: true,
  is_active: true,
  rider_memberships: [{ id: 'membership-1', restaurant_id: 'tenant-1', status: 'active' }],
};

// held solos: select → eq(restaurant_id) → in → not → is → is → is (promise)
const heldChain = (data: unknown) => ({
  select: () => ({
    eq: () => ({
      in: () => ({
        not: () => ({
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
// riders: select → in (promise)
const ridersChain = (data: unknown) => ({
  select: () => ({
    in: () => Promise.resolve({ data, error: null }),
  }),
});

describe('getLostBatchAlerts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tripMocks.getGoogleMapsRouteData.mockReset();
    tripMocks.getGoogleMapsTripRouteData.mockReset();
    tripMocks.getGoogleMapsRouteMatrixData.mockReset();
    tripMocks.getGoogleMapsRouteMatrixData.mockResolvedValue(null);
    clearTripRouteCaches();
    clearBatchMatrixCaches();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  });

  it('should reject without admin session', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

    const result = await getLostBatchAlerts();
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('should return empty array when no held solos exist', async () => {
    mocks.mockFrom.mockReturnValueOnce(heldChain([]));

    const result = await getLostBatchAlerts();
    expect(result.success).toBe(true);
    expect(result.data).toEqual([]);
  });

  it('should return a merge-kind alert for an eligible same-rider pair', async () => {
    mocks.mockFrom
      .mockReturnValueOnce(heldChain([heldRowA, heldRowB]))
      .mockReturnValueOnce(ridersChain([activeRiderRow]));
    const resto = { lat: 24.79, lng: 85.01 };
    const first = { lat: 24.8, lng: 85.02 };
    const second = { lat: 24.806, lng: 85.026 };
    const m = new Map<string, { distanceKm: number; durationSeconds: number }>();
    m.set(matrixLegKey(resto, first), { distanceKm: 1.0, durationSeconds: Math.round(1.0 / 22 * 3600) });
    m.set(matrixLegKey(first, second), { distanceKm: 1.0, durationSeconds: Math.round(1.0 / 22 * 3600) });
    m.set(matrixLegKey(resto, second), { distanceKm: 2.2, durationSeconds: Math.round(2.2 / 22 * 3600) });
    tripMocks.getGoogleMapsRouteMatrixData.mockResolvedValueOnce(m);

    const result = await getLostBatchAlerts();
    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(1);
    const alert = result.data![0];
    expect(alert.kind).toBe('merge');
    expect(alert.riderId).toBe(RIDER_ID);
    expect(alert.riderName).toBe('Rider X');
    expect(alert.orderAId).toBe(ORDER_A_ID);
    expect(alert.orderBId).toBe(ORDER_B_ID);
    expect(typeof alert.tripKm).toBe('number');
  });

  it('should return empty when trip ETA misses stop-2 promise', async () => {
    const oppositeB = { ...heldRowB, lat: 24.78, lng: 85.0 };
    mocks.mockFrom
      .mockReturnValueOnce(heldChain([heldRowA, oppositeB]))
      .mockReturnValueOnce(ridersChain([activeRiderRow]));
    const resto = { lat: 24.79, lng: 85.01 };
    const first = { lat: 24.8, lng: 85.02 };
    const second = { lat: 24.78, lng: 85.0 };
    // 20km hop at 22km/h ≈ 3273s (54.5min) → batched ETA ≈ 57min > promise 15min
    const m = new Map<string, { distanceKm: number; durationSeconds: number }>();
    m.set(matrixLegKey(resto, first), { distanceKm: 1.0, durationSeconds: Math.round(1.0 / 22 * 3600) });
    m.set(matrixLegKey(first, second), { distanceKm: 20.0, durationSeconds: Math.round(20.0 / 22 * 3600) });
    m.set(matrixLegKey(resto, second), { distanceKm: 2.0, durationSeconds: Math.round(2.0 / 22 * 3600) });
    tripMocks.getGoogleMapsRouteMatrixData.mockResolvedValueOnce(m);

    const result = await getLostBatchAlerts();
    expect(result.success).toBe(true);
    expect(result.data).toEqual([]);
  });

  it('should alert even when the holding rider is offline (online ignored per G1)', async () => {
    mocks.mockFrom
      .mockReturnValueOnce(heldChain([heldRowA, heldRowB]))
      .mockReturnValueOnce(ridersChain([{ ...activeRiderRow, is_online: false }]));
    const resto = { lat: 24.79, lng: 85.01 };
    const first = { lat: 24.8, lng: 85.02 };
    const second = { lat: 24.806, lng: 85.026 };
    const m = new Map<string, { distanceKm: number; durationSeconds: number }>();
    m.set(matrixLegKey(resto, first), { distanceKm: 1.0, durationSeconds: Math.round(1.0 / 22 * 3600) });
    m.set(matrixLegKey(first, second), { distanceKm: 1.0, durationSeconds: Math.round(1.0 / 22 * 3600) });
    m.set(matrixLegKey(resto, second), { distanceKm: 2.2, durationSeconds: Math.round(2.2 / 22 * 3600) });
    tripMocks.getGoogleMapsRouteMatrixData.mockResolvedValueOnce(m);

    const result = await getLostBatchAlerts();
    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(1);
  });

  it('should exclude pairs whose rider is inactive', async () => {
    mocks.mockFrom
      .mockReturnValueOnce(heldChain([heldRowA, heldRowB]))
      .mockReturnValueOnce(ridersChain([{ ...activeRiderRow, is_active: false }]));

    const result = await getLostBatchAlerts();
    expect(result.success).toBe(true);
    expect(result.data).toEqual([]);
  });

  it('BUG-017: prices merge alerts from the authoritative matrix route', async () => {
    mocks.mockFrom
      .mockReturnValueOnce(heldChain([heldRowA, heldRowB]))
      .mockReturnValueOnce(ridersChain([activeRiderRow]));

    const result = await getLostBatchAlerts();
    expect(tripMocks.getGoogleMapsRouteMatrixData).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(1);
    expect(result.data![0].tripKm).toBeGreaterThan(0);
  });

  it('should suppress held pairs when trip ETA misses stop-2 promise', async () => {
    const farHeldB = {
      ...heldRowB,
      lat: 24.95,
      lng: 85.15,
      distance_km: 8,
      duration_seconds: 1300,
    };
    mocks.mockFrom
      .mockReturnValueOnce(heldChain([heldRowA, farHeldB]))
      .mockReturnValueOnce(ridersChain([activeRiderRow]));

    const result = await getLostBatchAlerts();
    expect(tripMocks.getGoogleMapsRouteMatrixData).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    expect(result.data).toEqual([]);
  });

  it('V2.9: excludes held pairs from different restaurants', async () => {
    mocks.mockFrom
      .mockReturnValueOnce(heldChain([{ ...heldRowA, restaurant_id: 'tenant-1' }, { ...heldRowB, restaurant_id: 'tenant-2' }]))
      .mockReturnValueOnce(ridersChain([activeRiderRow]));

    const result = await getLostBatchAlerts();
    expect(result.success).toBe(true);
    expect(result.data).toEqual([]);
  });
});

describe('combineHeldPair', () => {
  const tripRoute = {
    distanceKm: 2.0,
    durationSeconds: 400,
    legs: [
      { distanceKm: 1.0, durationSeconds: 200 },
      { distanceKm: 1.0, durationSeconds: 200 },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    tripMocks.getGoogleMapsRouteData.mockReset();
    tripMocks.getGoogleMapsTripRouteData.mockReset();
    tripMocks.getGoogleMapsRouteMatrixData.mockReset();
    tripMocks.getGoogleMapsRouteMatrixData.mockResolvedValue(null);
    clearTripRouteCaches();
    clearBatchMatrixCaches();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

    const chain = {
      select: mocks.mockSelect,
      eq: mocks.mockEq,
      not: mocks.mockNot,
      is: mocks.mockIs,
      gte: mocks.mockGte,
      order: mocks.mockOrder,
      in: mocks.mockIn,
      update: mocks.mockUpdate,
      single: mocks.mockSingle,
    };
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockNot.mockReturnValue(chain);
    mocks.mockIs.mockReturnValue(chain);
    mocks.mockGte.mockReturnValue(chain);
    mocks.mockIn.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
  });

  it('should reject invalid order IDs', async () => {
    const result = await combineHeldPair('not-a-uuid', ORDER_B_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Invalid order ID');
  });

  it('should reject merging an order with itself', async () => {
    const result = await combineHeldPair(ORDER_A_ID, ORDER_A_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Cannot batch an order with itself');
  });

  it('V2.9: should reject merging orders from different restaurants', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: { ...heldRowA, restaurant_id: 'tenant-1' }, error: null })
      .mockResolvedValueOnce({ data: { ...heldRowB, restaurant_id: 'tenant-2' }, error: null });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/different restaurants/i);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('should block pairs held by different riders', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: heldRowA, error: null })
      .mockResolvedValueOnce({ data: { ...heldRowB, rider_id: OTHER_RIDER_ID }, error: null });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(false);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('should block when the holding rider is inactive (online ignored)', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: heldRowA, error: null })
      .mockResolvedValueOnce({ data: heldRowB, error: null })
      .mockResolvedValueOnce({
        data: { ...activeRiderRow, is_online: false, is_active: false },
        error: null,
      });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(false);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('should merge when the holding rider is offline but active', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: heldRowA, error: null })
      .mockResolvedValueOnce({ data: heldRowB, error: null })
      .mockResolvedValueOnce({
        data: { ...activeRiderRow, is_online: false, is_active: true },
        error: null,
      });
    tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce(tripRoute);
    mocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(true);
    expect(mocks.mockRpc).toHaveBeenCalledWith(
      'join_batch_held_pair',
      expect.objectContaining({ p_order_a_id: ORDER_A_ID, p_order_b_id: ORDER_B_ID }),
    );
  });

  it('rounds the batched trip duration before writing stop-2 duration_seconds (T-006 class)', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: heldRowA, error: null })
      .mockResolvedValueOnce({ data: heldRowB, error: null })
      .mockResolvedValueOnce({ data: activeRiderRow, error: null });
    tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({
      ...tripRoute,
      durationSeconds: 400.6,
    });
    mocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(true);
    expect(mocks.mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ duration_seconds: 401 }),
      { count: 'exact' },
    );
  });

  it('should block held pairs when trip ETA misses promise', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: heldRowA, error: null })
      .mockResolvedValueOnce({ data: { ...heldRowB, lat: 24.78, lng: 85.0 }, error: null })
      .mockResolvedValueOnce({ data: activeRiderRow, error: null });
    tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ ...tripRoute, distanceKm: 99, durationSeconds: 6000 });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/miss its promise/);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('should block when the trip route is unavailable', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: heldRowA, error: null })
      .mockResolvedValueOnce({ data: heldRowB, error: null })
      .mockResolvedValueOnce({ data: activeRiderRow, error: null });
    tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce(null);

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(false);
    expect(result.error).toContain('Route unavailable');
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('should block when trip exceeds buffer (fail closed)', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: heldRowA, error: null })
      .mockResolvedValueOnce({ data: heldRowB, error: null })
      .mockResolvedValueOnce({ data: activeRiderRow, error: null });
    tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ ...tripRoute, distanceKm: 99, durationSeconds: 6000 });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/miss its promise/);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('should block held pairs when trip ETA misses promise (4.0 km detour)', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: heldRowA, error: null })
      .mockResolvedValueOnce({ data: heldRowB, error: null })
      .mockResolvedValueOnce({ data: activeRiderRow, error: null });
    tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce({ ...tripRoute, distanceKm: 4.0, durationSeconds: 6000 });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/miss its promise/);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('should join via join_batch_held_pair with trip pricing split onto the final stop', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: heldRowA, error: null })
      .mockResolvedValueOnce({ data: heldRowB, error: null })
      .mockResolvedValueOnce({ data: activeRiderRow, error: null });
    tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce(tripRoute);
    mocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(true);

    // S2-10 / ADR-0005: each stop is paid its own stored delivery fee.
    expect(mocks.mockRpc).toHaveBeenCalledWith(
      'join_batch_held_pair',
      expect.objectContaining({
        p_order_a_id: ORDER_A_ID,
        p_order_b_id: ORDER_B_ID,
        p_rider_id: RIDER_ID,
        p_stop_order: [ORDER_A_ID, ORDER_B_ID],
        p_earning_a: 24,
        p_earning_b: 36,
        p_trip_km: tripRoute.distanceKm,
        p_batched_eta_min_stop2: 400 / 60,
        p_solo_eta_min_stop2: 5,
        p_promise_min_stop2: 15,
        p_trip_dead_miles: 0,
        p_created_by: 'admin',
      }),
    );
    expect(result.data).toEqual(
      expect.objectContaining({
        orderAId: ORDER_A_ID,
        orderBId: ORDER_B_ID,
        riderId: RIDER_ID,
        riderName: 'Rider X',
        tripKm: tripRoute.distanceKm,
      }),
    );
    expect(typeof result.data!.batchId).toBe('string');
  });

  it('should surface join_batch_held_pair RPC errors (owner-owner + startRiding races)', async () => {
    mocks.mockSingle
      .mockResolvedValueOnce({ data: heldRowA, error: null })
      .mockResolvedValueOnce({ data: heldRowB, error: null })
      .mockResolvedValueOnce({ data: activeRiderRow, error: null });
    tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce(tripRoute);
    mocks.mockRpc.mockResolvedValueOnce({
      error: { message: 'join_batch_held_pair: order B not eligible' },
    });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBe('join_batch_held_pair: order B not eligible');
  });

  it('applies return pay to stop 2 only and preserves each stop frozen peak pay (#150)', async () => {
    const { getRiderPayoutConfig } = await import('@/lib/riderPayoutConfig');
    vi.mocked(getRiderPayoutConfig).mockResolvedValueOnce({
      perKmRate: 12,
      returnPayEnabled: true,
      returnPayPerKm: 3,
    });
    mocks.mockSingle
      .mockResolvedValueOnce({ data: { ...heldRowA, rider_peak_pay: 10 }, error: null })
      .mockResolvedValueOnce({ data: { ...heldRowB, rider_peak_pay: 25 }, error: null })
      .mockResolvedValueOnce({ data: activeRiderRow, error: null });
    tripMocks.getGoogleMapsTripRouteData.mockResolvedValueOnce(tripRoute);
    mocks.mockRpc.mockResolvedValueOnce({ error: null });

    const result = await combineHeldPair(ORDER_A_ID, ORDER_B_ID);
    expect(result.success).toBe(true);
    // Stop 1 (A, 1.5 km): base 24 + return 0 + peak 10 = 34
    // Stop 2 (B, 2.2 km): base 36 + round(2.2 * 3) = 7 + peak 25 = 68
    expect(mocks.mockRpc).toHaveBeenCalledWith(
      'join_batch_held_pair',
      expect.objectContaining({
        p_earning_a: 34,
        p_base_pay_a: 24,
        p_return_pay_a: 0,
        p_earning_b: 68,
        p_base_pay_b: 36,
        p_return_pay_b: 7,
      }),
    );
  });
});
