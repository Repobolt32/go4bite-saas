import { unstable_cache } from 'next/cache';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import {
  DEFAULT_DELIVERY_FEE_CONFIG,
  deliveryFeeConfigFromRow,
  type DeliveryFeeConfig,
} from '@/lib/deliveryFee';

/**
 * S2-02: the delivery rate lives on the tenant's own settings row. A missing
 * row or an unreadable value falls back to the proposed default so checkout
 * still quotes a fee; the actual order write re-reads the same tenant row.
 */
export async function getTenantDeliveryFeeConfig(tenantId: string): Promise<DeliveryFeeConfig> {
  try {
    const { data, error } = await tenantDb(tenantId)
      .select('restaurant_settings_v2', 'delivery_rate_per_km')
      .maybeSingle();

    if (error) {
      logger.warn('[deliveryFeeConfig] tenant rate read failed; using default', error);
      return { ...DEFAULT_DELIVERY_FEE_CONFIG };
    }

    return deliveryFeeConfigFromRow(data as Record<string, unknown> | null);
  } catch (err) {
    logger.warn('[deliveryFeeConfig] unexpected tenant rate read failure; using default', err);
    return { ...DEFAULT_DELIVERY_FEE_CONFIG };
  }
}

/**
 * The argument is part of the cache key, so tenant A never sees tenant B's
 * rate. Tags stay the same so a settings save can revalidate every tenant.
 */
export const getCachedTenantDeliveryFeeConfig = unstable_cache(
  getTenantDeliveryFeeConfig,
  ['tenant-delivery-fee-config'],
  {
    revalidate: process.env.NODE_ENV === 'production' ? 60 : 1,
    tags: ['settings', 'delivery-fee'],
  }
);

/** Same 1-50 km bound the settings form enforces. */
const MAX_DELIVERY_RADIUS_KM = 50;

/**
 * Deployment-wide fallback radius, or null when unset/unreadable. The tenant's
 * own `restaurant_settings_v2.max_delivery_radius` still wins in callers; this
 * only covers a deployment that predates the v2 row.
 */
export async function getMaxDeliveryRadiusKm(): Promise<number | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from('app_settings')
      .select('max_delivery_radius')
      .eq('id', 'global')
      .maybeSingle();

    if (error) {
      logger.warn('[deliveryFeeConfig] radius read failed; skipping pre-check', error);
      return null;
    }
    const radius = Number((data as { max_delivery_radius?: unknown } | null)?.max_delivery_radius);
    return Number.isFinite(radius) && radius > 0 && radius <= MAX_DELIVERY_RADIUS_KM ? radius : null;
  } catch (err) {
    logger.warn('[deliveryFeeConfig] unexpected radius read failure; skipping pre-check', err);
    return null;
  }
}

export const getCachedMaxDeliveryRadiusKm = unstable_cache(
  getMaxDeliveryRadiusKm,
  ['max-delivery-radius', process.env.NEXT_PUBLIC_RESTO_ID ?? 'default'],
  {
    revalidate: process.env.NODE_ENV === 'production' ? 60 : 1,
    tags: ['settings', 'delivery-fee'],
  }
);
