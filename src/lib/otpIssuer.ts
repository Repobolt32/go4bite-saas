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

export async function issuePickupOtpForOrder(orderId: string): Promise<{ success: boolean; error?: string }> {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  const code = generateOtpCode();
  const { error } = await supabaseAdmin.from('order_pickup_otps').upsert({
    order_id: orderId,
    otp_code: hashPickupOtp(code, orderId),
    otp_code_enc: encryptPickupOtp(code),
    attempts: 0,
    expires_at: otpExpiresAt(),
    locked_until: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'order_id' });
  if (error) return { success: false, error: error.message };
  return { success: true };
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

    const code = generateOtpCode();
    const { error } = await supabaseAdmin
      .from('order_return_otps')
      .upsert({
        order_id: orderId,
        otp_code: hashPickupOtp(code, orderId),
        otp_code_enc: encryptPickupOtp(code),
        attempts: 0,
        expires_at: otpExpiresAt(),
        locked_until: null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'order_id' });
    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err) {
    logger.error('[ensureReturnOtp] failed:', err);
    return { success: false, error: 'Failed to issue return code' };
  }
}
