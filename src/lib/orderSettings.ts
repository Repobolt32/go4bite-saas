import {
  DEFAULT_CANCELLATION_POLICY,
  normalizeCancellationPolicy,
  type CancellationPolicy,
} from '@/lib/cancellation';
import { logger } from '@/lib/logger';
import { tenantDb } from '@/lib/tenantDb';

interface CancellationSettingRow {
  cancellation_fee_type?: string | null;
  cancellation_fee?: number | string | null;
}

/**
 * Owner-configured cancellation policy for the order's tenant (`flat` or
 * `percentage` plus a rupee/percent value).
 *
 * Fail-open: a missing tenant id, DB error, missing row, or a malformed value
 * resolves to `{ type: 'percentage', value: 40 }` so cancellation flows never
 * hard-fail on a settings read.
 */
export async function loadCancellationPolicy(
  restaurantId: string | null | undefined,
): Promise<CancellationPolicy> {
  if (!restaurantId || typeof restaurantId !== 'string' || restaurantId.trim() === '') {
    return { ...DEFAULT_CANCELLATION_POLICY };
  }
  try {
    const { data, error } = await tenantDb(restaurantId)
      .select('restaurant_settings_v2', 'cancellation_fee_type, cancellation_fee')
      .maybeSingle();
    if (error) {
      logger.error('[loadCancellationPolicy] settings read failed:', error);
      return { ...DEFAULT_CANCELLATION_POLICY };
    }
    const row = data as CancellationSettingRow | null;
    if (!row) {
      return { ...DEFAULT_CANCELLATION_POLICY };
    }
    return normalizeCancellationPolicy({
      type: row.cancellation_fee_type,
      value: row.cancellation_fee,
    });
  } catch (err) {
    logger.error('[loadCancellationPolicy] unexpected failure:', err);
    return { ...DEFAULT_CANCELLATION_POLICY };
  }
}
