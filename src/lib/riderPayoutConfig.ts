import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import {
  DEFAULT_RIDER_PAYOUT,
  payoutConfigFromRow,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';

/**
 * Reads the tenant's rider payout configuration (`rider_base_rate_per_km`,
 * `return_pay_enabled`, `return_pay_per_km`, `peak_pay_enabled`,
 * `peak_pay_start`, `peak_pay_end`, `peak_pay_amount`) from
 * `restaurant_settings_v2` via `tenantDb(tenantId)`. Never reads `app_settings`.
 */
export async function getRiderPayoutConfig(
  tenantId?: string | null,
): Promise<Required<RiderPayoutConfig>> {
  if (!tenantId) {
    return { ...DEFAULT_RIDER_PAYOUT };
  }

  try {
    const { data, error } = await tenantDb(tenantId)
      .select(
        'restaurant_settings_v2',
        'rider_base_rate_per_km, return_pay_enabled, return_pay_per_km, peak_pay_enabled, peak_pay_start, peak_pay_end, peak_pay_amount',
      )
      .maybeSingle();

    if (error) {
      logger.warn('[riderPayoutConfig] read failed; using defaults', error);
      return { ...DEFAULT_RIDER_PAYOUT };
    }

    return payoutConfigFromRow(data as Record<string, unknown> | null);
  } catch (err) {
    logger.warn('[riderPayoutConfig] unexpected read failure; using defaults', err);
    return { ...DEFAULT_RIDER_PAYOUT };
  }
}
