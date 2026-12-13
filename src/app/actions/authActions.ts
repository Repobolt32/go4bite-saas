'use server';

import { createHash } from 'crypto';
import { cookies, headers } from 'next/headers';
import bcrypt from 'bcryptjs';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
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
  ADMIN_LOGIN_ACCOUNT_POLICY,
  ADMIN_LOGIN_IP_POLICY,
  ADMIN_LOGIN_GLOBAL_POLICY,
} from '@/lib/authThrottle';
import { requireTenant, resolveTenantBySlug, TenantResolutionError } from '@/lib/tenant';
import { validatePasswordPolicy } from '@/lib/passwordPolicy';
import { checkBreachedPassword } from '@/lib/breachedPassword';

const INVALID_CREDENTIALS = 'Invalid email or password';
const SWITCH_DENIED = 'You do not have access to that restaurant';
const ADMIN_COOKIE = '__Host-admin_session';

/**
 * A valid bcrypt hash used only to keep the response time for an unknown email
 * indistinguishable from a wrong password. It is not a credential for any
 * account.
 */
const DUMMY_PASSWORD_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function adminConfigPresent(): boolean {
  // signAdminSession throws when neither the dedicated admin key nor the base
  // JWT secret is configured; fail with a config error instead of a 500.
  return Boolean(process.env.JWT_ADMIN_SECRET || process.env.JWT_SECRET);
}

function hashedEmailKey(email: string): string {
  return createHash('sha256').update(normalizeEmail(email)).digest('hex');
}

async function setAdminSessionCookie(token: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(ADMIN_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    maxAge: 60 * 60 * 24, // 24 hours
    path: '/',
  });
}

async function clearAdminSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(ADMIN_COOKIE);
  // Best-effort cleanup of the retired cookie; it is never read for auth.
  cookieStore.delete('admin_session');
}

interface AccountRow {
  id: string;
  email: string;
  password_hash: string;
  token_version: number;
  status: string;
}

interface MembershipRow {
  role: string;
  status: string;
  token_version: number;
}

export interface AdminRestaurantOption {
  slug: string;
  name: string;
  role: 'owner' | 'staff';
}

interface MembershipListRow {
  restaurant_id: string;
  role: string;
  status: string;
}

interface RestaurantListRow {
  id: string;
  name: string;
  slug: string | null;
  status: string;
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

async function loadAccountById(accountId: string): Promise<{
  account: AccountRow | null;
  error: boolean;
}> {
  const { data, error } = await supabaseAdmin
    .from('accounts')
    .select('id, email, password_hash, token_version, status')
    .eq('id', accountId)
    .maybeSingle();
  if (error) return { account: null, error: true };
  return { account: (data as AccountRow | null) ?? null, error: false };
}

async function loadMembership(
  tenantId: string,
  accountId: string
): Promise<{ member: MembershipRow | null; error: boolean }> {
  const { data, error } = await tenantDb(tenantId)
    .select('restaurant_members', 'role, status, token_version')
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) return { member: null, error: true };
  return { member: (data as MembershipRow | null) ?? null, error: false };
}

/**
 * S4-03: list every restaurant this account can switch to.
 *
 * This is the auth module's documented cross-tenant membership read: the
 * switcher has to see all of an account's memberships, which no single
 * tenantDb(tenantId) scope can return. Only active memberships on active
 * restaurants are listed, and the session's current restaurant is marked so
 * the client can preselect it.
 */
