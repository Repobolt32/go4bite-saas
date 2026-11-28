const DEFAULT_WINDOW_MS = 60_000; // 1 minute window
const store = new Map<string, { count: number; resetAt: number }>();

// Test/ops visibility into the store (BUG-003 eviction is proven in CI).
export const _store = store;

// Evict expired entries. A full sweep is O(n), so it is throttled: at most one
// sweep per SWEEP_INTERVAL_MS, plus a forced sweep whenever the store hits
// SWEEP_THRESHOLD. Without throttling, a unique-key flood turns every call
// into a full scan (O(n^2) total) and stalls the event loop.
const SWEEP_THRESHOLD = 10_000;
const SWEEP_INTERVAL_MS = 1_000;
let lastSweepAt = 0;

function evictExpired(now: number): void {
  for (const [key, entry] of store) {
    if (now > entry.resetAt) store.delete(key);
  }
}

function maybeSweep(now: number): void {
  if (now < lastSweepAt) {
    // Clock moved backwards (e.g. fake timers re-installed between tests):
    // treat as a fresh epoch and sweep.
    lastSweepAt = now;
    evictExpired(now);
    return;
  }
  if (now - lastSweepAt >= SWEEP_INTERVAL_MS || store.size >= SWEEP_THRESHOLD) {
    lastSweepAt = now;
    evictExpired(now);
  }
}

/**
 * A lightweight, in-memory rate limiter for Next.js Server Actions.
 *
 * ⚠️ SERVERLESS LIMITATION WARNING (Vercel Deployments):
 * This rate limiter uses a local, single-process in-memory store (`new Map()`).
 * On serverless platforms (e.g. Vercel Serverless/Edge Functions), separate edge instances
 * run concurrently and experience frequent cold starts, resetting this in-memory Map.
 * Therefore, rate-limiting is ONLY effective per-instance/process and will NOT enforce global quotas.
 *
 * BUG-003 owner decision (2026-09-12): no shared store (no Redis) will be added —
 * per-instance enforcement is the accepted final state. Deploy to single-instance
 * or long-lived hosting if global enforcement matters.
 *
 * BUG-003: expired entries are evicted (throttled lazy sweep + size-gated
 * forced sweep) so the store stays bounded under sustained unique keys.
 *
 * @param key Unique key for rate limiting (e.g. IP address, phone number, rider ID)
 * @param maxRequests Maximum allowed requests in the window
 * @param windowMs Window length in milliseconds (defaults to 1 minute)
 * @returns Object indicating whether the request is allowed and remaining request count
 */
export function rateLimit(
  key: string,
  maxRequests: number,
  windowMs: number = DEFAULT_WINDOW_MS
): { allowed: boolean; remaining: number } {
  const now = Date.now();
  maybeSweep(now);
  // HUNT-M02: Hard-cap store size under active key flood using FIFO eviction
  while (store.size >= SWEEP_THRESHOLD) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) break;
    store.delete(oldestKey);
  }

  const entry = store.get(key);

  if (!entry || now > entry.resetAt) {
    store.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: maxRequests - 1 };
  }

  entry.count++;
  if (entry.count > maxRequests) {
    return { allowed: false, remaining: 0 };
  }

  return { allowed: true, remaining: maxRequests - entry.count };
}
