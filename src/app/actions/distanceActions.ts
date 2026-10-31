'use server';

import { RouteData, TripRouteData } from '@/lib/distance';
import { logger } from '@/lib/logger';
import { isValidLatLng } from '@/lib/validation';
import { headers } from 'next/headers';
import { getClientIp } from '@/lib/clientIp';
import { rateLimit } from '@/lib/rateLimit';
import type { LatLng } from '@/lib/batch';
import type { MatrixResult } from '@/lib/batchMatrix';
import { matrixLegKey } from '@/lib/tripRouteCache';

const getGoogleMapsApiKey = () => process.env.GOOGLE_MAPS_API_KEY;

interface GoogleRouteLeg {
  distanceMeters?: number;
  duration?: string;
}

interface GoogleRoute {
  distanceMeters?: number;
  duration?: string;
  legs?: GoogleRouteLeg[];
  polyline?: { encodedPolyline?: string };
}

type ValidRoute = GoogleRoute & { distanceMeters: number; duration: string };

function parseDurationSeconds(duration: string): number {
  return parseInt(duration.replace('s', ''), 10) || 0;
}

function pickShortestRoute(routes: GoogleRoute[]): ValidRoute | null {
  const validRoutes = routes.filter(
    (r): r is ValidRoute => r.distanceMeters != null && r.duration != null
  );
  if (validRoutes.length === 0) return null;
  // Choose the route with the shortest physical distance
  return validRoutes.reduce((prev, curr) =>
    curr.distanceMeters < prev.distanceMeters ? curr : prev
  );
}

async function postComputeRoutes(
  apiKey: string,
  body: unknown,
  fieldMask: string
): Promise<GoogleRoute[] | null> {
  try {
    const url = 'https://routes.googleapis.com/directions/v2:computeRoutes';
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': fieldMask,
      },
      body: JSON.stringify(body),
      next: { revalidate: 0 },
      // Without this, a slow/hanging Google response (quota throttling,
      // billing issues, network blips) stalls the whole caller — acceptOrder,
      // dispatch, and checkout all await this directly with no other
      // safeguard, so a hang here reads as "the Accept button does nothing."
      // Fail fast instead so callers get a clear null → clear error message.
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    const routes = (data as { routes?: GoogleRoute[] }).routes;
    return Array.isArray(routes) ? routes : null;
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      logger.error('[postComputeRoutes] Google Routes API timed out after 8s');
    } else {
      logger.error('[postComputeRoutes] API error:', err);
    }
    return null;
  }
}

export async function getGoogleMapsRouteData(
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number
): Promise<RouteData | null> {
  // BUG-002: this action proxies a billable Google Routes call — rate limit
  // per client IP before any validation or upstream request.
  const clientHeaders = await headers();
  const ip = getClientIp(clientHeaders);
  const limit = rateLimit(`gmaps_route_${ip}`, 60);
  if (!limit.allowed) {
    logger.warn('[getGoogleMapsRouteData] Rate limit exceeded');
    return null;
  }
  // BUG-040: per-IP limiting is in-memory per instance and collapses to one
  // shared bucket when the IP cannot be trusted. A global backstop caps total
  // spend regardless of how the caller spreads across IPs/instances.
  const globalLimit = rateLimit('gmaps_route_global', 240);
  if (!globalLimit.allowed) {
    logger.warn('[getGoogleMapsRouteData] Global rate limit exceeded');
    return null;
  }

  if (!isValidLatLng(originLat, originLng) || !isValidLatLng(destLat, destLng)) {
    logger.warn('[getGoogleMapsRouteData] Invalid coordinates provided');
    return null;
  }
  // Proximity coordinates check (BUG-18) — ~22 meters threshold in decimal degrees
  const latDiff = Math.abs(originLat - destLat);
  const lngDiff = Math.abs(originLng - destLng);
  if (latDiff < 0.0002 && lngDiff < 0.0002) {
    logger.log('[getGoogleMapsRouteData] PROXIMITY OVERRIDE: Coordinates are virtually identical.');
    return { distanceKm: 0.01, durationSeconds: 60, polyline: null };
  }

  const apiKey = getGoogleMapsApiKey();
  if (!apiKey) {
    logger.warn('[getGoogleMapsRouteData] GOOGLE_MAPS_API_KEY not set');
    return null;
  }
  const routes = await postComputeRoutes(
    apiKey,
    {
      origin: { location: { latLng: { latitude: originLat, longitude: originLng } } },
      destination: { location: { latLng: { latitude: destLat, longitude: destLng } } },
      travelMode: 'DRIVE',
      requestedReferenceRoutes: ['SHORTER_DISTANCE'],
    },
    'routes.distanceMeters,routes.duration,routes.routeLabels,routes.polyline.encodedPolyline'
  );
  if (!routes || routes.length === 0) return null;
  const shortestRoute = pickShortestRoute(routes);
  if (!shortestRoute) return null;
  const distanceKm = shortestRoute.distanceMeters / 1000;
  // duration comes as "337s" — parse to seconds
  const durationSeconds = parseDurationSeconds(shortestRoute.duration);
  return { distanceKm, durationSeconds, polyline: shortestRoute.polyline?.encodedPolyline ?? null };
}

