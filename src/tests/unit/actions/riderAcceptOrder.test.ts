import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true })),
  verifyRiderToken: vi.fn(async () => ({
    success: true,
    session: { id: '22222222-2222-4222-8222-222222222222', phone: '9999999999', name: 'Rider' },
  })),
  verifyRiderSession: vi.fn(async () => ({ success: true })),
  signRiderSession: vi.fn(async () => 'token'),
}));
vi.mock('@/lib/validation', () => ({
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: () => true,
  getRestoCoordinates: () => ({ lat: 24.79, lng: 79.35 }),
}));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn() },
}));
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(async () => null),
  getGoogleMapsTripRouteData: vi.fn(async () => null),
}));

import { acceptOrder } from '@/app/actions/riderActions.server';
import { getGoogleMapsRouteData, getGoogleMapsTripRouteData } from '@/lib/distanceRoutes';
import { estimateRoadRoute } from '@/lib/batch';
import { clearTripRouteCaches } from '@/lib/tripRouteCache';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

const RIDER_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '33333333-3333-4333-8333-333333333333';
const RESTO = { lat: 24.79, lng: 79.35 };
const in30min = new Date(Date.now() + 30 * 60 * 1000).toISOString();
const nowIso = new Date().toISOString();

interface QueryFinal { data: unknown; error: unknown }

function makeQuery(final: QueryFinal) {
  const stub: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'in', 'not', 'order', 'limit']) {
    stub[m] = vi.fn(() => stub);
  }
  stub.update = vi.fn(() => stub);
  stub.single = vi.fn(async () => final);
  (stub as { then: (r: (f: QueryFinal) => void) => void }).then = (resolve) => {
    resolve(final);
  };
  return stub;
}

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const riderRow = {
  id: RIDER_ID,
  phone: '9999999999',
  is_online: true,
  is_active: true,
  rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_ID, status: 'active' }],
};

/** Rider holds no order; the feed/accept path is solo. */
function programSoloPath(activeOrders: unknown[] = []) {
  const ordersResults: QueryFinal[] = [
    { data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_ID }, error: null }, // existing check
    { data: {                                                           // order fetch
      distance_km: null, duration_seconds: null,
      lat: 24.81, lng: 79.36, prep_deadline: in30min, created_at: nowIso, rider_earning: null, delivery_fee: 41,
    }, error: null },
    { data: activeOrders, error: null },                                // active orders
    { data: [{ id: ORDER_ID, order_status: 'preparing' }], error: null }, // final FCFS update
  ];
  vi.mocked(supabaseAdmin.from).mockImplementation((table: string) => {
    if (table === 'riders') {
      return makeQuery({ data: riderRow, error: null });
    }
    if (table === 'orders') {
      const next = ordersResults.shift();
      if (!next) throw new Error('unexpected extra orders query');
      return makeQuery(next);
    }
    throw new Error(`unexpected table: ${table}`);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  clearTripRouteCaches();
});

async function acceptTokenOrder() {
  return acceptOrder('session-token', ORDER_ID, RIDER_ID);
}

describe('rider acceptOrder (BUG-060)', () => {
  it('solo accept: 0 direct route calls; estimate only; zero Google calls', async () => {
    programSoloPath();
    const res = await acceptTokenOrder();
    expect(res.success).toBe(true);
    expect(getGoogleMapsRouteData).not.toHaveBeenCalled();
    expect(getGoogleMapsTripRouteData).not.toHaveBeenCalled();
    const expected = estimateRoadRoute(RESTO, { lat: 24.81, lng: 79.36 });
    expect(res.distanceKm).toBe(expected.distanceKm);
  });

  it('S2-03: a rider holding an order is refused a second solo accept (no trip API call)', async () => {
    programSoloPath([{ id: '44444444-4444-4444-8444-444444444444', order_status: 'preparing' }]);
    const res = await acceptTokenOrder();
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/already have an active order/i);
    expect(getGoogleMapsTripRouteData).not.toHaveBeenCalled();
  });
});
