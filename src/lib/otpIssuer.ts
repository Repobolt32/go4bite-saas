import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { isValidUUID } from '@/lib/validation';
import { logger } from '@/lib/logger';
import {
  generateOtpCode,
  hashPickupOtp,
  encryptPickupOtp,
  otpExpiresAt,
} from '@/lib/pickupOtp';

export type ActionResult<T = unknown> = { success: boolean; data?: T; error?: string };

async function writeReturnOtp(orderId: string): Promise<ActionResult<{ otp: string; expiresAt: string }>> {
  const code = generateOtpCode();
  const expiresAt = otpExpiresAt();
  const { error } = await supabaseAdmin
    .from('order_return_otps')
    .upsert({
      order_id: orderId,
      otp_code: hashPickupOtp(code, orderId),
      otp_code_enc: encryptPickupOtp(code),
      attempts: 0,
      expires_at: expiresAt,
      locked_until: null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'order_id' });
  if (error) return { success: false, error: error.message };
  return { success: true, data: { otp: code, expiresAt } };
}

/** Create the return OTP row if absent (called at return creation). */
export async function ensureReturnOtp(orderId: string): Promise<ActionResult> {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  try {
    const { data: existing } = await supabaseAdmin
      .from('order_return_otps')
      .select('order_id')
      .eq('order_id', orderId)
      .maybeSingle();
    if (existing) return { success: true };

    const written = await writeReturnOtp(orderId);
    return written.success
      ? { success: true }
      : { success: false, error: written.error };
  } catch (err) {
    logger.error('[ensureReturnOtp] failed:', err);
    return { success: false, error: 'Failed to issue return code' };
  }
}

/**
 * Replace an expired handback code so the owner's re-show gives the rider a
 * usable code (3.7). The caller decides when rotation is safe (e.g. never
 * while the attempt lockout is active).
 */
export async function refreshReturnOtp(orderId: string): Promise<ActionResult<{ otp: string; expiresAt: string }>> {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  try {
    return await writeReturnOtp(orderId);
  } catch (err) {
    logger.error('[refreshReturnOtp] failed:', err);
    return { success: false, error: 'Failed to refresh return code' };
  }
}
