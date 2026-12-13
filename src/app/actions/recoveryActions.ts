'use server';

import { randomUUID } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { signCustomerSession } from '@/lib/auth';
import { getClientIp } from '@/lib/clientIp';
import { logger } from '@/lib/logger';
import { normalizePhone, toRecoveryE164 } from '@/lib/phone';
import {
  generateRecoveryOtp,
  getRecoveryLookbackDays,
  getRecoveryLookbackOrders,
  getRecoveryOtpMaxAttempts,
  getRecoveryOtpTtlSeconds,
  getRecoverySessionTtlSeconds,
  hashRecoveryOtp,
  isRecoveryOtpEnabled,
  isRecoveryOtpExpired,
  recoveryOtpMatches,
} from '@/lib/recoveryOtp';
import { resolveOrderTenant } from '@/lib/requestTenant';
import { tenantDb } from '@/lib/tenantDb';
import { sendWhatsAppOtp } from '@/lib/whatsapp';
import { toOrderSummary, type OrderSummary, type OrderSummaryRow } from '@/types/orders';

const RECOVERY_UNAVAILABLE = 'Recovery is unavailable';
const GENERIC_SEND_ERROR =
  "Couldn't send a WhatsApp code. Try again or call the restaurant.";
const INVALID_CODE_ERROR = 'Invalid or expired code.';
const LOAD_ORDERS_ERROR = 'Unable to load orders right now.';
const OTP_CODE_RE = /^\d{6}$/;
const ORDER_SUMMARY_COLUMNS =
  'id, friendly_id, order_status, total_amount, created_at, items';

async function getRequestClientIp(): Promise<string> {
  try {
    return getClientIp(await headers());
  } catch {
    return 'unknown';
  }
}

/**
 * Resolve the storefront tenant from the request path only. Apex requests may
 * use the deployment bridge (legacy single-restaurant); a slug that does not
 * resolve, or an apex request with no bridge, fails closed.
 */
async function resolveRecoveryTenant(): Promise<string | null> {
  try {
    const context = await resolveOrderTenant();
    return context?.tenantId ?? null;
  } catch {
    return null;
  }
}

/**
 * Issue and send a WhatsApp recovery OTP.
 *
 * The OTP row is bound to the request tenant. Nothing here reveals whether the
 * phone has orders, and neither the phone nor the code is logged.
 */
export async function requestRecoveryOtp(
  phoneInput: string
): Promise<{ success: boolean; error?: string }> {
  if (!isRecoveryOtpEnabled()) {
    return { success: false, error: RECOVERY_UNAVAILABLE };
  }

  const phoneLocal = normalizePhone(phoneInput);
  if (!phoneLocal) {
    return { success: false, error: 'Invalid phone' };
  }

  const tenantId = await resolveRecoveryTenant();
  if (!tenantId) {
    return { success: false, error: RECOVERY_UNAVAILABLE };
  }

  const clientIp = await getRequestClientIp();

  try {
    const id = randomUUID();
    const code = generateRecoveryOtp();
    const hash = hashRecoveryOtp(id, phoneLocal, code);
    const phoneE164 = toRecoveryE164(phoneLocal);

    const { data, error } = await tenantDb(tenantId).rpc('issue_recovery_otp', {
      p_id: id,
      p_phone_local: phoneLocal,
      p_phone_e164: phoneE164,
      p_code_hash: hash,
      p_request_ip: clientIp,
      p_ttl_seconds: getRecoveryOtpTtlSeconds(),
      p_max_attempts: getRecoveryOtpMaxAttempts(),
    });

    if (error) {
      logger.error('[recovery] Failed to issue recovery OTP', {
        code: error.code ?? 'rpc_error',
      });
      return { success: false, error: GENERIC_SEND_ERROR };
    }

    if (data !== 'ok') {
      return { success: false, error: 'Too many attempts. Try again later.' };
    }

    const sendResult = await sendWhatsAppOtp(phoneE164, code);
    if (sendResult.status !== 'sent') {
      logger.error('[recovery] WhatsApp OTP delivery failed', {
        status: sendResult.status,
        statusCode: sendResult.statusCode,
      });
      return { success: false, error: GENERIC_SEND_ERROR };
    }

    return { success: true };
  } catch {
    logger.error('[recovery] Unexpected error requesting recovery OTP');
    return { success: false, error: GENERIC_SEND_ERROR };
  }
}

