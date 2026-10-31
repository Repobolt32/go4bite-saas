// BUG-061 Option A: batch feasibility engine.
// Pre-filter with pure haversine estimates -> ONE Distance Matrix call for
// survivors -> authoritative delay-gate verdicts. A module-level snapshot
// cache debounces recomputes of unchanged state (<=1 per 60s window per
// scope); a changed pair stamp recomputes immediately.

import {
  estimateRoadRoute,
  estimateTripRoute,
  isDelayBatchable,
  prepRemainingMinutes,
  PROMISE_BUFFER_MIN,
  suggestStops,
  type BatchableOrder,
  type LatLng,
} from './batch';
import { getCachedLegRoute, matrixLegKey, setCachedLegRoute } from './tripRouteCache';

export type MatrixPoint = LatLng;
export interface LegData { distanceKm: number; durationSeconds: number }
export type MatrixResult = Map<string, LegData>;
export type MatrixFetch = (origins: MatrixPoint[], destinations: MatrixPoint[]) => Promise<MatrixResult | null>;

export interface GatePairOrder {
  id: string;
  lat: number | null;
  lng: number | null;
  distance_km: number | null;
  duration_seconds: number | null;
  prep_deadline: string | null;
  order_status: string | null;
}

export interface GatePair {
  key: string;
  orderA: GatePairOrder;
  orderB: GatePairOrder;
}

export interface PairVerdict {
  feasible: boolean;
  firstIsA: boolean;
  tripKm: number;
  distA: number;
  distB: number;
  soloEtaSecStop2: number;
}

export interface GateOptions {
  /** true = F8 both-ready dispatch (recommendations/alerts); false = rider offer gate. */
  includeFirstPrep: boolean;
}

export const SNAPSHOT_MIN_TTL_MS = 60_000;
export const SNAPSHOT_MAX_TTL_MS = 300_000;
export const MATRIX_MAX_ELEMENTS = 625;

const snapshotCache = new Map<string, { stamp: string; ts: number; verdicts: Map<string, PairVerdict> }>();

export function clearBatchMatrixCaches(): void {
  snapshotCache.clear();
}

function toBatchable(o: GatePairOrder): BatchableOrder {
  return {
    id: o.id,
    order_status: o.order_status,
    rider_id: null,
    batch_id: null,
    lat: o.lat,
    lng: o.lng,
    distance_km: o.distance_km,
  };
}

function pt(o: GatePairOrder): MatrixPoint {
  return { lat: o.lat as number, lng: o.lng as number };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function stopOrderOf(pair: GatePair, resto: LatLng): { first: GatePairOrder; second: GatePairOrder; firstIsA: boolean } {
  const [firstId] = suggestStops(toBatchable(pair.orderA), toBatchable(pair.orderB), resto);
  const firstIsA = firstId === pair.orderA.id;
  return firstIsA
    ? { first: pair.orderA, second: pair.orderB, firstIsA }
    : { first: pair.orderB, second: pair.orderA, firstIsA };
}

/** State stamp: any id/status/route/prep change invalidates the snapshot. */
export function computeStamp(pairs: GatePair[]): string {
  const part = (o: GatePairOrder) =>
    `${o.id}:${o.order_status}:${o.distance_km}:${o.duration_seconds}:${o.lat},${o.lng}:${o.prep_deadline ?? ''}`;
  return pairs.map((p) => `${part(p.orderA)}|${part(p.orderB)}`).sort().join(';');
}

export function shouldRecompute(scope: string, stamp: string, now: number = Date.now()): boolean {
  const entry = snapshotCache.get(scope);
  if (!entry) return true;
  const age = now - entry.ts;
  if (age >= SNAPSHOT_MAX_TTL_MS) return true;
  if (entry.stamp === stamp) return age > SNAPSHOT_MIN_TTL_MS;
  // State changed (new pair / status / route / prep): cached verdicts are
  // stale — recompute now. The 60s debounce above only throttles unchanged
  // state, whose verdicts are identical anyway.
  return true;
}

/**
 * Coarse haversine sieve — rejects obviously-unbatchable pairs before any
 * network. Uses the permissive gate form (no first-stop prep term) so it
 * never over-excludes for either caller formula.
 */
export function prefilterPairs(resto: LatLng, pairs: GatePair[], now: Date = new Date()): GatePair[] {
  const survivors: GatePair[] = [];
  for (const pair of pairs) {
    const { orderA: a, orderB: b } = pair;
    if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) continue;
    const { first, second } = stopOrderOf(pair, resto);
    const trip = estimateTripRoute(resto, pt(first), pt(second));
    const soloSecond = estimateRoadRoute(resto, pt(second));
    const prepRemSecond = prepRemainingMinutes(second.prep_deadline, second.order_status, now);
    if (
      isDelayBatchable(
        trip.durationSeconds / 60,
        soloSecond.durationSeconds / 60,
        prepRemSecond + soloSecond.durationSeconds / 60 + PROMISE_BUFFER_MIN
      )
    ) {
      survivors.push(pair);
    }
  }
  return survivors;
}

export function buildMatrixInputs(
  resto: LatLng,
  pairs: GatePair[]
): { origins: MatrixPoint[]; destinations: MatrixPoint[] } | null {
  const stops = new Map<string, MatrixPoint>();
  const firstStops = new Map<string, MatrixPoint>();
  const put = (set: Map<string, MatrixPoint>, p: MatrixPoint) =>
    set.set(`${p.lat.toFixed(4)},${p.lng.toFixed(4)}`, p);
  for (const pair of pairs) {
    const { first, second } = stopOrderOf(pair, resto);
    put(stops, pt(first));
    put(stops, pt(second));
    put(firstStops, pt(first));
  }
  const origins: MatrixPoint[] = [resto as MatrixPoint, ...firstStops.values()];
  const destinations: MatrixPoint[] = [...stops.values()];
  if (origins.length * destinations.length > MATRIX_MAX_ELEMENTS) return null;
  return { origins, destinations };
}

