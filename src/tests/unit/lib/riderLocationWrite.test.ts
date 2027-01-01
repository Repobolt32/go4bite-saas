import { describe, it, expect, beforeEach, vi } from 'vitest';
import { encodePolyline } from '@/lib/polyline';
import { haversineKm, ROAD_FACTOR_KM } from '@/lib/batch';

const hoisted = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: hoisted.from, rpc: hoisted.rpc },
}));

import { recordRiderLocation } from '@/lib/riderLocationWrite';

interface QueryResult {
  data: unknown;
  error: { message: string } | null;
}

function ordersQuery(result: QueryResult): Record<string, unknown> {
  const builder: Record<string, unknown> = {};
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn(() => builder);
  (builder as { then: (resolve: (v: QueryResult) => void) => void }).then = (resolve) => resolve(result);
  return builder;
}

function riderQuery(result: QueryResult): Record<string, unknown> {
  const builder: Record<string, unknown> = {};
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn(() => builder);
  builder.maybeSingle = vi.fn(async () => result);
  return builder;
}

/** Existing cases start with no trusted previous ping (VC-5.3 first-ping path). */
function routeTables(ordersBuilder: Record<string, unknown>, rider: QueryResult = { data: null, error: null }) {
  hoisted.from.mockImplementation((table: string) =>
    table === 'riders' ? riderQuery(rider) : ordersBuilder,
  );
}

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

const ROUTE = encodePolyline([
  { lat: 24.78, lng: 85.0 },
  { lat: 24.79, lng: 85.01 },
  { lat: 24.8, lng: 85.02 },
]);