/**
 * Verify a WhatsApp recovery OTP, consume it atomically, and mint a
 * phone-verified session when orders exist for this tenant.
 */
export async function verifyRecoveryOtp(
  phoneInput: string,
  code: string
): Promise<{ success: boolean; data?: OrderSummary[]; error?: string }> {
  if (!isRecoveryOtpEnabled()) {
    return { success: false, error: RECOVERY_UNAVAILABLE };
  }

  const phoneLocal = normalizePhone(phoneInput);
  const trimmedCode = typeof code === 'string' ? code.trim() : '';
  if (!phoneLocal || !OTP_CODE_RE.test(trimmedCode)) {
    return { success: false, error: INVALID_CODE_ERROR };
  }

  const tenantId = await resolveRecoveryTenant();
  if (!tenantId) {
    return { success: false, error: INVALID_CODE_ERROR };
  }

  try {
    const { data: pendingData, error: pendingError } = await tenantDb(tenantId).rpc('get_pending_recovery_otp', {
      p_phone_local: phoneLocal,
    });

    if (pendingError) {
      logger.error('[recovery] Failed to fetch pending recovery OTP', {
        code: pendingError.code ?? 'rpc_error',
      });
      return { success: false, error: INVALID_CODE_ERROR };
    }

    const pending = Array.isArray(pendingData) ? pendingData[0] : pendingData;
    if (
      !pending ||
      isRecoveryOtpExpired(pending.expires_at) ||
      pending.attempts >= pending.max_attempts
    ) {
      return { success: false, error: INVALID_CODE_ERROR };
    }

    if (!recoveryOtpMatches(pending.id, phoneLocal, trimmedCode, pending.code_hash)) {
      const { error: failError } = await tenantDb(tenantId).rpc('record_recovery_otp_failure', {
        p_id: pending.id,
      });
      if (failError) {
        logger.error('[recovery] Failed to record recovery OTP failure', {
          code: failError.code ?? 'rpc_error',
        });
      }
      return { success: false, error: INVALID_CODE_ERROR };
    }

    const { data: consumed, error: consumeErr } = await tenantDb(tenantId).rpc('consume_recovery_otp', {
      p_id: pending.id,
    });

    if (consumeErr) {
      logger.error('[recovery] Failed to consume recovery OTP', {
        code: consumeErr.code ?? 'rpc_error',
      });
      return { success: false, error: INVALID_CODE_ERROR };
    }

    if (consumed !== true) {
      return { success: false, error: INVALID_CODE_ERROR };
    }
  } catch {
    logger.error('[recovery] Unexpected error verifying recovery OTP');
    return { success: false, error: INVALID_CODE_ERROR };
  }

  try {
    const cutoffIso = new Date(
      Date.now() - getRecoveryLookbackDays() * 86_400_000
    ).toISOString();

    // tenantDb injects restaurant_id, so the same phone number at another
    // restaurant can never leak into this storefront's recovery results.
    const { data: orderRows, error: ordersErr } = await tenantDb(tenantId)
      .select('orders', ORDER_SUMMARY_COLUMNS)
      .eq('customer_phone', phoneLocal)
      .gte('created_at', cutoffIso)
      .order('created_at', { ascending: false })
      .limit(getRecoveryLookbackOrders());

    if (ordersErr) {
      logger.error('[recovery] Failed to query recovery orders', {
        code: ordersErr.code ?? 'db_error',
      });
      return { success: false, error: LOAD_ORDERS_ERROR };
    }

    const summaries = ((orderRows ?? []) as unknown as OrderSummaryRow[]).map(toOrderSummary);
    if (summaries.length === 0) {
      return { success: true, data: [] };
    }

    const sessionTtl = getRecoverySessionTtlSeconds();
    const token = await signCustomerSession(
      phoneLocal,
      summaries.map((o) => o.id),
      true,
      sessionTtl,
      tenantId
    );
    (await cookies()).set('customer_session', token, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: sessionTtl,
      path: '/',
    });

    return { success: true, data: summaries };
  } catch {
    logger.error('[recovery] Unexpected error loading recovered orders or minting session');
    return { success: false, error: LOAD_ORDERS_ERROR };
  }
}