function verdictFor(
  pair: GatePair,
  resto: LatLng,
  getLeg: (o: MatrixPoint, d: MatrixPoint) => LegData,
  opts: GateOptions,
  now: Date
): PairVerdict {
  const { orderA: a, orderB: b } = pair;
  const { first, second, firstIsA } = stopOrderOf(pair, resto);
  const stopA: MatrixPoint = pt(a);
  const stopB: MatrixPoint = pt(b);
  const legRestoFirst = getLeg(resto, pt(first));
  const cross = getLeg(pt(first), pt(second));
  const trip = {
    distanceKm: round2(legRestoFirst.distanceKm + cross.distanceKm),
    durationSeconds: legRestoFirst.durationSeconds + cross.durationSeconds,
  };
  const distA = a.distance_km ?? getLeg(resto, stopA).distanceKm;
  const distB = b.distance_km ?? getLeg(resto, stopB).distanceKm;
  const soloEtaSecStop2 = second.duration_seconds ?? getLeg(resto, pt(second)).durationSeconds;
  const prepRemFirst = prepRemainingMinutes(first.prep_deadline, first.order_status, now);
  const prepRemSecond = prepRemainingMinutes(second.prep_deadline, second.order_status, now);
  const batchedEtaMin = trip.durationSeconds / 60 + (opts.includeFirstPrep ? prepRemFirst : 0);
  const strictFeasible = isDelayBatchable(
    batchedEtaMin,
    soloEtaSecStop2 / 60,
    prepRemSecond + soloEtaSecStop2 / 60 + PROMISE_BUFFER_MIN
  );
  const feasible = strictFeasible;
  return { feasible, firstIsA, tripKm: trip.distanceKm, distA, distB, soloEtaSecStop2 };
}

export async function computeBatchGate(
  resto: LatLng,
  pairs: GatePair[],
  fetchMatrix: MatrixFetch,
  opts: GateOptions,
  now: Date = new Date()
): Promise<Map<string, PairVerdict>> {
  const verdicts = new Map<string, PairVerdict>();
  const survivors = prefilterPairs(resto, pairs, now);
  if (survivors.length === 0) return verdicts;

  const inputs = buildMatrixInputs(resto, survivors);
  let matrix: MatrixResult | null = null;
  if (inputs) {
    try {
      matrix = await fetchMatrix(inputs.origins, inputs.destinations);
    } catch {
      matrix = null;
    }
  }
  const getLeg = (o: MatrixPoint, d: MatrixPoint): LegData =>
    matrix?.get(matrixLegKey(o, d)) ?? estimateRoadRoute(o, d);

  for (const pair of survivors) {
    verdicts.set(pair.key, verdictFor(pair, resto, getLeg, opts, now));
  }
  return verdicts;
}

/** Single entry point for the three action callers: snapshot debounce + compute. */
export async function resolveBatchGate(
  scope: string,
  resto: MatrixPoint,
  pairs: GatePair[],
  fetchMatrix: MatrixFetch,
  opts: GateOptions,
  now: Date = new Date()
): Promise<Map<string, PairVerdict>> {
  const stamp = computeStamp(pairs);
  if (!shouldRecompute(scope, stamp, now.getTime())) {
    const cached = snapshotCache.get(scope);
    if (cached) return cached.verdicts;
  }
  let verdicts: Map<string, PairVerdict>;
  try {
    verdicts = await computeBatchGate(resto, pairs, fetchMatrix, opts, now);
  } catch {
    verdicts = new Map<string, PairVerdict>();
  }
  snapshotCache.set(scope, { stamp, ts: now.getTime(), verdicts });
  return verdicts;
}

/**
 * Wraps the real matrix fetch with the shared leg cache: cached elements are
 * served free; only misses trigger the (single) outbound call, whose results
 * are written back. Cross-scope overlap (owner + riders) becomes free.
 */
export function makeCachedMatrixFetch(realFetch: MatrixFetch): MatrixFetch {
  return async (origins, destinations) => {
    const result: MatrixResult = new Map();
    const missOrigins: MatrixPoint[] = [];
    const missDests = new Map<string, MatrixPoint>();
    for (const o of origins) {
      let hasMiss = false;
      for (const d of destinations) {
        const key = matrixLegKey(o, d);
        const hit = getCachedLegRoute(key);
        if (hit) result.set(key, hit);
        else {
          hasMiss = true;
          missDests.set(`${d.lat.toFixed(4)},${d.lng.toFixed(4)}`, d);
        }
      }
      if (hasMiss) missOrigins.push(o);
    }
    if (missOrigins.length === 0) return result;
    let fetched: MatrixResult | null;
    try {
      fetched = await realFetch(missOrigins, [...missDests.values()]);
    } catch {
      return null;
    }
    if (!fetched) return null;
    for (const [key, leg] of fetched) {
      if (!result.has(key)) result.set(key, leg);
      if (!getCachedLegRoute(key)) setCachedLegRoute(key, leg);
    }
    return result;
  };
}

/** Returns nothing so computeBatchGate falls through to pure road-distance estimates. */
export const estimateOnlyMatrixFetch = async (): Promise<null> => null;

