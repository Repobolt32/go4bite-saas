'use server';

import bcrypt from 'bcryptjs';
import { cookies, headers } from 'next/headers';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { signPlatformSession, verifyPlatformSession } from '@/lib/auth';
import { PLATFORM_SESSION_COOKIE } from '@/lib/jwtSecrets';
import { RESERVED_SLUGS, SLUG_RE } from '@/lib/tenantSlug';
import { rateLimit } from '@/lib/rateLimit';
import { getClientIp } from '@/lib/clientIp';
import { logger } from '@/lib/logger';
import { validatePasswordPolicy } from '@/lib/passwordPolicy';

const INVALID_CREDENTIALS = 'Invalid email or password';
const PLATFORM_LOGIN_TTL_SECONDS = 60 * 60 * 12; // 12 hours

/**
 * A valid bcrypt hash used only to keep the response time for an unknown email
 * indistinguishable from a wrong password. It is not a credential for any
 * account.
 */
const DUMMY_PASSWORD_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface AccountRow {
  id: string;
  email: string;
  password_hash: string;
  token_version: number;
  status: string;
}

interface PlatformAdminRow {
  token_version: number;
}

export interface ProvisionTenantInput {
  slug: string;
  name: string;
  ownerEmail: string;
  ownerPassword: string;
}

export interface ProvisionTenantResult {
  success: boolean;
  data?: {
    slug: string;
    restaurantId: string;
    accountId: string;
    accountCreated: boolean;
  };
  error?: string;
}

function platformConfigPresent(): boolean {
  return Boolean(process.env.JWT_PLATFORM_SECRET || process.env.JWT_SECRET);
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

async function setPlatformSessionCookie(token: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(PLATFORM_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    maxAge: PLATFORM_LOGIN_TTL_SECONDS,
    path: '/',
  });
}

async function clearPlatformSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(PLATFORM_SESSION_COOKIE);
}

async function loadAccountByEmail(email: string): Promise<{
  account: AccountRow | null;
  error: boolean;
}> {
  const { data, error } = await supabaseAdmin
    .from('accounts')
    .select('id, email, password_hash, token_version, status')
    .eq('email', normalizeEmail(email))
    .maybeSingle();
  if (error) return { account: null, error: true };
  return { account: (data as AccountRow | null) ?? null, error: false };
}

/**
 * S4-06: platform operator login. Platform authority is a distinct identity
 * family: an account must have a `platform_admins` row, the session is minted
 * with the platform audience/key, and it is stored in its own cookie. Tenant
 * admin accounts cannot log in here and platform sessions grant nothing on
 * tenant admin surfaces.
 */