describe('recordRiderLocation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.rpc.mockResolvedValue({ error: null });
  });

  it('calls the RPC with no stamps when the rider has no active order', async () => {
    routeTables(ordersQuery({ data: [], error: null }));

    const result = await recordRiderLocation('rider-1', 24.79, 85.01, TENANT_ID);

    expect(result).toEqual({ success: true });
    expect(hoisted.rpc).toHaveBeenCalledWith('record_rider_location', {
      p_restaurant_id: TENANT_ID,
      p_rider_id: 'rider-1',
      p_lat: 24.79,
      p_lng: 85.01,
      p_order_stamps: [],
    });
  });

  it('computes an eta stamp for an active order with a stored route', async () => {
    routeTables(
      ordersQuery({
        data: [{ id: 'order-1', route_polyline: ROUTE, duration_seconds: 600, distance_km: 2.2 }],
        error: null,
      }),
    );

    const result = await recordRiderLocation('rider-1', 24.78, 85.0, TENANT_ID);

    expect(result).toEqual({ success: true });
    expect(hoisted.rpc).toHaveBeenCalledWith('record_rider_location', {
      p_restaurant_id: TENANT_ID,
      p_rider_id: 'rider-1',
      p_lat: 24.78,
      p_lng: 85.0,
      p_order_stamps: [{ order_id: 'order-1', eta_minutes: expect.any(Number) }],
    });
  });

  it('skips orders that have no stored route and no destination coordinates', async () => {
    routeTables(
      ordersQuery({
        data: [{ id: 'order-1', route_polyline: null, duration_seconds: 600, distance_km: 2.2, lat: null, lng: null }],
        error: null,
      }),
    );

    await recordRiderLocation('rider-1', 24.79, 85.01, TENANT_ID);

    expect(hoisted.rpc).toHaveBeenCalledWith(
      'record_rider_location',
      expect.objectContaining({ p_order_stamps: [] }),
    );
  });

  it('falls back to a straight-line ETA when the order has no stored route', async () => {
    routeTables(
      ordersQuery({
        data: [{ id: 'order-1', route_polyline: null, duration_seconds: 600, distance_km: 2.2, lat: 24.8, lng: 85.02 }],
        error: null,
      }),
    );

    const avgSpeedKmh = 2.2 / (600 / 3600);
    const km = haversineKm({ lat: 24.78, lng: 85.0 }, { lat: 24.8, lng: 85.02 }) * ROAD_FACTOR_KM;
    const expectedEta = Math.max(1, Math.ceil((km / avgSpeedKmh) * 60));

    const result = await recordRiderLocation('rider-1', 24.78, 85.0, TENANT_ID);

    expect(result).toEqual({ success: true });
    expect(hoisted.rpc).toHaveBeenCalledWith('record_rider_location', {
      p_restaurant_id: TENANT_ID,
      p_rider_id: 'rider-1',
      p_lat: 24.78,
      p_lng: 85.0,
      p_order_stamps: [{ order_id: 'order-1', eta_minutes: expectedEta }],
    });
  });

  it('uses the assumed two-wheeler speed for the fallback when the order has no trip metrics', async () => {
    routeTables(
      ordersQuery({
        data: [{ id: 'order-1', route_polyline: null, duration_seconds: null, distance_km: null, lat: 24.8, lng: 85.02 }],
        error: null,
      }),
    );

    const km = haversineKm({ lat: 24.78, lng: 85.0 }, { lat: 24.8, lng: 85.02 }) * ROAD_FACTOR_KM;
    const expectedEta = Math.max(1, Math.ceil((km / 22) * 60));

    await recordRiderLocation('rider-1', 24.78, 85.0, TENANT_ID);

    expect(hoisted.rpc).toHaveBeenCalledWith(
      'record_rider_location',
      expect.objectContaining({
        p_order_stamps: [{ order_id: 'order-1', eta_minutes: expectedEta }],
      }),
    );
  });

  it('returns an error when the active-order read fails', async () => {
    routeTables(ordersQuery({ data: null, error: { message: 'read boom' } }));

    const result = await recordRiderLocation('rider-1', 24.79, 85.01, TENANT_ID);

    expect(result).toEqual({ success: false, error: 'read boom' });
    expect(hoisted.rpc).not.toHaveBeenCalled();
  });

  it('returns an error when the RPC fails', async () => {
    routeTables(ordersQuery({ data: [], error: null }));
    hoisted.rpc.mockResolvedValueOnce({ error: { message: 'rpc boom' } });

    const result = await recordRiderLocation('rider-1', 24.79, 85.01, TENANT_ID);

    expect(result).toEqual({ success: false, error: 'rpc boom' });
  });

  it('reads active orders and writes the location with the tenant', async () => {
    const orders = ordersQuery({ data: [], error: null });
    routeTables(orders);

    const result = await recordRiderLocation('rider-1', 24.79, 85.01, TENANT_ID);

    expect(result).toEqual({ success: true });
    expect(orders.eq as ReturnType<typeof vi.fn>).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
    expect(hoisted.rpc).toHaveBeenCalledWith(
      'record_rider_location',
      expect.objectContaining({ p_restaurant_id: TENANT_ID }),
    );
  });

  it('does not apply the previous tenant fix as a velocity anchor after a switch', async () => {
    const beforeJoin = new Date(Date.now() - 10 * 60_000).toISOString();
    const joinedAt = new Date(Date.now() - 9 * 60_000).toISOString();
    routeTables(
      ordersQuery({ data: [], error: null }),
      {
        data: {
          current_location: { lat: 0, lng: 0 },
          location_updated_at: beforeJoin,
          rider_memberships: [
            { restaurant_id: TENANT_ID, status: 'active', joined_at: joinedAt },
          ],
        },
        error: null,
      },
    );

    const result = await recordRiderLocation('rider-1', 24.79, 85.01, TENANT_ID);

    expect(result).toEqual({ success: true });
    expect(hoisted.rpc).toHaveBeenCalled();
  });

  it('accepts an unchanged same-point ping 60 s after the previous fix (S3 stationary heartbeat)', async () => {
    // A parked rider's heartbeat re-uploads the identical position; the server
    // must keep accepting it (zero distance is never impossible travel).
    const prevStamp = new Date(Date.now() - 60_000).toISOString();
    routeTables(
      ordersQuery({ data: [], error: null }),
      {
        data: {
          current_location: { lat: 24.79, lng: 85.01 },
          location_updated_at: prevStamp,
          rider_memberships: [
            { restaurant_id: TENANT_ID, status: 'active', joined_at: new Date(Date.now() - 3600_000).toISOString() },
          ],
        },
        error: null,
      },
    );

    const result = await recordRiderLocation('rider-1', 24.79, 85.01, TENANT_ID);

    expect(result).toEqual({ success: true });
    expect(hoisted.rpc).toHaveBeenCalledWith('record_rider_location', {
      p_restaurant_id: TENANT_ID,
      p_rider_id: 'rider-1',
      p_lat: 24.79,
      p_lng: 85.01,
      p_order_stamps: [],
    });
  });

  it('still rejects a genuinely impossible jump between pings', async () => {
    // Same seam, opposite case: acceptance of stationary heartbeats must not
    // mean the spoofing guard went away.
    const prevStamp = new Date(Date.now() - 60_000).toISOString();
    routeTables(
      ordersQuery({ data: [], error: null }),
      {
        data: {
          current_location: { lat: 24.89, lng: 85.11 },
          location_updated_at: prevStamp,
          rider_memberships: [
            { restaurant_id: TENANT_ID, status: 'active', joined_at: new Date(Date.now() - 3600_000).toISOString() },
          ],
        },
        error: null,
      },
    );

    const result = await recordRiderLocation('rider-1', 24.79, 85.01, TENANT_ID);

    expect(result).toEqual({
      success: false,
      rejected: true,
      error: 'Location update rejected: impossible travel speed',
    });
    expect(hoisted.rpc).not.toHaveBeenCalled();
  });

  it('refuses to write without a tenant', async () => {
    const orders = ordersQuery({ data: [], error: null });
    routeTables(orders);

    const result = await recordRiderLocation('rider-1', 24.79, 85.01, '');

    expect(result).toEqual({
      success: false,
      rejected: true,
      error: 'No active restaurant membership',
    });
    expect(hoisted.from).not.toHaveBeenCalled();
    expect(hoisted.rpc).not.toHaveBeenCalled();
  });
});

