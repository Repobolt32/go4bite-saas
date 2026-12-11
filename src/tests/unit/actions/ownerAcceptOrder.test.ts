import { describe, it, expect, vi, beforeEach } from 'vitest';
import { acceptOrder } from '@/app/actions/ownerActions';
import { estimateRoadRoute } from '@/lib/batch';

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true })),
}));

vi.mock('@/lib/validation', () => ({
  isValidUUID: (s: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s),
  getRestoCoordinates: () => ({ lat: 24.79, lng: 79.35 }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn() },
}));

vi.mock('@/lib/tenant', () => ({
  TenantResolutionError: class TenantResolutionError extends Error {},
  requireTenant: vi.fn(async () => ({
    id: 'tenant-1',
    slug: 'demo',
    name: 'Demo',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  })),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(async () => null),
  getGoogleMapsTripRouteData: vi.fn(async () => null),
}));

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { getGoogleMapsRouteData } from '@/lib/distanceRoutes';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const RESTO = { lat: 24.79, lng: 79.35 };
const DEST = { lat: 24.81, lng: 79.36 };

type Outcome = { data: unknown; error: unknown };
type Queued = { outcome: Outcome; onUpdate?: (payload: Record<string, unknown>) => void };

function makeQuery(outcome: Outcome, onUpdate?: (payload: Record<string, unknown>) => void) {
  const q = {
    select: vi.fn(() => q),
    eq: vi.fn(() => q),
    is: vi.fn(() => q),
    in: vi.fn(() => q),
    not: vi.fn(() => q),
    order: vi.fn(() => q),
    limit: vi.fn(() => q),
    update: vi.fn((payload: Record<string, unknown>) => {
      onUpdate?.(payload);
      return q;
    }),
    single: vi.fn(async () => outcome),
    maybeSingle: vi.fn(async () => outcome),
  };
  return q;
}

const RELEASED_COD = {
  restaurant_id: 'tenant-1',
  payment_method: 'cod',
  payment_status: 'pending',
  paid_at: null,
  created_at: new Date(Date.now() - 60_000).toISOString(),
};

const fromMock = vi.mocked(supabaseAdmin.from);

function program(orderQueries: Queued[]) {
  const settings = makeQuery({ data: { prep_time_minutes: 20 }, error: null });
  const queue = [...orderQueries];
  fromMock.mockImplementation((table: string) => {
    if (table === 'restaurant_settings') return settings as never;
    const next = queue.shift();
    if (!next) throw new Error(`Unexpected extra query to ${table}`);
    return makeQuery(next.outcome, next.onUpdate) as never;
  });
}

let updatePayload: Record<string, unknown> | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  updatePayload = null;
});

describe('owner acceptOrder — stored route data, no Google calls (BUG-060)', () => {
  it('uses stored distance_km/duration_seconds and makes zero Google calls', async () => {
    const fetchOutcome: Outcome = {
      data: {
        id: ORDER_ID,
        order_status: 'confirmed',
        lat: DEST.lat,
        lng: DEST.lng,
        total_amount: 350,
        distance_km: 2.9,
        duration_seconds: 480,
        ...RELEASED_COD,
      },
      error: null,
    };
    program([
      { outcome: fetchOutcome },
      {
        outcome: { data: { id: ORDER_ID }, error: null },
        onUpdate: (p) => { updatePayload = p; },
      },
    ]);

    const result = await acceptOrder(ORDER_ID);

    expect(result.success).toBe(true);
    expect(getGoogleMapsRouteData).not.toHaveBeenCalled();
    expect(fromMock).toHaveBeenCalledWith('orders');
    expect(fromMock).toHaveBeenCalledWith('restaurant_settings');
    expect(updatePayload).not.toBeNull();
    expect(updatePayload!.distance_km).toBe(2.9);
    expect(updatePayload!.duration_seconds).toBe(480);
    expect(updatePayload!.order_status).toBe('preparing');
    expect(typeof updatePayload!.prep_deadline).toBe('string');
    expect(updatePayload!.eta_minutes).not.toBeNull();
  });

  it('falls back to the haversine road estimate when stored fields are missing', async () => {
    const fetchOutcome: Outcome = {
      data: {
        id: ORDER_ID,
        order_status: 'confirmed',
        lat: DEST.lat,
        lng: DEST.lng,
        total_amount: 350,
        distance_km: null,
        duration_seconds: null,
        ...RELEASED_COD,
      },
      error: null,
    };
    program([
      { outcome: fetchOutcome },
      {
        outcome: { data: { id: ORDER_ID }, error: null },
        onUpdate: (p) => { updatePayload = p; },
      },
    ]);

    const result = await acceptOrder(ORDER_ID);

    const est = estimateRoadRoute(RESTO, DEST);
    expect(result.success).toBe(true);
    expect(getGoogleMapsRouteData).not.toHaveBeenCalled();
    expect(updatePayload!.distance_km).toBeCloseTo(est.distanceKm, 6);
    expect(updatePayload!.duration_seconds).toBe(Math.round(est.durationSeconds));
    expect(updatePayload!.eta_minutes).not.toBeNull();
  });
});
