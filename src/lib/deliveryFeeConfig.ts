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
