'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { logger } from '@/lib/logger';
import { getClientIp } from '@/lib/clientIp';
import { rateLimit } from '@/lib/rateLimit';
import { validateRiderPayoutConfig } from '@/lib/riderPayout';
import { validateDeliveryFeeConfig } from '@/lib/deliveryFee';

export async function getAppSettings() {
  // BUG-002: public-by-design read (anonymous checkout needs delivery_enabled +
  // max_delivery_radius), but NOT an unbounded DB roundtrip source — per-IP
  // rate limit BEFORE the query.
  const clientHeaders = await headers();
  const ip = getClientIp(clientHeaders);
  const limit = rateLimit(`app_settings_${ip}`, 30);
  if (!limit.allowed) {
    return { success: false, error: 'Too many requests — slow down.' };
  }

  const { data, error } = await supabaseAdmin
    .from('app_settings')
    .select('*')
    .eq('id', 'global')
    .single();

  if (error) {
    logger.error('Failed to fetch app settings:', error);
    return { success: false, error: error.message };
  }

  return { success: true, data };
}

export async function updateAppSettings(updates: {
  max_delivery_radius?: number;
  delivery_enabled?: boolean;
  rating_display_threshold?: number;
  rider_pay_up_to_2_km?: number;
  rider_pay_up_to_3_5_km?: number;
  rider_pay_per_km?: number;
  delivery_fee_upto_2_km?: number;
  delivery_fee_upto_3_km?: number;
  delivery_fee_upto_5_km?: number;
  delivery_fee_after_5_base?: number;
  delivery_fee_after_5_per_km?: number;
}) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (updates.max_delivery_radius !== undefined) {
    if (typeof updates.max_delivery_radius !== 'number' || isNaN(updates.max_delivery_radius) || updates.max_delivery_radius < 1 || updates.max_delivery_radius > 50) {
      return { success: false, error: 'Delivery radius must be between 1 and 50 km.' };
    }
  }

  if (updates.rating_display_threshold !== undefined) {
    if (
      !Number.isInteger(updates.rating_display_threshold) ||
      updates.rating_display_threshold < 1 ||
      updates.rating_display_threshold > 50
    ) {
      return { success: false, error: 'Rating threshold must be a whole number between 1 and 50.' };
    }
  }

  const payoutKeys = [
    'rider_pay_up_to_2_km',
    'rider_pay_up_to_3_5_km',
    'rider_pay_per_km',
  ] as const;
  const providedPayoutKeys = payoutKeys.filter((key) => updates[key] !== undefined);
  if (providedPayoutKeys.length > 0) {
    if (providedPayoutKeys.length !== payoutKeys.length) {
      return { success: false, error: 'All three rider payout fields are required together.' };
    }
    const payoutError = validateRiderPayoutConfig({
      upTo2Km: updates.rider_pay_up_to_2_km as number,
      upTo3_5Km: updates.rider_pay_up_to_3_5_km as number,
      perKmRate: updates.rider_pay_per_km as number,
    });
    if (payoutError) return { success: false, error: payoutError };
  }

  const feeKeys = [
    'delivery_fee_upto_2_km',
    'delivery_fee_upto_3_km',
    'delivery_fee_upto_5_km',
    'delivery_fee_after_5_base',
    'delivery_fee_after_5_per_km',
  ] as const;
  const providedFeeKeys = feeKeys.filter((key) => updates[key] !== undefined);
  const feePayload: {
    delivery_fee_upto_2_km?: string;
    delivery_fee_upto_3_km?: string;
    delivery_fee_upto_5_km?: string;
    delivery_fee_after_5_base?: string;
    delivery_fee_after_5_per_km?: string;
  } = {};
  if (providedFeeKeys.length > 0) {
    if (providedFeeKeys.length !== feeKeys.length) {
      return { success: false, error: 'All five delivery fee fields are required together.' };
    }
    const feeError = validateDeliveryFeeConfig({
      upTo2Km: updates.delivery_fee_upto_2_km as number,
      upTo3Km: updates.delivery_fee_upto_3_km as number,
      upTo5Km: updates.delivery_fee_upto_5_km as number,
      after5Base: updates.delivery_fee_after_5_base as number,
      after5PerKm: updates.delivery_fee_after_5_per_km as number,
    });
    if (feeError) return { success: false, error: feeError };
    feePayload.delivery_fee_upto_2_km = String(updates.delivery_fee_upto_2_km);
    feePayload.delivery_fee_upto_3_km = String(updates.delivery_fee_upto_3_km);
    feePayload.delivery_fee_upto_5_km = String(updates.delivery_fee_upto_5_km);
    feePayload.delivery_fee_after_5_base = String(updates.delivery_fee_after_5_base);
    feePayload.delivery_fee_after_5_per_km = String(updates.delivery_fee_after_5_per_km);
  }

  const {
    delivery_fee_upto_2_km: _delivery_fee_upto_2_km,
    delivery_fee_upto_3_km: _delivery_fee_upto_3_km,
    delivery_fee_upto_5_km: _delivery_fee_upto_5_km,
    delivery_fee_after_5_base: _delivery_fee_after_5_base,
    delivery_fee_after_5_per_km: _delivery_fee_after_5_per_km,
    ...restUpdates
  } = updates;

  const { error } = await supabaseAdmin
    .from('app_settings')
    .update({ ...restUpdates, ...feePayload, updated_at: new Date().toISOString() })
    .eq('id', 'global');

  if (error) {
    logger.error('Failed to update app settings:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/admin/orders');
  revalidatePath('/checkout');
  revalidatePath('/');
  return { success: true };
}
