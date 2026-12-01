import { unstable_cache } from 'next/cache';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import {
  DEFAULT_DELIVERY_FEE_CONFIG,
  deliveryFeeConfigFromRow,
  type DeliveryFeeConfig,
} from '@/lib/deliveryFee';

export async function getDeliveryFeeConfig(): Promise<DeliveryFeeConfig> {
  try {
    const { data, error } = await supabaseAdmin
      .from('app_settings')
      .select('delivery_fee_upto_2_km, delivery_fee_upto_3_km, delivery_fee_upto_5_km, delivery_fee_after_5_base, delivery_fee_after_5_per_km')
      .eq('id', 'global')
      .maybeSingle();

    if (error) {
      logger.warn('[deliveryFeeConfig] read failed; using defaults', error);
      return { ...DEFAULT_DELIVERY_FEE_CONFIG };
    }

    return deliveryFeeConfigFromRow(data as Record<string, unknown> | null);
  } catch (err) {
    logger.warn('[deliveryFeeConfig] unexpected read failure; using defaults', err);
    return { ...DEFAULT_DELIVERY_FEE_CONFIG };
  }
}

export const getCachedDeliveryFeeConfig = unstable_cache(
  getDeliveryFeeConfig,
  ['delivery-fee-config', process.env.NEXT_PUBLIC_RESTO_ID ?? 'default'],
  {
    revalidate: process.env.NODE_ENV === 'production' ? 60 : 1,
    tags: ['settings', 'delivery-fee'],
  }
);

/** Same 1-50 km bound the settings form enforces. */
const MAX_DELIVERY_RADIUS_KM = 50;

/**
 * Configured service radius, or null when unset/unreadable. Callers only
 * enforce a radius that is actually configured, matching createOrder.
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
