import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Authoritative "now" from the database clock (`db_now()`), which is the same
 * clock used for order timestamps. Returns null when the RPC is unavailable or
 * returns an unparseable value; callers decide whether to fail closed or fall
 * back to the app clock.
 */
export async function readDbNowMs(): Promise<number | null> {
  try {
    const rpc = (supabaseAdmin as { rpc?: (fn: string) => PromiseLike<{ data: unknown; error: unknown }> }).rpc;
    if (typeof rpc !== 'function') return null;
    const { data, error } = await rpc('db_now');
    if (error) {
      logger.warn('db_now() unavailable:', error);
      return null;
    }
    const parsed = parseIsoMs(data);
    if (parsed === null) {
      logger.warn('db_now() returned an unparseable value');
      return null;
    }
    return parsed;
  } catch (err) {
    logger.warn('db_now() call failed:', err);
    return null;
  }
}

/**
 * Database clock with an app-clock fallback, matching the tracking read path.
 * Use only for display/read filtering; enforcement gates that must fail closed
 * use `readDbNowMs()` directly.
 */
export async function readDbNowMsOrAppClock(nowMs: () => number = Date.now): Promise<number> {
  const dbNow = await readDbNowMs();
  return dbNow ?? nowMs();
}
