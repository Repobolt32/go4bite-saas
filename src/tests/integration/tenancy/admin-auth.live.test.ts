// @vitest-environment node
/**
 * S4-02 — account-based admin authentication (live, two tenants).
 *
 * Runs only against a throwaway Supabase configured through
 * NEXT_PUBLIC_SUPABASE_URL + a service key; skipped when no database is
 * configured. One account is a member of both restaurants, so every assertion
 * runs with the other tenant's membership and data present.
 *
 * Drives the real server actions at the action boundary (login/logout/change
 * password/TOTP) with an in-memory request context (tenant header + cookie
 * jar). The real JWT mint/verify and the real membership/epoch reads run.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import type { SupabaseClient } from '@supabase/supabase-js';

import { login, logout, changePassword } from '@/app/actions/authActions';
import { getOrdersForOwner, acceptOrder } from '@/app/actions/ownerActions';
import { verifyAdminSecondFactor } from '@/app/actions/totpActions';
import { generateTotpSecret, sealTotpSecret } from '@/lib/totp';
import { proxy } from '@/proxy';
import { isDBConfigured, makeAdmin, tenantTag } from '../tenancy/tenant-helpers';

const PASSWORD = 'LiveAccountPassword2026!';
const NEW_PASSWORD = 'RotatedAccountPassword2026!';
const INVALID = { success: false, error: 'Invalid email or password' };

const ctx = vi.hoisted(() => ({
  slug: '',
  cookie: undefined as string | undefined,
}));

vi.mock('next/headers', () => ({
  headers: async () => {
    const h = new Headers();
    if (ctx.slug) h.set('x-go4bite-tenant', ctx.slug);
    h.set('x-real-ip', '203.0.113.42');
    return h;
  },
  cookies: async () => ({
    get: (name: string) =>
      name === '__Host-admin_session' && ctx.cookie ? { value: ctx.cookie } : undefined,
    set: (name: string, value: string) => {
      if (name === '__Host-admin_session') ctx.cookie = value;
    },
    delete: (name: string) => {
      if (name === '__Host-admin_session' || name === 'admin_session') ctx.cookie = undefined;
    },
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: () => {},
  unstable_cache: (fn: unknown) => fn,
}));

// Throttling is covered by the unit suite; the live suite drives the account,
// membership, epoch, and cross-tenant behavior with the limiter allowing.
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

function atTenant(slug: string) {
  ctx.slug = slug;
}

function clearCookie() {
  ctx.cookie = undefined;
}

const live = isDBConfigured;

(live ? describe : describe.skip)('S4-02 account-based admin authentication (live)', () => {
  const tag = tenantTag();
  const slugA = `zz-s402-a-${tag}`;
  const slugB = `zz-s402-b-${tag}`;
  const email = `asha+${tag}@example.test`;
  const orderIds: string[] = [];
  const extraAccountIds: string[] = [];

  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let accountId: string;
  let orderA: string;
  let orderB: string;

  async function provision(slug: string, name: string, ownerEmail: string) {
    const { data, error } = await admin.rpc('provision_tenant', {
      p_slug: slug,
      p_name: name,
      p_owner_email: ownerEmail,
      p_owner_password_hash: bcrypt.hashSync(PASSWORD, 4),
      p_settings: {},
      p_menu: [],
    });
    if (error) throw new Error(`provision_tenant failed: ${error.message}`);
    return data as { restaurant_id: string; account_id: string };
  }

  async function seedOrder(tenantId: string, label: string): Promise<string> {
    const id = randomUUID();
    const { error } = await admin.from('orders').insert({
      id,
      restaurant_id: tenantId,
      customer_name: `S4-02 ${label}`,
      customer_phone: '9900040201',
      delivery_address: 'S4-02 test address',
      items: [{ name: `${label} Dish`, price: 300, quantity: 1 }],
      total_amount: 340,
      delivery_fee: 40,
      discount_amount: 0,
      tax_amount: 0,
      tax_rate: 0,
      payment_method: 'online',
      payment_status: 'paid',
      order_status: 'confirmed',
      created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      paid_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    } as never);
    if (error) throw new Error(`seedOrder failed: ${error.message}`);
    orderIds.push(id);
    return id;
  }

  async function readOrderStatus(id: string): Promise<string> {
    const { data, error } = await admin.from('orders').select('order_status').eq('id', id).single();
    if (error || !data) throw new Error(`readOrderStatus failed: ${error?.message}`);
    return data.order_status as string;
  }

  async function loginAt(slug: string, password = PASSWORD, asEmail = email) {
    atTenant(slug);
    clearCookie();
    return login(asEmail, password);
  }

  beforeAll(async () => {
    admin = makeAdmin();
    const a = await provision(slugA, 'Spice Garden', email);
    tenantA = a.restaurant_id;
    accountId = a.account_id;
    // Same owner email reuses the existing account and adds a second membership.
    const b = await provision(slugB, 'Pizza Place', email);
    tenantB = b.restaurant_id;
    if (b.account_id !== accountId) throw new Error('provisioning did not reuse the owner account');

    // Make the live hash the known test password.
    await admin
      .from('accounts')
      .update({ password_hash: bcrypt.hashSync(PASSWORD, 4) })
      .eq('id', accountId);

    orderA = await seedOrder(tenantA, 'A');
    orderB = await seedOrder(tenantB, 'B');
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds);
    await admin.from('owner_totp').delete().in('restaurant_id', [tenantA, tenantB]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
    if (extraAccountIds.length > 0) await admin.from('accounts').delete().in('id', extraAccountIds);
    if (accountId) await admin.from('accounts').delete().eq('id', accountId);
  }, 60_000);

  beforeEach(() => {
    atTenant(slugA);
    clearCookie();
  });

  it('logs in with email + password at A and the dashboard lists only A orders', async () => {
    const result = await loginAt(slugA);
    expect(result).toEqual({ success: true });
    expect(ctx.cookie).toEqual(expect.any(String));

    const orders = await getOrdersForOwner();
    expect(orders.success).toBe(true);
    const ids = (orders.data ?? []).map((row) => row.id);
    expect(ids).toContain(orderA);
    expect(ids).not.toContain(orderB);
  });

  it('rejects wrong password, no membership, disabled account, and suspended restaurant with the generic error and no session', async () => {
    // Wrong password.
    const wrong = await loginAt(slugA, 'definitely-wrong');
    expect(wrong).toEqual(INVALID);
    expect(ctx.cookie).toBeUndefined();

    // Account with no membership at this restaurant.
    const outsiderId = randomUUID();
    extraAccountIds.push(outsiderId);
    const outsiderEmail = `outsider+${tag}@example.test`;
    await admin.from('accounts').insert({
      id: outsiderId,
      email: outsiderEmail,
      password_hash: bcrypt.hashSync(PASSWORD, 4),
    });
    const noMembership = await loginAt(slugA, PASSWORD, outsiderEmail);
    expect(noMembership).toEqual(INVALID);
    expect(ctx.cookie).toBeUndefined();

    // Disabled account.
    await admin.from('accounts').update({ status: 'disabled' }).eq('id', accountId);
    const disabled = await loginAt(slugA);
    expect(disabled).toEqual(INVALID);
    expect(ctx.cookie).toBeUndefined();
    await admin.from('accounts').update({ status: 'active' }).eq('id', accountId);

    // Suspended restaurant.
    await admin.from('restaurants').update({ status: 'suspended' }).eq('id', tenantA);
    const suspended = await loginAt(slugA);
    expect(suspended).toEqual(INVALID);
    expect(ctx.cookie).toBeUndefined();
    await admin.from('restaurants').update({ status: 'active' }).eq('id', tenantA);
  });

  it('rejects a session minted for A when it calls an admin action on B, changing no B row', async () => {
    const loginResult = await loginAt(slugA);
    expect(loginResult.success).toBe(true);

    // Same cookie, but the request path is B.
    atTenant(slugB);
    const result = await acceptOrder(orderB);

    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(await readOrderStatus(orderB)).toBe('confirmed');
  });

  it('logs out only the current membership; a B session keeps working', async () => {
    // Mint a B session and keep its token aside.
    const loginB = await loginAt(slugB);
    expect(loginB.success).toBe(true);
    const tokenB = ctx.cookie;
    expect(tokenB).toEqual(expect.any(String));

    // Log in at A and log out there.
    const loginA = await loginAt(slugA);
    expect(loginA.success).toBe(true);
    const tokenA = ctx.cookie;
    expect(tokenA).not.toEqual(tokenB);
    expect(await logout()).toEqual({ success: true });
    expect(ctx.cookie).toBeUndefined();

    // A's token is revoked…
    atTenant(slugA);
    ctx.cookie = tokenA;
    expect(await getOrdersForOwner()).toMatchObject({ success: false, error: 'Unauthorized' });

    // …but B's token still works.
    atTenant(slugB);
    ctx.cookie = tokenB;
    const bOrders = await getOrdersForOwner();
    expect(bOrders.success).toBe(true);
    expect((bOrders.data ?? []).map((row) => row.id)).toContain(orderB);
  });

  it('requires TOTP at A only, and rejects an A challenge on B', async () => {
    const secret = generateTotpSecret();
    await admin.from('owner_totp').upsert(
      {
        restaurant_id: tenantA,
        secret_encrypted: sealTotpSecret(secret),
        confirmed_at: new Date().toISOString(),
        last_used_step: -1,
      },
      { onConflict: 'restaurant_id' }
    );

    // A login stops at the second factor and sets no session.
    atTenant(slugA);
    clearCookie();
    const loginA = await login(email, PASSWORD);
    expect(loginA.success).toBe(true);
    expect(loginA.data?.requiresTotp).toBe(true);
    const challenge = loginA.data?.challengeToken as string;
    expect(challenge).toEqual(expect.any(String));
    expect(ctx.cookie).toBeUndefined();

    // The A challenge cannot be completed on B's path.
    atTenant(slugB);
    const crossTenant = await verifyAdminSecondFactor(challenge, '000000');
    expect(crossTenant.success).toBe(false);
    expect(ctx.cookie).toBeUndefined();

    // B has no TOTP row, so B login is single-step.
    clearCookie();
    const loginB = await login(email, PASSWORD);
    expect(loginB.success).toBe(true);
    expect(loginB.data).toBeUndefined();
    expect(ctx.cookie).toEqual(expect.any(String));

    await admin.from('owner_totp').delete().eq('restaurant_id', tenantA);
  });

  it('password change revokes both restaurants, and the new password works at both', async () => {
    const loginA = await loginAt(slugA);
    expect(loginA.success).toBe(true);
    const tokenA = ctx.cookie;

    const loginB = await loginAt(slugB);
    expect(loginB.success).toBe(true);
    const tokenB = ctx.cookie;

    // Change from A with A's session.
    atTenant(slugA);
    ctx.cookie = tokenA;
    const changed = await changePassword(PASSWORD, NEW_PASSWORD);
    expect(changed).toEqual({ success: true });
    expect(ctx.cookie).toBeUndefined();

    // Both old tokens are rejected.
    atTenant(slugA);
    ctx.cookie = tokenA;
    expect(await getOrdersForOwner()).toMatchObject({ success: false, error: 'Unauthorized' });
    atTenant(slugB);
    ctx.cookie = tokenB;
    expect(await getOrdersForOwner()).toMatchObject({ success: false, error: 'Unauthorized' });

    // The new password works at both restaurants.
    const newA = await loginAt(slugA, NEW_PASSWORD);
    expect(newA).toEqual({ success: true });
    const newB = await loginAt(slugB, NEW_PASSWORD);
    expect(newB).toEqual({ success: true });

    // Restore the original password for any later re-run in the same process.
    const reloginA = await loginAt(slugA, NEW_PASSWORD);
    expect(reloginA).toEqual({ success: true });
    await changePassword(NEW_PASSWORD, PASSWORD);
  });

  it('redirects an unauthenticated /slug/admin/orders request to the slug-prefixed login, and ADMIN_PASSWORD logs nobody in', async () => {
    const request = new NextRequest(`http://localhost/${slugA}/admin/orders`);
    const response = await proxy(request);

    expect(response.status).toBe(307);
    const location = response.headers.get('location') ?? '';
    expect(new URL(location).pathname).toBe(`/${slugA}/admin/login`);

    // The retired deployment password is not a credential.
    const previous = process.env.ADMIN_PASSWORD;
    process.env.ADMIN_PASSWORD = 'legacy-deployment-password';
    try {
      const result = await loginAt(slugA, 'legacy-deployment-password');
      expect(result).toEqual(INVALID);
      expect(ctx.cookie).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.ADMIN_PASSWORD;
      else process.env.ADMIN_PASSWORD = previous;
    }
  });
});
