import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { generateOtpCode, hashPickupOtp, encryptPickupOtp } from '@/lib/pickupOtp';
import { logger } from '@/lib/logger';
import { envInt } from '@/lib/envNumber';

export const PICKUP_CODE_LENGTH = 4;
/**
 * Orders minted before the 4-digit rollout keep their 6-digit code until they
 * settle, so a deploy never locks a customer or rider out of an in-flight order.
 */
export const LEGACY_PICKUP_CODE_LENGTH = 6;
export const PICKUP_CODE_MAX_ATTEMPTS = envInt('PICKUP_CODE_MAX_ATTEMPTS', 5);
export const PICKUP_CODE_LOCKOUT_SECONDS = envInt('PICKUP_CODE_LOCKOUT_SECONDS', 120);

const PICKUP_CODE_RE = new RegExp(
  `^(?:\\d{${PICKUP_CODE_LENGTH}}|\\d{${LEGACY_PICKUP_CODE_LENGTH}})$`,
);

/** Current 4-digit codes plus 6-digit legacy codes for orders in flight at deploy. */
export function isPickupCodeFormat(value: unknown): value is string {
  return typeof value === 'string' && PICKUP_CODE_RE.test(value);
}

export async function mintPickupCode(
  orderId: string,
  restaurantId: string | null,
): Promise<{ success: boolean; error?: string }> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateOtpCode(PICKUP_CODE_LENGTH);
    const code_hash = hashPickupOtp(code, orderId);

    if (restaurantId) {
      const { count } = await supabaseAdmin
        .from('order_pickup_codes')
        .select('order_id', { count: 'exact', head: true })
        .eq('restaurant_id', restaurantId)
        .is('closed_at', null)
        .eq('code_hash', code_hash);

      if ((count ?? 0) > 0) continue;
    }

    const { error } = await supabaseAdmin.from('order_pickup_codes').upsert(
      {
        order_id: orderId,
        restaurant_id: restaurantId,
        code_hash,
        code_enc: encryptPickupOtp(code),
      },
      { onConflict: 'order_id', ignoreDuplicates: true },
    );

    return error ? { success: false, error: error.message } : { success: true };
  }

  return { success: false, error: 'Could not allocate a unique pickup code' };
}

export async function closePickupCode(
  orderId: string,
  reason: 'cancelled',
  closedBy: string,
): Promise<void> {
  try {
    const { error } = await supabaseAdmin
      .from('order_pickup_codes')
      .update({
        closed_at: new Date().toISOString(),
        closed_reason: reason,
        closed_by: closedBy,
      })
      .eq('order_id', orderId)
      .is('closed_at', null);

    if (error) {
      logger.error(`[closePickupCode] Failed to close pickup code for order ${orderId}:`, error);
    }
  } catch (err) {
    logger.error(`[closePickupCode] Error closing pickup code for order ${orderId}:`, err);
  }
}
