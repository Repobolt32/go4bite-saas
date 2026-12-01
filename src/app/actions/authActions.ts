'use server';

import { createHash, timingSafeEqual } from 'crypto';
import { cookies, headers } from 'next/headers';
import bcrypt from 'bcryptjs';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { signAdminSession, verifyAdminSession } from '@/lib/auth';
import { signTotpChallenge } from '@/lib/totpChallenge';
import { rateLimit } from '@/lib/rateLimit';
import { getClientIp } from '@/lib/clientIp';
import { logger } from '@/lib/logger';
import { checkLicense } from '@/lib/license';
import {
  consumeAuthAttempt,
  clearAuthAttempts,
  tenantScopedThrottleKey,
  ADMIN_LOGIN_IP_POLICY,
  ADMIN_LOGIN_GLOBAL_POLICY,
} from '@/lib/authThrottle';
import { resolveAuthTenant } from '@/lib/authTenant';
import { validatePasswordPolicy } from '@/lib/passwordPolicy';
import { checkBreachedPassword } from '@/lib/breachedPassword';

/**
 * Auth secrets are read per request, never at module scope.
 *
 * A module-scope read with an `||` fallback lets a deployment that is missing
 * ADMIN_PASSWORD accept a password hardcoded in this repository. A module-scope
 * `throw` is not an option either: CI runs `next build` without ADMIN_PASSWORD
 * (.github/workflows/build-apk.yml), which is why the fallbacks were added in
 * the first place. Reading here fails at request time and stays silent at build
 * time, satisfying both.
 */
function getAuthConfig(): { jwtSecret: Uint8Array; adminPassword: string | null } | null {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) return null;
  return {
    jwtSecret: new TextEncoder().encode(jwtSecret),
    adminPassword: process.env.ADMIN_PASSWORD ?? null,
  };
}

function timingSafePasswordCompare(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a).digest();
  const hashB = createHash('sha256').update(b).digest();
  if (hashA.length !== hashB.length) return false;
  return timingSafeEqual(hashA, hashB);
}

/**
 * Persisted owner hash (post-changePassword) takes precedence over the env
 * ADMIN_PASSWORD so a rotated password actually retires the old one.
 * Returns null when no verifier exists (config error upstream).
 */
export async function verifyOwnerPassword(
  password: string,
  envPassword?: string | null
): Promise<boolean | null> {
  const resolvedEnv = envPassword !== undefined ? envPassword : (process.env.ADMIN_PASSWORD ?? null);
  const hash = await getOwnerPasswordHash();
  if (hash) return bcrypt.compare(password, hash);
  if (resolvedEnv) return timingSafePasswordCompare(password, resolvedEnv);
  return null;
}

async function getOwnerPasswordHash(): Promise<string | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from('owner_credentials')
      .select('password_hash')
      .eq('id', 'owner')
      .maybeSingle();
    // Table missing until `npx supabase db push` -> fall back to env password.
    if (error) return null;
    return data?.password_hash ?? null;
  } catch {
    return null;
  }
}

