import type { RouteData, TripRouteData } from '@/lib/distance';

export const TRIP_CACHE_TTL_MS = 120 * 1000;

type CacheEntry<T> = { value: T; ts: number };

const tripCache = new Map<string, CacheEntry<TripRouteData>>();

export function getCachedTripRoute(key: string): TripRouteData | null {
  const hit = tripCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts >= TRIP_CACHE_TTL_MS) {
    tripCache.delete(key);
    return null;
  }
  return hit.value;
}

export function setCachedTripRoute(key: string, trip: TripRouteData): void {
  tripCache.set(key, { value: trip, ts: Date.now() });
}

export async function fetchTripRouteCached(
  key: string,
  call: () => Promise<TripRouteData | null>,
): Promise<TripRouteData | null> {
  const cached = getCachedTripRoute(key);
  if (cached) return cached;
  const trip = await call();
  if (trip) setCachedTripRoute(key, trip);
  return trip;
}

const legCache = new Map<string, CacheEntry<RouteData>>();

/**
 * Delivery-fee previews tolerate a coarser grid than the money path: a
 * ~110 m cell absorbs pin jitter that would otherwise force a billed call,
 * and the longer TTL stops repeated previews of the same address from
 * re-billing. The preview still writes the exact 4-decimal leg cache, so
 * createOrder reuses the route it just paid for.
 */
export const QUOTE_CACHE_TTL_MS = 10 * 60 * 1000;

const quoteCache = new Map<string, CacheEntry<RouteData>>();

/** Coarse (~110 m) key for delivery-fee previews. */
export function quoteLegKey(
  o: { lat: number; lng: number },
  d: { lat: number; lng: number }
): string {
  return `quote:${o.lat.toFixed(3)},${o.lng.toFixed(3)}:${d.lat.toFixed(3)},${d.lng.toFixed(3)}`;
}

export async function fetchQuoteLegRouteCached(
  quoteKey: string,
  exactKey: string,
  call: () => Promise<RouteData | null>,
): Promise<RouteData | null> {
  const hit = quoteCache.get(quoteKey);
  if (hit) {
    if (Date.now() - hit.ts < QUOTE_CACHE_TTL_MS) return hit.value;
    quoteCache.delete(quoteKey);
  }
  const route = await fetchLegRouteCached(exactKey, call);
  if (route) quoteCache.set(quoteKey, { value: route, ts: Date.now() });
  return route;
}

export function getCachedLegRoute(key: string): RouteData | null {
  const hit = legCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts >= TRIP_CACHE_TTL_MS) {
    legCache.delete(key);
    return null;
  }
  return hit.value;
}

export function setCachedLegRoute(
  key: string,
  leg: RouteData
): void {
  legCache.set(key, { value: leg, ts: Date.now() });
}

/** Rounded-coords directional key for matrix elements (shared by fetch + cache). */
export function matrixLegKey(
  o: { lat: number; lng: number },
  d: { lat: number; lng: number }
): string {
  return `mx:${o.lat.toFixed(4)},${o.lng.toFixed(4)}|${d.lat.toFixed(4)},${d.lng.toFixed(4)}`;
}

/** Rounded-coords directional key for a single leg (shared by fetch + cache). */
export function legRouteKey(
  o: { lat: number; lng: number },
  d: { lat: number; lng: number }
): string {
  return `leg:${o.lat.toFixed(4)},${o.lng.toFixed(4)}:${d.lat.toFixed(4)},${d.lng.toFixed(4)}`;
}

/** Rounded-coords key for an origin → stop → destination trip. */
export function tripRouteKey(
  origin: { lat: number; lng: number },
  stop: { lat: number; lng: number },
  dest: { lat: number; lng: number }
): string {
  return `trip:${origin.lat.toFixed(4)},${origin.lng.toFixed(4)}|${stop.lat.toFixed(4)},${stop.lng.toFixed(4)}|${dest.lat.toFixed(4)},${dest.lng.toFixed(4)}`;
}

export function clearTripRouteCaches(): void {
  tripCache.clear();
  legCache.clear();
  quoteCache.clear();
}

export async function fetchLegRouteCached(
  key: string,
  call: () => Promise<RouteData | null>,
): Promise<RouteData | null> {
  const hit = legCache.get(key);
  if (hit) {
    if (Date.now() - hit.ts < TRIP_CACHE_TTL_MS) return hit.value;
    legCache.delete(key);
  }
  const route = await call();
  if (route) legCache.set(key, { value: route, ts: Date.now() });
  return route;
}
