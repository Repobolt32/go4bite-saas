'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession, verifyRiderToken } from '@/lib/auth';
import { isValidUUID } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rateLimit';
import { refreshReturnOtp } from '@/lib/otpIssuer';
import { pickActiveRiderMembership } from '@/lib/riderMembership';
import { getRequestTenant } from '@/lib/requestTenant';
import {
  decryptPickupOtp,
  pickupOtpMatches, isOtpExpired, isLockedOut,
} from '@/lib/pickupOtp';

type OtpRow = {
  otp_code: string;
  otp_code_enc: string | null;
  attempts: number;
  expires_at: string | null;
  locked_until: string | null;
};

export type ActionResult<T = unknown> = { success: boolean; data?: T; error?: string };

/** Owner panel: show the current handback code. */
export async function getOrderReturnOtp(orderId: string): Promise<ActionResult<{ otp: string | null; expiresAt: string | null; attempts: number; lockedUntil: string | null }>> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') {
    return { success: false, error: 'Unknown restaurant' };
  }

  try {
    // S2-07: the return is scoped through its parent order. A slug-routed
    // admin can never display another tenant's return code.
    let orderQuery = supabaseAdmin
      .from('orders')
      .select('id, restaurant_id')
      .eq('id', orderId);
    if (requestTenant.kind === 'path') {
      orderQuery = orderQuery.eq('restaurant_id', requestTenant.tenant.id);
    }
    const { data: order, error: orderError } = await orderQuery.maybeSingle();
    if (orderError || !order) {
      return { success: false, error: 'Order not found' };
    }

    const { data, error } = await supabaseAdmin
      .from('order_return_otps')
      .select('otp_code, otp_code_enc, attempts, expires_at, locked_until')
      .eq('order_id', orderId)
      .single();
    if (error && error.code !== 'PGRST116') return { success: false, error: error.message };
    const row = data as OtpRow | null;
    if (row && isOtpExpired(row.expires_at) && !isLockedOut(row.locked_until)) {
      const refreshed = await refreshReturnOtp(orderId);
      if (refreshed.success && refreshed.data) {
        return {
          success: true,
          data: {
            otp: refreshed.data.otp,
            expiresAt: refreshed.data.expiresAt,
            attempts: 0,
            lockedUntil: null,
          },
        };
      }
    }
    const legacy = row && /^\d{4,10}$/.test(row.otp_code) ? row.otp_code : null;
    return {
      success: true,
      data: {
        otp: decryptPickupOtp(row?.otp_code_enc ?? null) ?? legacy,
        expiresAt: row?.expires_at ?? null,
        attempts: row?.attempts ?? 0,
        lockedUntil: row?.locked_until ?? null,
      },
    };
  } catch (err) {
    logger.error('[getOrderReturnOtp] failed:', err);
    return { success: false, error: 'Failed to load return code' };
  }
}

/** R-2/R-3: rider verifies the handover; stamps handed_back_at, never resolves. */
export async function verifyReturnHandbackOtp(
  sessionToken: string, orderId: string, code: string
): Promise<ActionResult> {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  if (!code || !/^[0-9]+$/.test(code.trim())) {
    return { success: false, error: 'Enter the code shown by the restaurant' };
  }
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || !session.session?.id) return { success: false, error: session.error };

  const orderLimit = rateLimit(`return_otp_order_${orderId}`, 10);
  const riderLimit = rateLimit(`return_otp_rider_${session.session.id}`, 10);
  if (!orderLimit.allowed || !riderLimit.allowed) {
    return { success: false, error: 'Too many attempts. Try again shortly.' };
  }

  try {
    // S2-07: the return is tenant-scoped through the rider's active membership
    // and the parent order. A rider at another restaurant — or a cross-tenant
    // order id — is indistinguishable from a missing return.
    const { data: riderRow, error: riderError } = await supabaseAdmin
      .from('riders')
      .select('rider_memberships(id, restaurant_id, status)')
      .eq('id', session.session.id)
      .single();
    if (riderError || !riderRow) return { success: false, error: 'Not your return' };

    const membership = pickActiveRiderMembership(
      (riderRow as { rider_memberships?: unknown }).rider_memberships
    );
    if (!membership) return { success: false, error: 'Not your return' };
    const tenantId = membership.restaurantId;

    const { data: orderRow, error: orderError } = await supabaseAdmin
      .from('orders')
      .select('id, restaurant_id')
      .eq('id', orderId)
      .eq('restaurant_id', tenantId)
      .maybeSingle();
    if (orderError || !orderRow) return { success: false, error: 'Not your return' };

    // The rider must own this return at the same tenant.
    const { data: ret } = await supabaseAdmin
      .from('order_returns')
      .select('id, rider_id, status, handed_back_at')
      .eq('order_id', orderId)
      .eq('restaurant_id', tenantId)
      .maybeSingle();
    if (!ret || ret.rider_id !== session.session.id) return { success: false, error: 'Not your return' };
    if (ret.status !== 'pending') return { success: true };
    if (ret.handed_back_at) return { success: true };

    const { data: row, error } = await supabaseAdmin
      .from('order_return_otps')
      .select('otp_code, otp_code_enc, attempts, expires_at, locked_until')
      .eq('order_id', orderId)
      .single();
    if (error || !row) return { success: false, error: 'No handback code issued — ask the restaurant' };
    const otpRow = row as OtpRow;

    if (isLockedOut(otpRow.locked_until)) {
      return { success: false, error: 'Too many wrong attempts — wait for the lockout to end' };
    }
    if (isOtpExpired(otpRow.expires_at)) {
      return { success: false, error: 'Code expired — ask the restaurant to show it again' };
    }
    if (!pickupOtpMatches(code.trim(), otpRow.otp_code, orderId)) {
      const attempts = (otpRow.attempts ?? 0) + 1;
      const lockout = attempts >= 3 ? new Date(Date.now() + 5 * 60_000).toISOString() : null;
      await supabaseAdmin
        .from('order_return_otps')
        .update({ attempts, locked_until: lockout, updated_at: new Date().toISOString() })
        .eq('order_id', orderId);
      return { success: false, error: 'Wrong code — check with the restaurant' };
    }

    const { error: stampError } = await supabaseAdmin
      .from('order_returns')
      .update({ handed_back_at: new Date().toISOString() })
      .eq('order_id', orderId)
      .eq('restaurant_id', tenantId)
      .eq('status', 'pending')
      .is('handed_back_at', null);
    if (stampError) return { success: false, error: stampError.message };
    return { success: true };
  } catch (err) {
    logger.error('[verifyReturnHandbackOtp] failed:', err);
    return { success: false, error: 'Failed to verify handback' };
  }
}