export async function listAdminRestaurants(): Promise<{
  success: boolean;
  data?: { restaurants: AdminRestaurantOption[]; currentSlug: string };
  error?: string;
  unavailable?: boolean;
}> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success || !auth.session) {
      return {
        success: false,
        error: auth.error ?? 'Unauthorized',
        ...(auth.unavailable ? { unavailable: true } : {}),
      };
    }
    const { accountId, tenantId } = auth.session;

    const { data: memberData, error: memberError } = await supabaseAdmin
      .from('restaurant_members')
      .select('restaurant_id, role, status')
      .eq('account_id', accountId);
    if (memberError) {
      logger.error('[listAdminRestaurants] Failed to read memberships');
      return { success: false, error: 'Service Unavailable', unavailable: true };
    }

    const activeMemberships = ((memberData ?? []) as MembershipListRow[]).filter(
      (row) => row.status === 'active'
    );
    const restaurantIds = [...new Set(activeMemberships.map((row) => row.restaurant_id))];
    if (restaurantIds.length === 0) {
      return { success: true, data: { restaurants: [], currentSlug: '' } };
    }

    const { data: restaurantData, error: restaurantError } = await supabaseAdmin
      .from('restaurants')
      .select('id, name, slug, status')
      .in('id', restaurantIds);
    if (restaurantError) {
      logger.error('[listAdminRestaurants] Failed to read restaurants');
      return { success: false, error: 'Service Unavailable', unavailable: true };
    }

    const activeRestaurantsById = new Map(
      ((restaurantData ?? []) as RestaurantListRow[])
        .filter((row) => row.status === 'active' && typeof row.slug === 'string' && row.slug !== '')
        .map((row) => [row.id, row] as const)
    );

    const restaurants: AdminRestaurantOption[] = [];
    let currentSlug = '';
    for (const membership of activeMemberships) {
      const restaurant = activeRestaurantsById.get(membership.restaurant_id);
      if (!restaurant || !restaurant.slug) continue;
      restaurants.push({
        slug: restaurant.slug,
        name: restaurant.name,
        role: membership.role === 'staff' ? 'staff' : 'owner',
      });
      if (restaurant.id === tenantId) currentSlug = restaurant.slug;
    }

    restaurants.sort((a, b) => a.name.localeCompare(b.name));

    return { success: true, data: { restaurants, currentSlug } };
  } catch (err) {
    logger.error('[listAdminRestaurants] Unexpected error:', err);
    return { success: false, error: 'Service Unavailable', unavailable: true };
  }
}

/**
 * S4-03: re-scope the current admin session to another restaurant the account
 * is an active member of. The target is resolved from the supplied slug (never
 * a header) and must be active; the membership must be active. No epoch is
 * bumped, and any failure leaves the caller's existing cookie untouched.
 */
