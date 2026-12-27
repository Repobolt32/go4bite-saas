'use server';

import { getPublicPaymentConfig } from './paymentSettingsActions';
import { getPublicCheckoutConfig } from './restaurantProfileActions';
import { getActiveOffers } from './offerActions';
import { tenantDb } from '@/lib/tenantDb';
import { resolveOrderTenant } from '@/lib/requestTenant';
import { rateLimit } from '@/lib/rateLimit';
import { logger } from '@/lib/logger';
import {
  CANCEL_FREE_WINDOW_SECONDS,
  DEFAULT_CANCELLATION_POLICY,
  type CancellationFeeType,
} from '@/lib/cancellation';
import { loadCancellationPolicy } from '@/lib/orderSettings';

export interface CheckoutBootstrapData {
  payment: {
    onlinePayEnabled: boolean;
    keyId: string | null;
  };
  /** S3: COD is a per-tenant policy; every other payment option is unchanged. */
  codEnabled: boolean;
  tax: {
    taxEnabled: boolean;
    gstRate: number;
  };
  offers: Array<Record<string, unknown>>;
  cancellationPolicy: {
    freeWindowSeconds: number;
    feeType: CancellationFeeType;
    feeValue: number;
  };
}

async function resolveBootstrapTenantId(): Promise<string | null> {
  try {
    return (await resolveOrderTenant())?.tenantId ?? null;
  } catch {
    return null;
  }
}

async function readCodConfig(
  tenantId: string,
): Promise<{ codEnabled: boolean; leaveAtDoorEnabled: boolean } | null> {
  const { data, error } = await tenantDb(tenantId)
    .select('restaurant_settings_v2', 'cod_enabled, leave_at_door_enabled')
    .maybeSingle();
  if (error) {
    logger.error('[checkoutBootstrap] tenant settings read failed:', error);
    return null;
  }
  const row = data as { cod_enabled?: boolean | null; leave_at_door_enabled?: boolean | null } | null;
  // A fresh tenant has no settings row and defaults to COD enabled (ADR-0008).
  return {
    codEnabled: row == null || row.cod_enabled !== false,
    leaveAtDoorEnabled: row?.leave_at_door_enabled === true,
  };
}

export async function getCheckoutBootstrap(): Promise<{
  success: boolean;
  data?: CheckoutBootstrapData;
  error?: string;
}> {
  try {
    const [payment, checkoutRes, offersRes] = await Promise.all([
      getPublicPaymentConfig().catch(() => ({
        onlinePayEnabled: Boolean(process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID),
        keyId: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ?? null,
      })),
      getPublicCheckoutConfig().catch(() => ({
        success: true,
        data: { taxEnabled: false, gstRate: 5 },
      })),
      getActiveOffers().catch(() => ({
        success: true,
        data: [],
      })),
    ]);

    const tax = (checkoutRes.success && checkoutRes.data)
      ? checkoutRes.data
      : { taxEnabled: false, gstRate: 5 };

    const offers = (offersRes.success && Array.isArray(offersRes.data))
      ? offersRes.data
      : [];

    // COD and cancellation policy are tenant settings. An unresolvable tenant
    // fails closed for COD (hidden) and fails open to the default cancellation
    // policy; order creation enforces the same rules server-side regardless.
    const tenantId = await resolveBootstrapTenantId();
    const [codConfig, policy] = tenantId
      ? await Promise.all([
          readCodConfig(tenantId),
          loadCancellationPolicy(tenantId),
        ])
      : [null, { ...DEFAULT_CANCELLATION_POLICY }];

    return {
      success: true,
      data: {
        payment,
        codEnabled: codConfig?.codEnabled ?? false,
        tax,
        offers,
        cancellationPolicy: {
          freeWindowSeconds: CANCEL_FREE_WINDOW_SECONDS,
          feeType: policy.type,
          feeValue: policy.value,
        },
      },
    };
  } catch {
    return {
      success: true,
      data: {
        payment: {
          onlinePayEnabled: Boolean(process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID),
          keyId: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ?? null,
        },
        codEnabled: false,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
        cancellationPolicy: {
          freeWindowSeconds: CANCEL_FREE_WINDOW_SECONDS,
          feeType: DEFAULT_CANCELLATION_POLICY.type,
          feeValue: DEFAULT_CANCELLATION_POLICY.value,
        },
      },
    };
  }
}

export interface PhoneOrderEligibility {
  codEnabled: boolean;
  prepaidOnly: boolean;
  codAllowed: boolean;
}

/**
 * S3 public eligibility check. Resolves the path tenant and returns ONLY the
 * three policy booleans — never a name, order history, or any customer data.
 * An unknown slug or malformed phone fails closed.
 */
export async function getPhoneOrderEligibility(phone: string): Promise<{
  success: boolean;
  data?: PhoneOrderEligibility;
  error?: string;
}> {
  const normalized = typeof phone === 'string' ? phone.trim() : '';
  if (!/^\d{10}$/.test(normalized)) {
    return { success: false, error: 'Enter a valid 10-digit phone number' };
  }

  if (!rateLimit(`cod_eligibility_${normalized}`, 20).allowed) {
    return { success: false, error: 'Too many checks. Please try again in a minute.' };
  }

  const tenantId = await resolveBootstrapTenantId();
  if (!tenantId) return { success: false, error: 'Unknown restaurant' };

  const codConfig = await readCodConfig(tenantId);
  if (!codConfig) return { success: false, error: 'Could not check COD availability' };

  const { data: customer, error } = await tenantDb(tenantId)
    .select('customers', 'prepaid_only')
    .eq('phone', normalized)
    .maybeSingle();
  if (error) {
    logger.error('[getPhoneOrderEligibility] customer read failed:', error);
    return { success: false, error: 'Could not check COD availability' };
  }

  const prepaidOnly = Boolean(
    (customer as { prepaid_only?: boolean | null } | null)?.prepaid_only,
  );

  return {
    success: true,
    data: {
      codEnabled: codConfig.codEnabled,
      prepaidOnly,
      codAllowed: codConfig.codEnabled && !prepaidOnly,
    },
  };
}
