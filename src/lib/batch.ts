// Batch delivery eligibility + recommendation helpers.
// Pure functions only — no DB, no network, no geometry posturing.
//
// THE batch rule (single copy in TypeScript) is DELAY-based, in minutes:
//     batched_eta_min_stop2 <= solo_eta_min_stop2 + PROMISE_BUFFER_MIN   (10)
//   AND batched_eta_min_stop2 <= promise_min_stop2
// where promise_min_stop2 = prep_remaining(stop2) + solo_travel(stop2)
//                           + PROMISE_BUFFER_MIN.
// The identical rule lives exactly once in SQL
// (supabase/migrations/20260923000000_batch_delay_gate.sql).

export const BATCH_MAX_SIZE = 2;

export interface LatLng {
  lat: number;
  lng: number;
}

export interface BatchableOrder {
  id: string;
  order_status: string | null;
  rider_id: string | null;
  batch_id: string | null;
  lat: number | null;
  lng: number | null;
  distance_km: number | null;
  rider_accepted_at?: string | null;
  food_ready_at?: string | null;
}

export interface LostBatchPair {
  riderId: string;
  orderA: BatchableOrder;
  orderB: BatchableOrder;
}

const EARTH_RADIUS_KM = 6371;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineKm(a: LatLng, b: LatLng): number {
  if (
    !a || !b ||
    typeof a.lat !== 'number' || typeof a.lng !== 'number' ||
    typeof b.lat !== 'number' || typeof b.lng !== 'number' ||
    !Number.isFinite(a.lat) || !Number.isFinite(a.lng) ||
    !Number.isFinite(b.lat) || !Number.isFinite(b.lng)
  ) {
    return 0;
  }
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const clampedH = Math.min(1, Math.max(0, h));
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(clampedH));
}

/** BUG-060 fallback constants: straight-line → road scaling and the assumed
 *  average two-wheeler city speed used to derive an ETA from distance. */
export const ROAD_FACTOR_KM = 1.3;
export const ASSUMED_TWO_WHEELER_KMPH = 22;

export interface EstimatedLeg {
  distanceKm: number;
  durationSeconds: number;
}

function secondsForKm(km: number): number {
  if (km <= 0) return 0;
  return (km / ASSUMED_TWO_WHEELER_KMPH) * 3600;
}

/**
 * Haversine straight line scaled by a road factor — the fail-open estimate an
 * accept path uses when the order row has no stored route data. Mirrors
 * haversineKm's fail-closed 0 on invalid input. Estimates are advisory: never
 * gate money or dispatch feasibility on them alone.
 */
export function estimateRoadRoute(from: LatLng, to: LatLng): EstimatedLeg {
  const km = haversineKm(from, to) * ROAD_FACTOR_KM;
  return { distanceKm: km, durationSeconds: secondsForKm(km) };
}

/**
 * Additive trip estimate resto → first → second (stop order must already be
 * resolved by suggestStops). Fails closed to 0 on invalid input.
 */
export function estimateTripRoute(resto: LatLng, first: LatLng, second: LatLng): EstimatedLeg {
  const km =
    estimateRoadRoute(resto, first).distanceKm + estimateRoadRoute(first, second).distanceKm;
  return { distanceKm: km, durationSeconds: secondsForKm(km) };
}

function stopLatLng(order: BatchableOrder): LatLng | null {
  if (order.lat === null || order.lng === null) return null;
  return { lat: order.lat, lng: order.lng };
}

export const PROMISE_BUFFER_MIN = 10;

/**
 * Prep minutes still owed for an order at `now`.
 * Ready (or missing/invalid deadline) ⇒ 0. Never negative.
 */
export function prepRemainingMinutes(
  prepDeadlineIso: string | null | undefined,
  orderStatus: string | null | undefined,
  now: Date = new Date(),
): number {
  if (orderStatus === 'ready') return 0;
  if (!prepDeadlineIso) return 0;
  const deadlineMs = new Date(prepDeadlineIso).getTime();
  if (Number.isNaN(deadlineMs)) return 0;
  return Math.max(0, (deadlineMs - now.getTime()) / 60000);
}

/**
 * THE rule. All three inputs must be finite, else fail closed (not batchable).
 * promiseMinStop2 = prepRemaining(stop2) + soloTravelMin(stop2) + PROMISE_BUFFER_MIN.
 */
export function isDelayBatchable(
  batchedEtaMinStop2: number,
  soloEtaMinStop2: number,
  promiseMinStop2: number,
): boolean {
  if (
    !Number.isFinite(batchedEtaMinStop2) ||
    !Number.isFinite(soloEtaMinStop2) ||
    !Number.isFinite(promiseMinStop2)
  ) {
    return false;
  }
  if (batchedEtaMinStop2 < 0 || soloEtaMinStop2 < 0 || promiseMinStop2 < 0) return false;
  return (
    batchedEtaMinStop2 <= soloEtaMinStop2 + PROMISE_BUFFER_MIN &&
    batchedEtaMinStop2 <= promiseMinStop2
  );
}

/**
 * Stop order for the trip: nearer-to-restaurant first (haversine pre-sort; the
 * route API is then called with this order and its distance is the tripKm).
 * Returns order ids as [firstId, secondId].
 */
export function suggestStops(
  orderA: BatchableOrder,
  orderB: BatchableOrder,
  resto: LatLng,
): [string, string] {
  const stopA = stopLatLng(orderA);
  const stopB = stopLatLng(orderB);
  if (stopA === null || stopB === null) return [orderA.id, orderB.id];
  const distA = haversineKm(resto, stopA);
  const distB = haversineKm(resto, stopB);
  return distB < distA ? [orderB.id, orderA.id] : [orderA.id, orderB.id];
}

function isHeldStatus(status: string | null): boolean {
  return status === 'preparing' || status === 'ready';
}

/**
 * Candidate pairs for a post-hoc merge: same rider, both still solo
 * (unbatched), both in a batchable status, both with coordinates.
 * Route feasibility is NOT checked here — callers must compute the real trip
 * route and apply isDelayBatchable before combining.
 */
export function findLostBatchPairs(heldSolos: BatchableOrder[]): LostBatchPair[] {
  const byRider = new Map<string, BatchableOrder[]>();
  for (const order of heldSolos) {
    if (order.rider_id === null) continue;
    if (!isHeldStatus(order.order_status)) continue;
    if (order.batch_id !== null) continue;
    if (stopLatLng(order) === null) continue;
    const group = byRider.get(order.rider_id);
    if (group) group.push(order);
    else byRider.set(order.rider_id, [order]);
  }
  const pairs: LostBatchPair[] = [];
  for (const [riderId, group] of byRider) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        pairs.push({ riderId, orderA: group[i], orderB: group[j] });
      }
    }
  }
  return pairs;
}
