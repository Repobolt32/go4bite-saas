import { logger } from '@/lib/logger';

export const getGoogleMapsApiKey = () => process.env.GOOGLE_MAPS_API_KEY;

export interface GoogleRouteLeg {
  distanceMeters?: number;
  duration?: string;
}

export interface GoogleRoute {
  distanceMeters?: number;
  duration?: string;
  legs?: GoogleRouteLeg[];
  polyline?: { encodedPolyline?: string };
}

export type ValidRoute = GoogleRoute & { distanceMeters: number; duration: string };

export function parseDurationSeconds(duration: string): number {
  return parseInt(duration.replace('s', ''), 10) || 0;
}

export function pickShortestRoute(routes: GoogleRoute[]): ValidRoute | null {
  const validRoutes = routes.filter(
    (r): r is ValidRoute => r.distanceMeters != null && r.duration != null
  );
  if (validRoutes.length === 0) return null;
  // Choose the route with the shortest physical distance
  return validRoutes.reduce((prev, curr) =>
    curr.distanceMeters < prev.distanceMeters ? curr : prev
  );
}

export async function postComputeRoutes(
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