/**
 * Road distance from the restaurant to a *typed delivery address*.
 *
 * VC-5.1: the Routes API geocodes an address string server-side (same
 * computeRoutes endpoint/SKU as getGoogleMapsRouteData — no new billable
 * integration), so this both verifies the address and measures its true
 * distance. Used to corroborate a suspiciously cheap delivery pin.
 * Origin is always the restaurant, so this cannot be abused as an arbitrary
 * route/geocode oracle.
 */
export async function getGoogleMapsRouteDataForAddress(address: string): Promise<RouteData | null> {
  const clientHeaders = await headers();
  const ip = getClientIp(clientHeaders);
  if (!rateLimit(`gmaps_addr_route_${ip}`, 60).allowed) {
    logger.warn('[getGoogleMapsRouteDataForAddress] Rate limit exceeded');
    return null;
  }
  if (!rateLimit('gmaps_addr_route_global', 240).allowed) {
    logger.warn('[getGoogleMapsRouteDataForAddress] Global rate limit exceeded');
    return null;
  }

  const trimmed = typeof address === 'string' ? address.trim() : '';
  if (trimmed.length < 5 || trimmed.length > 500) {
    logger.warn('[getGoogleMapsRouteDataForAddress] Invalid address');
    return null;
  }

  const { getRestoCoordinatesFromDb } = await import('@/lib/restoLocation');
  let origin: { lat: number; lng: number };
  try {
    origin = await getRestoCoordinatesFromDb();
  } catch (err) {
    logger.error('[getGoogleMapsRouteDataForAddress] restaurant coordinates missing:', err);
    return null;
  }

  const apiKey = getGoogleMapsApiKey();
  if (!apiKey) {
    logger.warn('[getGoogleMapsRouteDataForAddress] GOOGLE_MAPS_API_KEY not set');
    return null;
  }

  const routes = await postComputeRoutes(
    apiKey,
    {
      origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
      destination: { address: trimmed },
      travelMode: 'DRIVE',
      requestedReferenceRoutes: ['SHORTER_DISTANCE'],
    },
    'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline'
  );
  if (!routes || routes.length === 0) return null;
  const shortest = pickShortestRoute(routes);
  if (!shortest) return null;
  return {
    distanceKm: shortest.distanceMeters / 1000,
    durationSeconds: parseDurationSeconds(shortest.duration),
    polyline: shortest.polyline?.encodedPolyline ?? null,
  };
}

/**
 * Fetch the road route geometry (encoded polyline) between two points.
 *
 * Internal helper for trusted server-side callers (trip-start stamping) — there
 * is deliberately no IP rate limit here because the caller controls frequency
 * (one call per order). Standard Compute Routes Essentials SKU only.
 */
