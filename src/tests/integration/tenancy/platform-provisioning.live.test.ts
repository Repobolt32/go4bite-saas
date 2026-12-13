// @vitest-environment node
/**
 * S4-06 — platform operator session and minimal provisioning surface (live).
 *
 * Runs only against a throwaway Supabase configured through
 * NEXT_PUBLIC_SUPABASE_URL + a service key; skipped when no database is
 * configured. Drives the real server actions (platform login/logout,
 * provisioning, tenant admin login) with an in-memory request context, so the
 * real JWT mint/verify, bcrypt hashes, RPC, and DB rows are exercised.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import bcrypt from 'bcryptjs';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  platformLogin,
  platformLogout,
  provisionTenant,
} from '@/app/actions/platformActions';
import { login as adminLogin } from '@/app/actions/authActions';
import { provisionRestaurant } from '@/app/actions/onboardingActions';
import { verifyAdminSession, verifyPlatformSession } from '@/lib/auth';
import { isDBConfigured, makeAdmin, tenantTag } from '../tenancy/tenant-helpers';

const OPERATOR_PASSWORD = 'PlatformOperatorPassword2026!';
const OWNER_PASSWORD = 'SpiceOwnerPassword2026!';
const OTHER_PASSWORD = 'OtherPasswordValue2026!';

const ctx = vi.hoisted(() => ({
  slug: '',
  platformCookie: undefined as string | undefined,
  adminCookie: undefined as string | undefined,
}));

vi.mock('next/headers', () => ({
  headers: async () => {
    const h = new Headers();
    if (ctx.slug) h.set('x-go4bite-tenant', ctx.slug);
    h.set('x-real-ip', '203.0.113.77');
    return h;
  },
  cookies: async () => ({
    get: (name: string) => {
      if (name === '__Host-platform_session' && ctx.platformCookie) {
        return { value: ctx.platformCookie };
      }
      if (name === '__Host-admin_session' && ctx.adminCookie) {
        return { value: ctx.adminCookie };
      }
      return undefined;
    },
    set: (name: string, value: string) => {
      if (name === '__Host-platform_session') ctx.platformCookie = value;
      if (name === '__Host-admin_session') ctx.adminCookie = value;
    },
    delete: (name: string) => {
      if (name === '__Host-platform_session') ctx.platformCookie = undefined;
      if (name === '__Host-admin_session' || name === 'admin_session') ctx.adminCookie = undefined;
    },
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: () => {},
  revalidateTag: () => {},
  unstable_cache: (fn: unknown) => fn,
}));

// Throttling has its own suite; here the limiter always allows so the test
// drives credentials, epochs, and provisioning.
vi.mock('@/lib/rateLimit', () => ({
  rateLimit: () => ({ allowed: true }),
}));

vi.mock('@/lib/authThrottle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/authThrottle')>();
  return {
    ...actual,
    consumeAuthAttempt: async () => ({ allowed: true, remaining: 5, retryAfterSeconds: 0 }),
    clearAuthAttempts: async () => {},
  };
});

const live = isDBConfigured;

(live ? describe : describe.skip)('S4-06 platform session and provisioning (live)', () => {
  const tag = tenantTag();
  const slugA = `zz-s406-${tag}-a`;
  const slugB = `zz-s406-${tag}-b`;
  const operatorEmail = `operator+${tag}@example.test`;
  const ownerEmail = `asha+${tag}@example.test`;

  let admin: SupabaseClient;
  let operatorAccountId: string;
  let restaurantA: string | null = null;
  let restaurantB: string | null = null;
  let ownerAccountId: string | null = null;

  async function adminLoginAt(slug: string, email: string, password: string) {
    ctx.slug = slug;
    ctx.adminCookie = undefined;
    return adminLogin(email, password);
  }

  async function countBySlug(slug: string): Promise<number> {
    const { count } = await admin
      .from('restaurants')
      .select('id', { count: 'exact', head: true })
      .eq('slug', slug);
    return count ?? 0;
  }

  async function countAccount(email: string): Promise<number> {
    const { count } = await admin
      .from('accounts')
      .select('id', { count: 'exact', head: true })
      .eq('email', email);
    return count ?? 0;
  }

  beforeAll(async () => {
    admin = makeAdmin();
    const { data: account, error } = await admin
      .from('accounts')
      .insert({
        email: operatorEmail,
        password_hash: bcrypt.hashSync(OPERATOR_PASSWORD, 4),
      })
      .select('id')
      .single();
    if (error || !account) throw new Error(`seed operator failed: ${error?.message}`);
    operatorAccountId = account.id as string;
    const { error: platformError } = await admin
      .from('platform_admins')
      .insert({ account_id: operatorAccountId });
    if (platformError) throw new Error(`seed platform admin failed: ${platformError.message}`);
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    const ids = [restaurantA, restaurantB].filter((id): id is string => Boolean(id));
    if (ids.length > 0) await admin.from('restaurants').delete().in('id', ids);
    const accountIds = [ownerAccountId, operatorAccountId].filter(
      (id): id is string => Boolean(id)
    );
    if (accountIds.length > 0) await admin.from('accounts').delete().in('id', accountIds);
  }, 60_000);

  beforeEach(() => {
    ctx.slug = '';
    ctx.platformCookie = undefined;
    ctx.adminCookie = undefined;
  });

  it('rejects provisioning without a platform session and rejects non-platform accounts at /platform/login', async () => {
    // Unauthenticated provisioning is refused and writes nothing.
    const denied = await provisionTenant({
      slug: `${slugA}-denied`,
      name: 'Denied',
      ownerEmail: `denied+${tag}@example.test`,
      ownerPassword: OWNER_PASSWORD,
    });
    expect(denied.success).toBe(false);
    expect(denied.error).toBe('Unauthorized');
    expect(await countBySlug(`${slugA}-denied`)).toBe(0);

    // A tenant admin account (no platform_admins row) cannot log in.
    const { data: tenantAccount } = await admin
      .from('accounts')
      .insert({
        email: `tenant-only+${tag}@example.test`,
        password_hash: bcrypt.hashSync(OPERATOR_PASSWORD, 4),
      })
      .select('id')
      .single();
    expect(tenantAccount?.id).toBeTruthy();
    const bad = await platformLogin(`tenant-only+${tag}@example.test`, OPERATOR_PASSWORD);
    expect(bad).toEqual({ success: false, error: 'Invalid email or password' });
    expect(ctx.platformCookie).toBeUndefined();
    if (tenantAccount?.id) await admin.from('accounts').delete().eq('id', tenantAccount.id);
  }, 30_000);

  it('logs an operator in at /platform/login and provisions spice-garden; the owner then logs in at its admin surface', async () => {
    const loginResult = await platformLogin(operatorEmail, OPERATOR_PASSWORD);
    expect(loginResult).toEqual({ success: true });
    expect(ctx.platformCookie).toEqual(expect.any(String));

    const provisioned = await provisionTenant({
      slug: slugA,
      name: 'Spice Garden',
      ownerEmail,
      ownerPassword: OWNER_PASSWORD,
    });
    expect(provisioned.success).toBe(true);
    expect(provisioned.data?.slug).toBe(slugA);
    expect(provisioned.data?.accountCreated).toBe(true);
    restaurantA = provisioned.data?.restaurantId ?? null;
    ownerAccountId = provisioned.data?.accountId ?? null;

    // DB payload: restaurant, settings, profile, payment placeholder, owner
    // account, and an active owner membership all exist.
    const { data: restaurant } = await admin
      .from('restaurants')
      .select('id, slug, name')
      .eq('slug', slugA)
      .single();
    expect(restaurant).toMatchObject({ slug: slugA, name: 'Spice Garden' });
    expect(restaurant?.id).toBe(restaurantA);

    const { data: settings } = await admin
      .from('restaurant_settings_v2')
      .select('restaurant_id')
      .eq('restaurant_id', restaurantA)
      .maybeSingle();
    expect(settings?.restaurant_id).toBe(restaurantA);

    const { data: profile } = await admin
      .from('restaurant_profile')
      .select('name')
      .eq('restaurant_id', restaurantA)
      .maybeSingle();
    expect(profile?.name).toBe('Spice Garden');

    const { data: member } = await admin
      .from('restaurant_members')
      .select('role, status')
      .eq('restaurant_id', restaurantA)
      .eq('account_id', ownerAccountId)
      .maybeSingle();
    expect(member).toEqual({ role: 'owner', status: 'active' });

    const { data: account } = await admin
      .from('accounts')
      .select('email, password_hash')
      .eq('id', ownerAccountId)
      .single();
    expect(account?.email).toBe(ownerEmail);
    expect(await bcrypt.compare(OWNER_PASSWORD, account?.password_hash as string)).toBe(true);

    // The owner can sign in at /<slug>/admin/login.
    const ownerLogin = await adminLoginAt(slugA, ownerEmail, OWNER_PASSWORD);
    expect(ownerLogin).toEqual({ success: true });
    const adminSession = await verifyAdminSession();
    expect(adminSession.success).toBe(true);
    expect(adminSession.session?.tenantId).toBe(restaurantA);
  }, 60_000);

  it('provisions pizza-place for the same owner email, reuses the account, and keeps the original login working at both', async () => {
    // Operator session still valid from the previous test; re-login makes this
    // test independent of ordering.
    expect(await platformLogin(operatorEmail, OPERATOR_PASSWORD)).toEqual({ success: true });

    const provisioned = await provisionTenant({
      slug: slugB,
      name: 'Pizza Place',
      ownerEmail,
      ownerPassword: OTHER_PASSWORD, // ignored: the account already exists
    });
    expect(provisioned.success).toBe(true);
    expect(provisioned.data?.accountCreated).toBe(false);
    expect(provisioned.data?.accountId).toBe(ownerAccountId);
    restaurantB = provisioned.data?.restaurantId ?? null;

    // The original hash was not overwritten.
    const { data: account } = await admin
      .from('accounts')
      .select('password_hash')
      .eq('id', ownerAccountId)
      .single();
    expect(await bcrypt.compare(OWNER_PASSWORD, account?.password_hash as string)).toBe(true);
    expect(await bcrypt.compare(OTHER_PASSWORD, account?.password_hash as string)).toBe(false);

    // The owner has an active membership at both restaurants.
    const { data: memberships } = await admin
      .from('restaurant_members')
      .select('restaurant_id, role, status')
      .eq('account_id', ownerAccountId);
    expect(memberships).toHaveLength(2);
    expect(memberships?.every((row) => row.role === 'owner' && row.status === 'active')).toBe(true);

    // Original credentials work at both admin surfaces.
    expect(await adminLoginAt(slugA, ownerEmail, OWNER_PASSWORD)).toEqual({ success: true });
    expect((await verifyAdminSession()).session?.tenantId).toBe(restaurantA);
    expect(await adminLoginAt(slugB, ownerEmail, OWNER_PASSWORD)).toEqual({ success: true });
    expect((await verifyAdminSession()).session?.tenantId).toBe(restaurantB);
  }, 60_000);

  it('fails duplicate slug, reserved slug, invalid email, and weak password with a clear error and creates nothing', async () => {
    expect(await platformLogin(operatorEmail, OPERATOR_PASSWORD)).toEqual({ success: true });

    const duplicate = await provisionTenant({
      slug: slugA,
      name: 'Duplicate',
      ownerEmail: `duplicate+${tag}@example.test`,
      ownerPassword: OWNER_PASSWORD,
    });
    expect(duplicate.success).toBe(false);
    expect(duplicate.error).toMatch(/already exists/i);
    expect(await countBySlug(slugA)).toBe(1);

    const reserved = await provisionTenant({
      slug: 'platform',
      name: 'Reserved',
      ownerEmail: `reserved+${tag}@example.test`,
      ownerPassword: OWNER_PASSWORD,
    });
    expect(reserved.success).toBe(false);
    expect(reserved.error).toMatch(/reserved/i);
    expect(await countBySlug('platform')).toBe(0);

    const badEmailSlug = `${slugA}-bad-email`;
    const badEmail = await provisionTenant({
      slug: badEmailSlug,
      name: 'Bad Email',
      ownerEmail: 'not-an-email',
      ownerPassword: OWNER_PASSWORD,
    });
    expect(badEmail.success).toBe(false);
    expect(badEmail.error).toMatch(/valid owner email/i);
    expect(await countBySlug(badEmailSlug)).toBe(0);

    const weakSlug = `${slugA}-weak`;
    const weakPassword = await provisionTenant({
      slug: weakSlug,
      name: 'Weak Password',
      ownerEmail: `weak+${tag}@example.test`,
      ownerPassword: 'short',
    });
    expect(weakPassword.success).toBe(false);
    expect(weakPassword.error).toMatch(/at least 12 characters/i);
    expect(await countBySlug(weakSlug)).toBe(0);
    expect(await countAccount(`weak+${tag}@example.test`)).toBe(0);
  }, 60_000);

  it('rejects a platform session on tenant admin surfaces and an admin session on /platform', async () => {
    expect(await platformLogin(operatorEmail, OPERATOR_PASSWORD)).toEqual({ success: true });
    expect(await adminLoginAt(slugA, ownerEmail, OWNER_PASSWORD)).toEqual({ success: true });

    const platformToken = ctx.platformCookie;
    const adminToken = ctx.adminCookie;

    // Platform session as the admin cookie → admin surface refuses it.
    ctx.slug = slugA;
    ctx.adminCookie = platformToken;
    expect((await verifyAdminSession()).success).toBe(false);

    // Admin session as the platform cookie → platform surface refuses it.
    ctx.adminCookie = undefined;
    ctx.platformCookie = adminToken;
    expect((await verifyPlatformSession()).success).toBe(false);

    // The genuine cookies still verify on their own surfaces.
    ctx.platformCookie = platformToken;
    expect((await verifyPlatformSession()).success).toBe(true);
    ctx.adminCookie = adminToken;
    expect((await verifyAdminSession()).session?.tenantId).toBe(restaurantA);

    // Platform logout bumps the epoch; the old platform cookie stops working.
    ctx.platformCookie = platformToken;
    await platformLogout();
    ctx.platformCookie = platformToken;
    expect((await verifyPlatformSession()).success).toBe(false);
    // ...and the tenant admin session is untouched.
    ctx.slug = slugA;
    expect((await verifyAdminSession()).success).toBe(true);
  }, 60_000);

  it('keeps the legacy setup page and setup-token action unreachable', async () => {
    const result = await provisionRestaurant(
      { slug: `${slugA}-legacy` },
      'any-setup-token'
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/retired/i);
    expect(await countBySlug(`${slugA}-legacy`)).toBe(0);
  });
});
