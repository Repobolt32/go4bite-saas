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
vi.mock('@/lib/tenant', () => ({
  getTenantSlugFromHeaders: vi.fn(async () => 'test-resto'),
  resolveTenantBySlug: vi.fn(async () => ({ id: 'tenant-1' })),
  resolveRiderTenantId: vi.fn(async () => 'tenant-1'),
  requireTenantId: vi.fn(async () => 'tenant-1'),
}));
vi.mock('@/lib/restoLocation', () => ({
  getTenantCoordinates: vi.fn(async () => ({ lat: 24.79, lng: 79.35 })),
}));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn() },
}));
vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn(async () => null),
  getGoogleMapsTripRouteData: vi.fn(async () => null),
}));

import { acceptOrder } from '@/app/actions/riderActions.server';
import { getGoogleMapsRouteData, getGoogleMapsTripRouteData } from '@/app/actions/distanceActions';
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

/** Rider holds one active solo order; the accepted order is the second (gate path). */
function programGatePath() {
  const ordersResults: QueryFinal[] = [
    { data: { rider_id: null, rapido_booked_at: null }, error: null },   // existing check
    { data: {                                                           // order fetch
      distance_km: null, duration_seconds: null,
      lat: 24.81, lng: 79.36, prep_deadline: in30min, created_at: nowIso, rider_earning: null,
    }, error: null },
    { data: [{                                                          // active orders list
      id: '44444444-4444-4444-8444-444444444444',
      lat: 24.80, lng: 79.35, distance_km: null, duration_seconds: null,
      prep_deadline: in30min, order_status: 'preparing',
    }], error: null },
    { data: [{ id: ORDER_ID, order_status: 'preparing' }], error: null }, // final FCFS update
  ];
  vi.mocked(supabaseAdmin.from).mockImplementation((table: string) => {
    if (table === 'riders') {
      return makeQuery({
        data: { id: RIDER_ID, phone: '9999999999', is_online: true, is_active: true },
        error: null,
      });
    }
    if (table === 'orders') {
      const next = ordersResults.shift();
      if (!next) throw new Error('unexpected extra orders query');
      return makeQuery(next);
    }
    if (table === 'order_returns') {
      return makeQuery({ data: [], error: null });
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
  it('second-order gate: 0 direct route calls; trip via estimates; zero Google calls', async () => {
    programGatePath();
    const res = await acceptTokenOrder();
    expect(res.success).toBe(true);
    expect(getGoogleMapsRouteData).not.toHaveBeenCalled();
    expect(getGoogleMapsTripRouteData).not.toHaveBeenCalled();
    const expected = estimateRoadRoute(RESTO, { lat: 24.81, lng: 79.36 });
    expect(res.distanceKm).toBe(expected.distanceKm);
  });

  it('second accept reuses local estimate — still zero trip API calls', async () => {
    programGatePath();
    const res1 = await acceptTokenOrder();
    expect(res1.success).toBe(true);
    programGatePath();
    const res2 = await acceptTokenOrder();
    expect(res2.success).toBe(true);
    expect(getGoogleMapsTripRouteData).not.toHaveBeenCalled();
  });
});
