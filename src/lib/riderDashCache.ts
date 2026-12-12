/**
 * S2-11: rider dashboard cache keys carry the rider's active tenant. A rider
 * who switches restaurants reads a different key, so the previous tenant's
 * stats can never hydrate on the new dashboard.
 */
const KEY_PREFIX = 'rider_dash_cache:t:';
const LEGACY_KEY = 'rider_dash_cache';
const TTL_MS = 5 * 60_000;

export interface RiderDashCache {
  rider: { id: string; name: string; phone: string };
  stats: unknown;
  savedAt: number;
}

function cacheKey(tenantId: string): string {
  return `${KEY_PREFIX}${tenantId}`;
}

export function readDashCache(tenantId: string | null | undefined): RiderDashCache | null {
  try {
    if (typeof window === 'undefined' || !tenantId) return null;
    const raw = sessionStorage.getItem(cacheKey(tenantId));
    if (!raw) return null;
    const c = JSON.parse(raw) as RiderDashCache;
    if (!c?.rider?.id || Date.now() - c.savedAt > TTL_MS) return null;
    return c;
  } catch {
    return null;
  }
}

export function writeDashCache(
  tenantId: string | null | undefined,
  c: Omit<RiderDashCache, 'savedAt'>,
): void {
  try {
    if (typeof window === 'undefined' || !tenantId) return;
    const payload: RiderDashCache = { rider: c.rider, stats: c.stats, savedAt: Date.now() };
    sessionStorage.setItem(cacheKey(tenantId), JSON.stringify(payload));
  } catch {
    /* ignore */
  }
}

/**
 * Clear one tenant's cache, or every tenant-scoped rider cache plus the
 * pre-S2 legacy key when no tenant is given (logout / failed session).
 */
export function clearDashCache(tenantId?: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (tenantId) {
      sessionStorage.removeItem(cacheKey(tenantId));
      return;
    }
    const stale: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (key && (key.startsWith(KEY_PREFIX) || key === LEGACY_KEY)) stale.push(key);
    }
    for (const key of stale) sessionStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
