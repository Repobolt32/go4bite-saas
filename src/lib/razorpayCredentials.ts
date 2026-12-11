import { supabaseAdmin } from '@/lib/supabaseAdmin';

export class PaymentTenantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentTenantError';
  }
}

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
}

const TENANT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CREDS_CACHE_TTL_MS = 60 * 1000;

let tenantCache: { tenantId: string; expiresAt: number } | null = null;
// S1-03: credentials are per tenant. A single-entry cache would thrash (and,
// worse, risk returning tenant A's keys to tenant B), so cache by tenant id.
const credsCache = new Map<string, { creds: RazorpayCredentials; expiresAt: number }>();

export function resetRazorpayTenantCache(): void {
  tenantCache = null;
  credsCache.clear();
}

export async function getDeploymentTenantId(): Promise<string | null> {
  const restoId = process.env.NEXT_PUBLIC_RESTO_ID?.trim();
  if (!restoId) return null;

  if (tenantCache && tenantCache.expiresAt > Date.now()) {
    return tenantCache.tenantId;
  }

  const { data, error } = await supabaseAdmin
    .from('restaurants')
    .select('id')
    .eq('restaurant_id', restoId)
    .maybeSingle();

  if (error) {
    throw new PaymentTenantError(
      `Failed to resolve deployment tenant for NEXT_PUBLIC_RESTO_ID=${restoId}: ${error.message}`
    );
  }
  if (!data) {
    throw new PaymentTenantError(
      `NEXT_PUBLIC_RESTO_ID=${restoId} has no matching restaurants row. Run docs/clone-config.sql step 3.`
    );
  }

  tenantCache = { tenantId: data.id, expiresAt: Date.now() + TENANT_CACHE_TTL_MS };
  return tenantCache.tenantId;
}

/**
 * Owner-saved credentials for one tenant from Admin → Settings → Payments.
 * Returns null when no usable row exists or the table is unreachable
 * (e.g. migration not applied yet). The environment webhook secret is NOT
 * substituted here: it belongs to the deployment tenant only (see
 * resolveRazorpayCredentials).
 */
async function loadDbCredentials(tenantId: string): Promise<RazorpayCredentials | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from('restaurant_payment_settings')
      .select('razorpay_key_id, razorpay_key_secret, webhook_secret')
      .eq('restaurant_id', tenantId)
      .maybeSingle();
    if (error || !data?.razorpay_key_id || !data.razorpay_key_secret) return null;
    return {
      keyId: data.razorpay_key_id,
      keySecret: data.razorpay_key_secret,
      webhookSecret: data.webhook_secret || '',
    };
  } catch {
    return null;
  }
}

/**
 * Resolve Razorpay credentials for an order's tenant.
 *
 * S1-03: resolution is by the order tenant, never by the deployment. The
 * owner-saved DB row wins for any tenant. Environment credentials are the
 * fallback for the deployment tenant only — they never authorize another
 * tenant, so a second restaurant without its own keys fails closed instead of
 * charging into the deployment's Razorpay account.
 */
export async function resolveRazorpayCredentials(
  tenantId: string | null
): Promise<RazorpayCredentials> {
  if (!tenantId?.trim()) {
    throw new PaymentTenantError(
      'Payment tenant not configured. Set NEXT_PUBLIC_RESTO_ID and run docs/clone-config.sql step 3.'
    );
  }

  const deploymentTenantId = await getDeploymentTenantId();
  const isDeploymentTenant = deploymentTenantId !== null && tenantId === deploymentTenantId;

  const cached = credsCache.get(tenantId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.creds;
  }

  const dbCreds = await loadDbCredentials(tenantId);
  if (dbCreds) {
    // The deployment's env webhook secret remains a fallback for the
    // deployment tenant, but never leaks to another tenant.
    if (!dbCreds.webhookSecret && isDeploymentTenant) {
      dbCreds.webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET ?? '';
    }
    credsCache.set(tenantId, {
      creds: dbCreds,
      expiresAt: Date.now() + CREDS_CACHE_TTL_MS,
    });
    return dbCreds;
  }

  if (!isDeploymentTenant) {
    throw new PaymentTenantError(
      'Online payment is not configured for this restaurant. The owner must add Razorpay API keys in Admin → Settings → Payments.'
    );
  }

  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId) {
    throw new PaymentTenantError(
      'RAZORPAY_KEY_ID is not configured — add API keys in Admin → Settings → Payments, or set RAZORPAY_KEY_ID in environment variables'
    );
  }
  if (!keySecret) {
    throw new PaymentTenantError(
      'RAZORPAY_KEY_SECRET is not configured — add API keys in Admin → Settings → Payments, or set RAZORPAY_KEY_SECRET in environment variables'
    );
  }

  const envCreds = {
    keyId,
    keySecret,
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? '',
  };
  credsCache.set(tenantId, { creds: envCreds, expiresAt: Date.now() + CREDS_CACHE_TTL_MS });
  return envCreds;
}

/**
 * True when Razorpay credentials exist via env vars OR the owner-saved
 * dashboard row. Swallows all resolution errors — this is a cheap
 * "should cron run at all?" gate, not a payment-path call.
 */
export async function isRazorpayConfigured(): Promise<boolean> {
  if (process.env.RAZORPAY_KEY_ID) return true;
  try {
    const tenantId = await getDeploymentTenantId();
    if (!tenantId) return false;
    const dbCreds = await loadDbCredentials(tenantId);
    if (!dbCreds) return false;
    credsCache.set(tenantId, { creds: dbCreds, expiresAt: Date.now() + CREDS_CACHE_TTL_MS });
    return true;
  } catch {
    return false;
  }
}
