// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { haversineKm } from '@/lib/batch';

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

const RIDER_ID = '22222222-2222-2222-2222-222222222222';
const TENANT_ID = '33333333-3333-4333-8333-333333333333';
const PREV = { lat: 24.79, lng: 85.01 };
const NOW = Date.parse('2026-10-19T12:00:00.000Z');

function routeTables(rider: QueryResult, orders: QueryResult = { data: [], error: null }) {
  hoisted.from.mockImplementation((table: string) =>
    table === 'riders' ? riderQuery(rider) : ordersQuery(orders),
  );
}

describe('VC-5.3 rider GPS velocity cap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    hoisted.rpc.mockResolvedValue({ error: null });
  });

  it('rejects a ping implying >120 km/h and leaves the last trusted location/ETA untouched', async () => {
    routeTables({
      data: {
        current_location: PREV,
        location_updated_at: new Date(NOW - 60_000).toISOString(),
      },
      error: null,
    });

    // 0.02° longitude at 24.79° lat ≈ 2.02 km in 60 s ≈ 121 km/h.
    const spoofed = { lat: 24.79, lng: 85.03 };
    expect(haversineKm(PREV, spoofed) * 60).toBeGreaterThan(120);

    const result = await recordRiderLocation(RIDER_ID, spoofed.lat, spoofed.lng, TENANT_ID);

    expect(result.success).toBe(false);
    expect(result.rejected).toBe(true);
    expect(result.error).toMatch(/speed|travel/i);
    // No RPC means riders.current_location, rider_locations and the order ETA
    // stamps are all unchanged.
    expect(hoisted.rpc).not.toHaveBeenCalled();
  });

  it('accepts a legitimate <=120 km/h ping', async () => {
    routeTables({
      data: {
        current_location: PREV,
        location_updated_at: new Date(NOW - 60_000).toISOString(),
      },
      error: null,
    });

    const legit = { lat: 24.79, lng: 85.025 };
    expect(haversineKm(PREV, legit) * 60).toBeLessThan(120);

    const result = await recordRiderLocation(RIDER_ID, legit.lat, legit.lng, TENANT_ID);

    expect(result).toEqual({ success: true });
    expect(hoisted.rpc).toHaveBeenCalledWith(
      'record_rider_location',
      expect.objectContaining({ p_rider_id: RIDER_ID, p_lat: legit.lat, p_lng: legit.lng }),
    );
  });

  it('allows the first ping when there is no trusted previous location', async () => {
    routeTables({ data: { current_location: null, location_updated_at: null }, error: null });

    const result = await recordRiderLocation(RIDER_ID, 24.79, 85.01, TENANT_ID);

    expect(result).toEqual({ success: true });
    expect(hoisted.rpc).toHaveBeenCalled();
  });
});
