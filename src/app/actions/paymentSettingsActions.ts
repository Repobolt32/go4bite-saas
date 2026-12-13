'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { logger } from '@/lib/logger';
import { getClientIp } from '@/lib/clientIp';
import { rateLimit } from '@/lib/rateLimit';
import {
  getDeploymentTenantId,
  resolveRazorpayCredentials,
  resetRazorpayTenantCache,
} from '@/lib/razorpayCredentials';
import { resolveAuthTenant } from '@/lib/authTenant';
import {
  PaymentEncryptionError,
  sealPaymentSecret,
  unsealPaymentSecret,
} from '@/lib/paymentSecrets';

/**
 * Payment settings belong to the tenant whose admin surface is open, resolved
 * from the path via the proxy-set tenant header (apex falls back to the
 * deployment bridge). Never silently writes another tenant's keys.
 */
async function resolvePaymentSettingsTenant(): Promise<
  { ok: true; tenantId: string } | { ok: false; error: string }
> {
  const resolved = await resolveAuthTenant();
  if (!resolved.ok) return { ok: false, error: resolved.error };
  if (!resolved.tenant) {
    return {
      ok: false,
      error:
        'Restaurant is not configured. Open this page from the restaurant URL or run docs/clone-config.sql step 3.',
    };
  }
  return { ok: true, tenantId: resolved.tenant.id };
}

function maskKeyId(keyId: string): string {
  if (keyId.length < 14) return '****';
  return `${keyId.slice(0, 10)}****${keyId.slice(-4)}`;
}

const MISSING_TABLE_MESSAGE =
  'Payment settings table missing \u2014 run `npx supabase db push` on this clone, then retry.';

function isMissingPaymentSettingsTable(error: { message: string }): boolean {
  return (
    error.message.includes('restaurant_payment_settings') &&
    (error.message.includes('does not exist') || error.message.includes('42P01'))
  );
}

async function resetPaymentCaches(): Promise<void> {
  resetRazorpayTenantCache();
  try {
    const { resetRazorpayClientCache } = await import('@/lib/razorpay');
    resetRazorpayClientCache();
  } catch (err) {
    logger.error('Failed to reset Razorpay client cache:', err);
  }
}