export async function platformLogin(email: string, password: string) {
  try {
    if (!platformConfigPresent()) {
      logger.error('[platformLogin] Refusing login: platform JWT secret is not configured');
      return { success: false, error: 'Server configuration error' };
    }

    if (
      typeof email !== 'string' ||
      normalizeEmail(email).length === 0 ||
      typeof password !== 'string' ||
      password.length === 0
    ) {
      return { success: false, error: INVALID_CREDENTIALS };
    }

    const clientHeaders = await headers();
    const ip = getClientIp(clientHeaders);
    const limitResult = rateLimit(`platform_login_${ip}`, 5);
    if (!limitResult.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again in 1 minute.' };
    }

    const { account, error: accountError } = await loadAccountByEmail(email);
    if (accountError) {
      logger.error('[platformLogin] Failed to read account');
      return { success: false, error: 'Server configuration error' };
    }

    // Always compare — unknown emails use a dummy hash so timing does not
    // reveal whether the account exists.
    const passwordOk = await bcrypt.compare(password, account?.password_hash ?? DUMMY_PASSWORD_HASH);
    if (!account || !passwordOk || account.status !== 'active') {
      return { success: false, error: INVALID_CREDENTIALS };
    }

    const { data: adminData, error: adminError } = await supabaseAdmin
      .from('platform_admins')
      .select('token_version')
      .eq('account_id', account.id)
      .maybeSingle();
    if (adminError) {
      logger.error('[platformLogin] Failed to read platform admin row');
      return { success: false, error: 'Server configuration error' };
    }
    const admin = adminData as PlatformAdminRow | null;
    if (!admin) {
      return { success: false, error: INVALID_CREDENTIALS };
    }

    const token = await signPlatformSession({
      accountId: account.id,
      tokenVersion: admin.token_version ?? 0,
    });
    await setPlatformSessionCookie(token);

    return { success: true };
  } catch (err) {
    logger.error('[platformLogin] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}

/**
 * Platform logout bumps the operator's platform epoch and clears the cookie.
 * It never touches tenant memberships, so tenant sessions are unaffected.
 */
export async function platformLogout() {
  try {
    const auth = await verifyPlatformSession();
    if (auth.success && auth.session) {
      const nextEpoch = (auth.session.tokenVersion ?? 0) + 1;
      const { error } = await supabaseAdmin
        .from('platform_admins')
        .update({ token_version: nextEpoch })
        .eq('account_id', auth.session.accountId);
      if (error) {
        logger.error('[platformLogout] Failed to bump platform epoch:', error);
      }
    }
  } catch (err) {
    logger.error('[platformLogout] Unexpected error:', err);
  }
  await clearPlatformSessionCookie();
  return { success: true };
}

function validateProvisionInput(input: ProvisionTenantInput):
  | { ok: true; slug: string; name: string; email: string; password: string }
  | { ok: false; error: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Invalid provisioning details.' };
  }

  const rawSlug = typeof input.slug === 'string' ? input.slug : '';
  const slug = rawSlug.trim().toLowerCase();
  // Reserved first segments (including `platform` itself) are app routes and
  // can never be a restaurant address.
  if (RESERVED_SLUGS.has(slug)) {
    return {
      ok: false,
      error: `“${slug}” is reserved and cannot be used as a restaurant address.`,
    };
  }
  if (!SLUG_RE.test(slug)) {
    return {
      ok: false,
      error:
        'Restaurant address must be lowercase letters, numbers, and single hyphens (2–40 characters).',
    };
  }

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length === 0) {
    return { ok: false, error: 'Restaurant name is required.' };
  }
  if (name.length > 120) {
    return { ok: false, error: 'Restaurant name must be 120 characters or fewer.' };
  }

  const email = typeof input.ownerEmail === 'string' ? normalizeEmail(input.ownerEmail) : '';
  if (email.length === 0 || email.length > 254 || !EMAIL_RE.test(email)) {
    return { ok: false, error: 'Enter a valid owner email address.' };
  }

  const password = typeof input.ownerPassword === 'string' ? input.ownerPassword : '';
  const policy = validatePasswordPolicy(password, {
    identifiers: [email.split('@')[0], name, slug],
  });
  if (!policy.valid) {
    return { ok: false, error: policy.error ?? 'Choose a stronger owner password.' };
  }

  return { ok: true, slug, name, email, password };
}

/**
 * S4-06: platform-only tenant provisioning.
 *
 * Verifies the platform session first, validates every field before any write,
 * then calls the single atomic `provision_tenant` RPC (no caller-supplied
 * database URL or key). The RPC reuses an existing account for a known email
 * and leaves its password unchanged, so one owner can run multiple restaurants.
 */
export async function provisionTenant(input: ProvisionTenantInput): Promise<ProvisionTenantResult> {
  try {
    // Platform authority only: a tenant admin session can never provision.
    const auth = await verifyPlatformSession();
    if (!auth.success || !auth.session) {
      return {
        success: false,
        error: auth.unavailable ? 'Service Unavailable' : 'Unauthorized',
      };
    }

    const validated = validateProvisionInput(input);
    if (!validated.ok) {
      return { success: false, error: validated.error };
    }
    const { slug, name, email, password } = validated;

    // Fail fast with a clear message; the RPC still enforces uniqueness and is
    // atomic, so a race cannot leave partial rows.
    const { data: existing, error: existingError } = await supabaseAdmin
      .from('restaurants')
      .select('id')
      .eq('slug', slug)
      .maybeSingle();
    if (existingError) {
      logger.error('[provisionTenant] Failed to check slug availability');
      return { success: false, error: 'Service Unavailable' };
    }
    if (existing) {
      return {
        success: false,
        error: `A restaurant with the address “${slug}” already exists.`,
      };
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const { data, error } = await supabaseAdmin.rpc('provision_tenant', {
      p_slug: slug,
      p_name: name,
      p_owner_email: email,
      p_owner_password_hash: passwordHash,
      p_settings: {},
      p_menu: [],
    });

    if (error) {
      const message = (error as { message?: string }).message ?? '';
      if (/already exists/i.test(message)) {
        return {
          success: false,
          error: `A restaurant with the address “${slug}” already exists.`,
        };
      }
      if (/invalid slug/i.test(message)) {
        return { success: false, error: 'Restaurant address is not valid.' };
      }
      logger.error('[provisionTenant] provision_tenant RPC failed', { message });
      return { success: false, error: 'Could not create the restaurant. Please retry.' };
    }

    const created = data as {
      restaurant_id?: string;
      account_id?: string;
      account_created?: boolean;
    } | null;
    if (!created?.restaurant_id || !created.account_id) {
      logger.error('[provisionTenant] provision_tenant returned an unexpected payload');
      return { success: false, error: 'Could not create the restaurant. Please retry.' };
    }

    logger.log('[provisionTenant] provisioned restaurant', {
      slug,
      restaurantId: created.restaurant_id,
      accountCreated: created.account_created === true,
    });

    return {
      success: true,
      data: {
        slug,
        restaurantId: created.restaurant_id,
        accountId: created.account_id,
        accountCreated: created.account_created === true,
      },
    };
  } catch (err) {
    logger.error('[provisionTenant] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}
