export interface RouteData {
  distanceKm: number;
  durationSeconds: number;
  /** Encoded road polyline when Google returned one; null/absent otherwise (proximity override, mocks, API omission). */
  polyline?: string | null;
}

export interface RouteLeg {
  distanceKm: number;
  durationSeconds: number;
}

/** Multi-stop trip route: resto → stop1 → stop2 (via waypoint). */
export interface TripRouteData extends RouteData {
  legs: RouteLeg[];
}

/**
 * Calculate total ETA using REAL Google Maps duration + prep time.
 * No synthetic speed formulas — only API data.
 */
export function calculateETA(durationSeconds: number, prepTimeMinutes = 20): number {
  const travelMinutes = durationSeconds / 60;
  return Math.ceil(prepTimeMinutes + travelMinutes + 5); // 5min buffer
}