export async function login(password: string) {
  try {
    const config = getAuthConfig();
    if (!config) {
      logger.error('[login] Refusing login: JWT_SECRET is not configured');
      return { success: false, error: 'Server configuration error' };
    }

    if (typeof password !== 'string' || password.length === 0) {
      return { success: false, error: 'Invalid password' };
    }

    const tenantRes = await resolveAuthTenant();
    if (!tenantRes.ok) {
      return { success: false, error: tenantRes.error };
    }
    const tenantId = tenantRes.tenant?.id ?? null;

    const clientHeaders = await headers();
    const ip = getClientIp(clientHeaders);
    const limitResult = rateLimit(`login_${ip}`, 5);
    if (!limitResult.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again in 1 minute.' };
    }

    const ipKey = tenantScopedThrottleKey(tenantId, `admin:login:ip:${ip}`);
    const globalKey = tenantScopedThrottleKey(tenantId, 'admin:login:global');
    const ipThrottle = await consumeAuthAttempt(ipKey, ADMIN_LOGIN_IP_POLICY);
    if (!ipThrottle.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again later.' };
    }
    const globalThrottle = await consumeAuthAttempt(globalKey, ADMIN_LOGIN_GLOBAL_POLICY);
    if (!globalThrottle.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again later.' };
    }

    const passwordOk = await verifyOwnerPassword(password, config.adminPassword);
    if (passwordOk === null) {
      logger.error('[login] Refusing login: no password verifier configured');
      return { success: false, error: 'Server configuration error' };
    }
    if (!passwordOk) {
      return { success: false, error: 'Invalid password' };
    }

    await clearAuthAttempts(ipKey);

    const license = await checkLicense();
    // Grace means expired-but-recoverable: the owner must still be able to
    // log in to renew. Only a hard lock keeps the admin out (B2).
    if (license.state === 'locked') {
      logger.error('[login] Refusing login: restaurant license is locked');
      return { success: false, error: license.message ?? 'Plan expired or deactivated. Contact support to renew.' };
    }

    // Check if 2FA is active for this tenant
    if (tenantId) {
      const { data: totpData } = await supabaseAdmin
        .from('owner_totp')
        .select('confirmed_at')
        .eq('restaurant_id', tenantId)
        .maybeSingle();

      if (totpData?.confirmed_at) {
        const challengeToken = await signTotpChallenge(tenantId);
        return { success: true, data: { requiresTotp: true, challengeToken } };
      }
    }

    // Create JWT session bound to the current revocation epoch.
    const token = await signAdminSession();

    // Set HTTP-only cookie with __Host- prefix, Secure, HttpOnly, SameSite: strict, Path: /
    const cookieStore = await cookies();
    cookieStore.set('__Host-admin_session', token, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      maxAge: 60 * 60 * 24, // 24 hours
      path: '/',
    });

    return { success: true };
  } catch (err) {
    logger.error('[login] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}

export async function logout() {
  // Invalidate every outstanding admin cookie, not just this browser's copy.
  const auth = await verifyAdminSession();
  if (auth.success) {
    const { error } = await supabaseAdmin.rpc('bump_admin_session_version');
    if (error) logger.error('[logout] Failed to bump admin session epoch:', error);
  }
  const cookieStore = await cookies();
  cookieStore.delete('__Host-admin_session');
  cookieStore.delete('admin_session');
  return { success: true };
}

export async function changePassword(currentPassword: string, newPassword: string) {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error ?? 'Unauthorized' };

    const clientHeaders = await headers();
    const ip = getClientIp(clientHeaders);
    const limitResult = rateLimit(`change_pw_${ip}`, 5);
    if (!limitResult.allowed) {
      return { success: false, error: 'Too many attempts. Please try again in 1 minute.' };
    }

    if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
      return { success: false, error: 'Current password is required' };
    }

    const config = getAuthConfig();
    const currentOk = await verifyOwnerPassword(currentPassword, config?.adminPassword ?? null);
    if (currentOk === null) {
      return { success: false, error: 'Server configuration error' };
    }
    if (!currentOk) {
      return { success: false, error: 'Current password is incorrect' };
    }

    const policyResult = validatePasswordPolicy(newPassword, {
      currentPassword,
      identifiers: ['owner', 'admin'],
    });
    if (!policyResult.valid) {
      return { success: false, error: policyResult.error };
    }

    const breachStatus = await checkBreachedPassword(newPassword);
    if (breachStatus === 'breached') {
      return {
        success: false,
        error: 'This password has appeared in a data breach. Choose a stronger password.',
      };
    }
    if (breachStatus === 'unavailable') {
      logger.warn('[changePassword] Breached password check unavailable, proceeding');
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    // Revoke outstanding sessions before rotating the credential. If this
    // fails, refuse the change rather than leave old cookies valid.
    const { error: revokeError } = await supabaseAdmin.rpc('bump_admin_session_version');
    if (revokeError) {
      logger.error('[changePassword] Failed to bump admin session epoch:', revokeError);
      return {
        success: false,
        error: 'Could not revoke existing sessions. Please retry after `npx supabase db push`.',
      };
    }
    const { error } = await supabaseAdmin
      .from('owner_credentials')
      .upsert({ id: 'owner', password_hash: hashed, updated_at: new Date().toISOString() });
    if (error) {
      logger.error('[changePassword] Failed to persist hash:', error);
      return {
        success: false,
        error: 'Failed to save password — if this clone has not run `npx supabase db push`, run it first.',
      };
    }

    logger.log('[changePassword] owner password rotated');
    return { success: true };
  } catch (err) {
    logger.error('[changePassword] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}
