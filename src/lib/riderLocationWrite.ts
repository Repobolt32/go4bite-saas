import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import { decodePolyline, remainingEtaMinutes } from '@/lib/polyline';
import { ASSUMED_TWO_WHEELER_KMPH, ROAD_FACTOR_KM, haversineKm } from '@/lib/batch';
import type { Json } from '@/types/database.types';

export interface RiderLocationWriteResult {
  success: boolean;
  error?: string;
  /** True when the ping was refused without writing anything (VC-5.3). */
  rejected?: boolean;
}

/** Fastest plausible two-wheeler speed; anything above is a spoofed jump. */
const MAX_RIDER_SPEED_KMH = 120;
/** Ignore distance below this when clocks show no elapsed time (GPS jitter). */
const ZERO_ELAPSED_TOLERANCE_KM = 0.05;

interface ActiveTripRow {
  id: string;
  route_polyline: string | null;
  duration_seconds: number | null;
  distance_km: number | null;
  lat: number | null;
  lng: number | null;
}

/**
 * Single shared location writer (diagnosis Layer 2).
 *
 * Every location write — the rider dashboard server action, the native/HTTP
 * endpoint, and the trip-start stamp — goes through here so rider presence,
 * dot history, and the active order's trip fields are stamped atomically by
 * the `record_rider_location` RPC. Do not write those tables directly.
 */
export async function recordRiderLocation(
  riderId: string,
  lat: number,
  lng: number,
  tenantId: string,
): Promise<RiderLocationWriteResult> {
  if (typeof tenantId !== 'string' || tenantId.trim() === '') {
    return { success: false, rejected: true, error: 'No active restaurant membership' };
  }

  try {
    const { data: rider, error: riderError } = await supabaseAdmin
      .from('riders')
      .select('current_location, location_updated_at, rider_memberships(restaurant_id, status, joined_at)')
      .eq('id', riderId)
      .maybeSingle();

    if (riderError) {
      logger.error('recordRiderLocation: failed to read trusted location:', riderError.message);
      return { success: false, error: riderError.message };
    }

    const previous = rider?.current_location as { lat?: unknown; lng?: unknown } | null;
    const prevLat = previous?.lat;
    const prevLng = previous?.lng;
    const prevStamp = rider?.location_updated_at;

    // S2-11: the trusted fix is global identity state. When the rider has just
    // switched restaurants, the old tenant's last fix is not a valid velocity
    // anchor for the new tenant's first ping.
    const memberships = (rider as {
      rider_memberships?: { restaurant_id?: unknown; status?: unknown; joined_at?: unknown }[];
    } | null)?.rider_memberships;
    const activeMembership = (memberships ?? []).find(
      (m) => m.restaurant_id === tenantId && m.status === 'active',
    );
    const joinedMs = typeof activeMembership?.joined_at === 'string'
      ? Date.parse(activeMembership.joined_at)
      : NaN;

    if (typeof prevLat === 'number' && typeof prevLng === 'number' && Number.isFinite(prevLat) && Number.isFinite(prevLng)) {
      const prevMs = typeof prevStamp === 'string' ? Date.parse(prevStamp) : NaN;
      const previousFixPredatesMembership =
        Number.isFinite(prevMs) && Number.isFinite(joinedMs) && prevMs < joinedMs;
      if (Number.isFinite(prevMs) && !previousFixPredatesMembership) {
        const elapsedHours = (Date.now() - prevMs) / 3_600_000;
        const km = haversineKm({ lat: prevLat, lng: prevLng }, { lat, lng });
        const impossible =
          elapsedHours > 0
            ? km / elapsedHours > MAX_RIDER_SPEED_KMH
            : km > ZERO_ELAPSED_TOLERANCE_KM;
        if (impossible) {
          logger.warn(
            `recordRiderLocation: rejected ping for rider ${riderId} — ${km.toFixed(2)} km in ${(elapsedHours * 3600).toFixed(0)} s`,
          );
          return {
            success: false,
            rejected: true,
            error: 'Location update rejected: impossible travel speed',
          };
        }
      }
    }

    const { data: activeOrders, error: readError } = await supabaseAdmin
      .from('orders')
      .select('id, route_polyline, duration_seconds, distance_km, lat, lng')
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantId)
      .eq('order_status', 'out_for_delivery');

    if (readError) {
      logger.error('recordRiderLocation: failed to read active orders:', readError.message);
      return { success: false, error: readError.message };
    }

    const stamps: Json[] = ((activeOrders ?? []) as ActiveTripRow[]).flatMap((order): Json[] => {
      const avgSpeedKmh =
        order.distance_km && order.duration_seconds && order.duration_seconds > 0
          ? order.distance_km / (order.duration_seconds / 3600)
          : ASSUMED_TWO_WHEELER_KMPH;

      if (order.route_polyline) {
        const points = decodePolyline(order.route_polyline);
        if (points.length >= 2) {
          return [
            { order_id: order.id, eta_minutes: remainingEtaMinutes(points, { lat, lng }, avgSpeedKmh) },
          ];
        }
      }

      // Straight-line fallback (BUG-060 constants): the route fetch can fail at
      // trip start (or be missing for pre-fix orders) — an estimated ETA keeps
      // recomputing instead of freezing at the accept-time value.
      if (order.lat != null && order.lng != null) {
        const km = haversineKm({ lat, lng }, { lat: order.lat, lng: order.lng }) * ROAD_FACTOR_KM;
        return [{ order_id: order.id, eta_minutes: Math.max(1, Math.ceil((km / avgSpeedKmh) * 60)) }];
      }

      return [];
    });

    // tenantDb injects p_restaurant_id; the RPC re-asserts the rider's active
    // membership and stamps only this tenant's orders.
    const { error: rpcError } = await tenantDb(tenantId).rpc('record_rider_location', {
      p_rider_id: riderId,
      p_lat: lat,
      p_lng: lng,
      p_order_stamps: stamps,
    });

    if (rpcError) {
      logger.error('recordRiderLocation: rpc failed:', rpcError.message);
      return { success: false, error: rpcError.message };
    }

    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    logger.error('recordRiderLocation: unexpected error:', message);
    return { success: false, error: message };
  }
}