export async function fetchRoutePolyline(
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number,
): Promise<string | null> {
  const apiKey = getGoogleMapsApiKey();
  if (!apiKey) return null;
  if (!isValidLatLng(originLat, originLng) || !isValidLatLng(destLat, destLng)) return null;

  const routes = await postComputeRoutes(
    apiKey,
    {
      origin: { location: { latLng: { latitude: originLat, longitude: originLng } } },
      destination: { location: { latLng: { latitude: destLat, longitude: destLng } } },
      travelMode: 'DRIVE',
      requestedReferenceRoutes: ['SHORTER_DISTANCE'],
    },
    'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline',
  );

  if (!routes || routes.length === 0) return null;
  const shortest = pickShortestRoute(routes);
  if (!shortest) return null;
  return (shortest as typeof shortest & { polyline?: { encodedPolyline?: string } }).polyline
    ?.encodedPolyline ?? null;
}

/**
 * Read-only delivery-fee preview for a destination pin: real Google road
 * distance (rate-limited + leg-cached inside getGoogleMapsRouteData) mapped
 * through the shared slab function. Reads restaurant coords from app_settings
 * with an env fallback. Used by checkout to show
 * the exact fee the moment a pin drops and to persist distanceKm on saved
 * addresses (0 further calls when the address is re-selected).
 */
export async function quoteDeliveryFee(
  lat: number,
  lng: number
): Promise<{ success: true; data: { distanceKm: number; deliveryFee: number } } | { success: false; error: string }> {
  const [{ getRestoCoordinatesFromDb }, { calculateDeliveryFee }, { getDeliveryFeeConfig }] = await Promise.all([
    import('@/lib/restoLocation'),
    import('@/lib/deliveryFee'),
    import('@/lib/deliveryFeeConfig'),
  ]);
  if (!isValidLatLng(lat, lng)) {
    return { success: false, error: 'Invalid coordinates provided' };
  }
  let origin: { lat: number; lng: number };
  try {
    origin = await getRestoCoordinatesFromDb();
  } catch (err) {
    logger.error('[quoteDeliveryFee] restaurant coordinates missing:', err);
    return { success: false, error: 'Restaurant location not configured' };
  }
  const feeConfig = await getDeliveryFeeConfig();
  const route = await getGoogleMapsRouteData(origin.lat, origin.lng, lat, lng);
  if (!route) {
    return { success: false, error: 'route_unavailable' };
  }
  return { success: true, data: { distanceKm: route.distanceKm, deliveryFee: calculateDeliveryFee(route.distanceKm, feeConfig) } };
}

/**
 * Multi-stop trip route: origin → stop → destination (single waypoint).
 * Returns total distance/duration plus per-leg breakdown.
 * Returns null on ANY API failure — callers MUST treat null as "block combine".
 */
export async function getGoogleMapsTripRouteData(
  originLat: number,
  originLng: number,
  stopLat: number,
  stopLng: number,
  destLat: number,
  destLng: number
): Promise<TripRouteData | null> {
  // BUG-002: billable Google Routes proxy — per-IP rate limit first.
  const clientHeaders = await headers();
  const ip = getClientIp(clientHeaders);
  const limit = rateLimit(`gmaps_trip_${ip}`, 30);
  if (!limit.allowed) {
    logger.warn('[getGoogleMapsTripRouteData] Rate limit exceeded');
    return null;
  }
  // BUG-040: global backstop on the billable trip proxy (see getGoogleMapsRouteData).
  const globalLimit = rateLimit('gmaps_trip_global', 120);
  if (!globalLimit.allowed) {
    logger.warn('[getGoogleMapsTripRouteData] Global rate limit exceeded');
    return null;
  }

  if (
    !isValidLatLng(originLat, originLng) ||
    !isValidLatLng(stopLat, stopLng) ||
    !isValidLatLng(destLat, destLng)
  ) {
    logger.warn('[getGoogleMapsTripRouteData] Invalid coordinates provided');
    return null;
  }
  const apiKey = getGoogleMapsApiKey();
  if (!apiKey) {
    logger.warn('[getGoogleMapsTripRouteData] GOOGLE_MAPS_API_KEY not set');
    return null;
  }
  const routes = await postComputeRoutes(
    apiKey,
    {
      origin: { location: { latLng: { latitude: originLat, longitude: originLng } } },
      destination: { location: { latLng: { latitude: destLat, longitude: destLng } } },
      intermediates: [
        {
          vehicleStopover: true,
          location: { latLng: { latitude: stopLat, longitude: stopLng } },
        },
      ],
      travelMode: 'DRIVE',
      requestedReferenceRoutes: ['SHORTER_DISTANCE'],
    },
    'routes.distanceMeters,routes.duration,routes.legs.distanceMeters,routes.legs.duration,routes.routeLabels'
  );
  if (!routes || routes.length === 0) return null;
  const shortestRoute = pickShortestRoute(routes);
  if (!shortestRoute) return null;
  const distanceKm = shortestRoute.distanceMeters / 1000;
  const durationSeconds = parseDurationSeconds(shortestRoute.duration);
  const legs =
    Array.isArray(shortestRoute.legs) && shortestRoute.legs.length > 0
      ? shortestRoute.legs.map((leg) => ({
          distanceKm: (leg.distanceMeters ?? 0) / 1000,
          durationSeconds: leg.duration ? parseDurationSeconds(leg.duration) : 0,
        }))
      : [{ distanceKm, durationSeconds }];
  return { distanceKm, durationSeconds, legs };
}

