import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';

export const DEFAULT_BATCHING_ENABLED = true;

/**
 * Reads the tenant's automatic-batching switch value off a
 * `restaurant_settings_v2` row. Missing rows and null/non-boolean flags mean
 * enabled (fail-safe default on, matching the SQL defaults).
 */
export function batchingEnabledFromRow(row: unknown): boolean {
  if (!row || typeof row !== 'object') return DEFAULT_BATCHING_ENABLED;
  const value = (row as { batching_enabled?: unknown }).batching_enabled;
  return typeof value === 'boolean' ? value : DEFAULT_BATCHING_ENABLED;
}

/**
 * Fresh, uncached read of the tenant's Automatic batching switch from
 * `restaurant_settings_v2` via `tenantDb(tenantId)`. Offer polling calls this
 * on every refresh so a saved change applies on the next poll. Never reads the
 * deployment-global `app_settings` row.
 */
export async function isAutomaticBatchingEnabled(
  tenantId?: string | null,
): Promise<boolean> {
  if (!tenantId) {
    return DEFAULT_BATCHING_ENABLED;
  }

  try {
    const { data, error } = await tenantDb(tenantId)
      .select('restaurant_settings_v2', 'batching_enabled')
      .maybeSingle();

    if (error) {
      logger.warn('[batchingConfig] read failed; treating batching as enabled', error);
      return DEFAULT_BATCHING_ENABLED;
    }

    return batchingEnabledFromRow(data);
  } catch (err) {
    logger.warn('[batchingConfig] unexpected read failure; treating batching as enabled', err);
    return DEFAULT_BATCHING_ENABLED;
  }
}
