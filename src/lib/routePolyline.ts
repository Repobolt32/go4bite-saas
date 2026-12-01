import { isValidLatLng } from '@/lib/validation';
import { getGoogleMapsApiKey, pickShortestRoute, postComputeRoutes } from '@/lib/googleRoutes';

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