interface RouteMatrixElement {
  originIndex?: number;
  destinationIndex?: number;
  distanceMeters?: number;
  duration?: string;
  status?: { code?: number; message?: string };
}

const MATRIX_MAX_ELEMENTS = 625; // Google cap: 25 origins x 25 destinations

async function postComputeRouteMatrix(
  apiKey: string,
  origins: LatLng[],
  destinations: LatLng[]
): Promise<RouteMatrixElement[] | null> {
  const toWaypoint = (p: LatLng) => ({
    waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } },
  });
  const body = {
    origins: origins.map(toWaypoint),
    destinations: destinations.map(toWaypoint),
    travelMode: 'DRIVE',
  };
  try {
    const res = await fetch('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'originIndex,destinationIndex,distanceMeters,duration,status',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
      next: { revalidate: 0 },
    });
    if (!res.ok) {
      logger.error('[postComputeRouteMatrix] Google Route Matrix HTTP error', { status: res.status });
      return null;
    }
    const data: unknown = await res.json();
    if (Array.isArray(data)) return data as RouteMatrixElement[];
    if (data && typeof data === 'object' && Array.isArray((data as { elements?: unknown }).elements)) {
      return (data as { elements: RouteMatrixElement[] }).elements;
    }
    logger.error('[postComputeRouteMatrix] Google Route Matrix: unexpected response shape');
    return null;
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      logger.error('[postComputeRouteMatrix] Google Route Matrix timed out', { timeoutMs: 8000 });
    } else {
      logger.error('[postComputeRouteMatrix] Google Route Matrix request failed', { err });
    }
    return null;
  }
}

export async function getGoogleMapsRouteMatrixData(
  origins: LatLng[],
  destinations: LatLng[]
): Promise<MatrixResult | null> {
  if (origins.length === 0 || destinations.length === 0) return null;
  if (origins.length * destinations.length > MATRIX_MAX_ELEMENTS) {
    logger.warn(
      '[getGoogleMapsRouteMatrixData] Route Matrix request exceeds 625-element cap',
      { origins: origins.length, destinations: destinations.length }
    );
    return null;
  }
  // Global backstop only — internal callers (batch gate), never user-facing.
  if (!rateLimit('gmaps_matrix_global', 60).allowed) {
    logger.warn('[getGoogleMapsRouteMatrixData] Google Route Matrix global rate limit hit');
    return null;
  }
  for (const p of [...origins, ...destinations]) {
    if (!isValidLatLng(p.lat, p.lng)) return null;
  }
  const apiKey = getGoogleMapsApiKey();
  if (!apiKey) {
    logger.error('[getGoogleMapsRouteMatrixData] GOOGLE_MAPS_API_KEY missing');
    return null;
  }
  const elements = await postComputeRouteMatrix(apiKey, origins, destinations);
  if (!elements) return null;
  const out: MatrixResult = new Map();
  origins.forEach((o, oi) => {
    destinations.forEach((d, di) => {
      const el = elements.find((e) => e.originIndex === oi && e.destinationIndex === di);
      if (!el || el.distanceMeters == null || el.duration == null) return;
      out.set(matrixLegKey(o, d), {
        distanceKm: el.distanceMeters / 1000,
        durationSeconds: parseDurationSeconds(el.duration),
      });
    });
  });
  return out;
}
