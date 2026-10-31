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