export async function getPaymentSettings() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  try {
    const tenant = await resolvePaymentSettingsTenant();
    if (!tenant.ok) return { success: false, error: tenant.error };
    const tenantId = tenant.tenantId;

    const { data, error } = await supabaseAdmin
      .from('restaurant_payment_settings')
      .select('razorpay_key_id, webhook_secret, updated_at')
      .eq('restaurant_id', tenantId)
      .maybeSingle();

    if (error) {
      logger.error('Failed to read payment settings:', error);
      if (isMissingPaymentSettingsTable(error)) {
        return { success: false, error: MISSING_TABLE_MESSAGE };
      }
      return { success: false, error: error.message };
    }

    // Environment keys are the deployment tenant's fallback only; never show
    // them to another tenant as if they were configured.
    let isDeploymentTenant = false;
    try {
      isDeploymentTenant = (await getDeploymentTenantId()) === tenantId;
    } catch {
      isDeploymentTenant = false;
    }

    const dbKeyId = data?.razorpay_key_id ?? null;
    const envKeyId = isDeploymentTenant ? process.env.RAZORPAY_KEY_ID ?? null : null;
    const activeKeyId = dbKeyId ?? envKeyId;

    // S4-07: webhook secrets are sealed at rest. A torn/tampered envelope (or
    // a missing APP_ENCRYPTION_KEY) counts as "not configured" here too.
    const dbWebhookSecret = data?.webhook_secret
      ? unsealPaymentSecret(tenantId, 'webhook-secret', data.webhook_secret)
      : null;

    return {
      success: true,
      data: {
        keyIdMasked: activeKeyId ? maskKeyId(activeKeyId) : null,
        source: (dbKeyId ? 'dashboard' : envKeyId ? 'environment' : 'none') as
          | 'dashboard'
          | 'environment'
          | 'none',
        hasWebhookSecret: Boolean(
          dbWebhookSecret || (isDeploymentTenant && process.env.RAZORPAY_WEBHOOK_SECRET)
        ),
        updatedAt: data?.updated_at ?? null,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to load payment settings';
    logger.error('getPaymentSettings failed:', err);
    return { success: false, error: message };
  }
}

export async function savePaymentSettings(input: {
  keyId?: string;
  keySecret?: string;
  webhookSecret?: string;
}) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const keyId = input.keyId?.trim() ?? '';
  const keySecret = input.keySecret?.trim() ?? '';
  const webhookSecret = input.webhookSecret?.trim() ?? '';

  if (!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId)) {
    return {
      success: false,
      error:
        'Key ID must look like rzp_test_… or rzp_live_… — copy it from Razorpay Dashboard → Settings → API Keys.',
    };
  }
  if (keySecret.length < 10 || /\s/.test(keySecret)) {
    return {
      success: false,
      error: 'Key Secret looks invalid — copy the full secret from Razorpay Dashboard → Settings → API Keys.',
    };
  }
  if (webhookSecret && webhookSecret.length < 4) {
    return { success: false, error: 'Webhook secret must be at least 4 characters, or leave it empty.' };
  }

  try {
    const tenant = await resolvePaymentSettingsTenant();
    if (!tenant.ok) return { success: false, error: tenant.error };
    const tenantId = tenant.tenantId;

    // S4-07: seal both secrets before they touch the row. The key id is public
    // (it is sent to the checkout modal), the secrets never leave sealed form.
    let sealedKeySecret: string;
    let sealedWebhookSecret: string | null;
    try {
      sealedKeySecret = sealPaymentSecret(tenantId, 'key-secret', keySecret);
      sealedWebhookSecret = webhookSecret
        ? sealPaymentSecret(tenantId, 'webhook-secret', webhookSecret)
        : null;
    } catch (err) {
      if (err instanceof PaymentEncryptionError) {
        logger.error('Payment encryption key is not configured; refusing to save plaintext secrets');
        return {
          success: false,
          error:
            'Server payment encryption is not configured (APP_ENCRYPTION_KEY). Keys were not saved.',
        };
      }
      throw err;
    }

    const { error } = await supabaseAdmin.from('restaurant_payment_settings').upsert(
      {
        restaurant_id: tenantId,
        razorpay_key_id: keyId,
        razorpay_key_secret: sealedKeySecret,
        webhook_secret: sealedWebhookSecret,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'restaurant_id' }
    );

    if (error) {
      logger.error('Failed to save payment settings:', error);
      if (isMissingPaymentSettingsTable(error)) {
        return { success: false, error: MISSING_TABLE_MESSAGE };
      }
      return { success: false, error: error.message };
    }

    await resetPaymentCaches();
    revalidatePath('/admin/settings');

    return { success: true, data: { keyIdMasked: maskKeyId(keyId) } };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to save payment settings';
    logger.error('savePaymentSettings failed:', err);
    return { success: false, error: message };
  }
}

export async function clearPaymentSettings() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  try {
    const tenant = await resolvePaymentSettingsTenant();
    if (!tenant.ok) return { success: false, error: tenant.error };
    const tenantId = tenant.tenantId;

    const { error } = await supabaseAdmin
      .from('restaurant_payment_settings')
      .delete()
      .eq('restaurant_id', tenantId);

    if (error) {
      logger.error('Failed to clear payment settings:', error);
      if (isMissingPaymentSettingsTable(error)) {
        return { success: false, error: MISSING_TABLE_MESSAGE };
      }
      return { success: false, error: error.message };
    }

    await resetPaymentCaches();
    revalidatePath('/admin/settings');

    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to clear payment settings';
    logger.error('clearPaymentSettings failed:', err);
    return { success: false, error: message };
  }
}

/**
 * Public, rate-limited: tells checkout whether online payment is available
 * and which (public) key id to open the Razorpay modal with. Never exposes
 * the key secret. On any failure it degrades to the pre-existing
 * env-var behavior instead of hiding the pay button.
 */
export async function getPublicPaymentConfig(): Promise<{
  onlinePayEnabled: boolean;
  keyId: string | null;
}> {
  const envKey = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ?? null;
  const fallback = { onlinePayEnabled: Boolean(envKey), keyId: envKey };

  try {
    const clientHeaders = await headers();
    const ip = getClientIp(clientHeaders);
    const limit = rateLimit(`payment_config_${ip}`, 30);
    if (!limit.allowed) return fallback;
  } catch {
    return fallback;
  }

  try {
    const tenant = await resolvePaymentSettingsTenant();
    if (!tenant.ok) return fallback;
    const creds = await resolveRazorpayCredentials(tenant.tenantId);
    return { onlinePayEnabled: true, keyId: creds.keyId };
  } catch (err) {
    // A tenant whose saved secrets cannot be unsealed must report "not
    // configured" rather than quietly fall back to deployment-wide env keys.
    if (err instanceof Error && (err as { code?: unknown }).code === 'unreadable') {
      return { onlinePayEnabled: false, keyId: null };
    }
    return fallback;
  }
}