export async function switchAdminRestaurant(slug: string): Promise<{
  success: boolean;
  data?: { slug: string };
  error?: string;
  unavailable?: boolean;
}> {
  try {
    if (typeof slug !== 'string' || slug.trim() === '') {
      return { success: false, error: SWITCH_DENIED };
    }

    const auth = await verifyAdminSession();
    if (!auth.success || !auth.session) {
      return {
        success: false,
        error: auth.error ?? 'Unauthorized',
        ...(auth.unavailable ? { unavailable: true } : {}),
      };
    }
    const { accountId } = auth.session;

    const target = await resolveTenantBySlug(slug);
    if (!target || target.status !== 'active') {
      return { success: false, error: SWITCH_DENIED };
    }

    // Read the live account so the new token carries the current account epoch
    // (a password change between verification and switch revokes it).
    const { account, error: accountError } = await loadAccountById(accountId);
    if (accountError) {
      return { success: false, error: 'Service Unavailable', unavailable: true };
    }
    if (!account || account.status !== 'active') {
      return { success: false, error: 'Unauthorized' };
    }

    const { member, error: memberError } = await loadMembership(target.id, accountId);
    if (memberError) {
      return { success: false, error: 'Service Unavailable', unavailable: true };
    }
    if (!member || member.status !== 'active') {
      return { success: false, error: SWITCH_DENIED };
    }

    const token = await signAdminSession({
      accountId,
      tenantId: target.id,
      membershipTokenVersion: member.token_version ?? 0,
      accountTokenVersion: account.token_version ?? 0,
    });
    await setAdminSessionCookie(token);

    return { success: true, data: { slug: target.slug } };
  } catch (err) {
    logger.error('[switchAdminRestaurant] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}

/**
 * Verify an account password against the live account row. Used by TOTP
 * enrollment/disable, which re-authenticate the signed-in account rather than a
 * deployment-wide env password.
 */
export async function verifyAccountPassword(
  accountId: string,
  password: string
): Promise<boolean> {
  if (!accountId || typeof password !== 'string' || password.length === 0) {
    return false;
  }
  const { account, error } = await loadAccountById(accountId);
  if (error || !account || account.status !== 'active') return false;
  return bcrypt.compare(password, account.password_hash);
}

/**
 * Tenant email/password login. The account is global; the membership for the
 * restaurant in the URL decides whether the login is allowed. Every failure
 * mode (unknown email, wrong password, disabled account, missing/disabled
 * membership, suspended restaurant) returns the same generic error and sets no
 * cookie.
 */
export async function login(email: string, password: string) {
  try {
    if (!adminConfigPresent()) {
      logger.error('[login] Refusing login: JWT secret is not configured');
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

    // Resolve the path tenant strictly; a missing/unknown/suspended restaurant
    // never falls back to a deployment tenant.
    let tenant;
    try {
      tenant = await requireTenant();
    } catch (err) {
      if (err instanceof TenantResolutionError) {
        return { success: false, error: INVALID_CREDENTIALS };
      }
      throw err;
    }
    const tenantId = tenant.id;

    const clientHeaders = await headers();
    const ip = getClientIp(clientHeaders);
    const limitResult = rateLimit(`login_${ip}`, 5);
    if (!limitResult.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again in 1 minute.' };
    }

    // Throttle per IP, per tenant-global, and per account (hashed email). All
    // keys are tenant-namespaced.
    const ipKey = tenantScopedThrottleKey(tenantId, `admin:login:ip:${ip}`);
    const globalKey = tenantScopedThrottleKey(tenantId, 'admin:login:global');
    const accountKey = tenantScopedThrottleKey(
      tenantId,
      `admin:login:account:${hashedEmailKey(email)}`
    );

    const ipThrottle = await consumeAuthAttempt(ipKey, ADMIN_LOGIN_IP_POLICY);
    if (!ipThrottle.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again later.' };
    }
    const globalThrottle = await consumeAuthAttempt(globalKey, ADMIN_LOGIN_GLOBAL_POLICY);
    if (!globalThrottle.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again later.' };
    }
    const accountThrottle = await consumeAuthAttempt(accountKey, ADMIN_LOGIN_ACCOUNT_POLICY);
    if (!accountThrottle.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again later.' };
    }

    const { account, error: accountError } = await loadAccountByEmail(email);
    if (accountError) {
      logger.error('[login] Failed to read account');
      return { success: false, error: 'Server configuration error' };
    }

    // Always compare — unknown emails use a dummy hash so timing does not
    // reveal whether the account exists.
    const passwordOk = await bcrypt.compare(password, account?.password_hash ?? DUMMY_PASSWORD_HASH);
    if (!account || !passwordOk || account.status !== 'active') {
      return { success: false, error: INVALID_CREDENTIALS };
    }

    const { member, error: memberError } = await loadMembership(tenantId, account.id);
    if (memberError) {
      logger.error('[login] Failed to read membership');
      return { success: false, error: 'Server configuration error' };
    }
    if (!member || member.status !== 'active') {
      return { success: false, error: INVALID_CREDENTIALS };
    }

    await clearAuthAttempts([ipKey, accountKey]);

    const license = await checkLicense();
    // Grace means expired-but-recoverable: the owner must still be able to
    // log in to renew. Only a hard lock keeps the admin out (B2).
    if (license.state === 'locked') {
      logger.error('[login] Refusing login: restaurant license is locked');
      return { success: false, error: license.message ?? 'Plan expired or deactivated. Contact support to renew.' };
    }

    // Tenant-keyed TOTP: a confirmed row at this restaurant requires a
    // second-factor challenge bound to this account and this tenant.
    const { data: totpData } = await supabaseAdmin
      .from('owner_totp')
      .select('confirmed_at')
      .eq('restaurant_id', tenantId)
      .maybeSingle();

    if (totpData?.confirmed_at) {
      const challengeToken = await signTotpChallenge(tenantId, account.id);
      return { success: true, data: { requiresTotp: true, challengeToken } };
    }

    const token = await signAdminSession({
      accountId: account.id,
      tenantId,
      membershipTokenVersion: member.token_version ?? 0,
      accountTokenVersion: account.token_version ?? 0,
    });
    await setAdminSessionCookie(token);

    return { success: true };
  } catch (err) {
    logger.error('[login] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}

/**
 * Logout revokes only this restaurant's membership epoch, then clears the
 * cookie. An admin session minted for another restaurant remains valid.
 */
export async function logout() {
  const auth = await verifyAdminSession();
  if (auth.success && auth.session) {
    const { tenantId, accountId } = auth.session;
    const { member, error: readError } = await loadMembership(tenantId, accountId);
    if (readError) {
      logger.error('[logout] Failed to read membership epoch');
    } else if (member) {
      const { error } = await tenantDb(tenantId)
        .update('restaurant_members', { token_version: (member.token_version ?? 0) + 1 })
        .eq('account_id', accountId);
      if (error) logger.error('[logout] Failed to bump membership epoch:', error);
    }
  }
  await clearAdminSessionCookie();
  return { success: true };
}

/**
 * Change the signed-in account's password. Bumping the account epoch revokes
 * every admin session at every restaurant; the membership epochs are bumped
 * too so each restaurant's epoch also advances.
 */
export async function changePassword(currentPassword: string, newPassword: string) {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success || !auth.session) {
      return { success: false, error: auth.error ?? 'Unauthorized' };
    }
    const { accountId } = auth.session;

    const clientHeaders = await headers();
    const ip = getClientIp(clientHeaders);
    const limitResult = rateLimit(`change_pw_${ip}`, 5);
    if (!limitResult.allowed) {
      return { success: false, error: 'Too many attempts. Please try again in 1 minute.' };
    }

    if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
      return { success: false, error: 'Current password is required' };
    }

    const { account, error: accountError } = await loadAccountById(accountId);
    if (accountError || !account) {
      return { success: false, error: 'Server configuration error' };
    }
    if (account.status !== 'active') {
      return { success: false, error: 'Unauthorized' };
    }

    const currentOk = await bcrypt.compare(currentPassword, account.password_hash);
    if (!currentOk) {
      return { success: false, error: 'Current password is incorrect' };
    }

    const policyResult = validatePasswordPolicy(newPassword, {
      currentPassword,
      identifiers: ['owner', 'admin', account.email.split('@')[0]],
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

    // Revoke BEFORE rotating the hash: bumping the account epoch already
    // invalidates every admin token at every restaurant.
    const nextAccountEpoch = (account.token_version ?? 0) + 1;
    const { error: revokeError } = await supabaseAdmin
      .from('accounts')
      .update({ token_version: nextAccountEpoch })
      .eq('id', accountId);
    if (revokeError) {
      logger.error('[changePassword] Failed to bump account epoch:', revokeError);
      return { success: false, error: 'Could not revoke existing sessions. Please retry.' };
    }

    // Cross-tenant membership read for the account is the auth module's
    // documented allowlist exception (the revocation matrix needs every
    // membership of the account).
    const { data: memberships } = await supabaseAdmin
      .from('restaurant_members')
      .select('restaurant_id, token_version')
      .eq('account_id', accountId);

    for (const row of memberships ?? []) {
      const { error } = await tenantDb(row.restaurant_id)
        .update('restaurant_members', { token_version: (row.token_version ?? 0) + 1 })
        .eq('account_id', accountId);
      if (error) {
        // The account epoch has already revoked every token; log and continue.
        logger.error('[changePassword] Failed to bump membership epoch:', error);
      }
    }

    const { error } = await supabaseAdmin
      .from('accounts')
      .update({ password_hash: hashed })
      .eq('id', accountId);
    if (error) {
      logger.error('[changePassword] Failed to persist hash:', error);
      return { success: false, error: 'Failed to save password. Please retry.' };
    }

    await clearAdminSessionCookie();
    logger.log('[changePassword] account password rotated');
    return { success: true };
  } catch (err) {
    logger.error('[changePassword] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}
