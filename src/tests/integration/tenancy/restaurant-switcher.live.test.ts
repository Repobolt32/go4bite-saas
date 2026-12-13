// @vitest-environment node
/**
 * S4-03 — restaurant switcher (live, two tenants).
 *
 * Runs only against a throwaway Supabase configured through
 * NEXT_PUBLIC_SUPABASE_URL + a service key; skipped when no database is
 * configured. One account owns both restaurants, so the switcher listing and
 * the switch run with the other tenant's membership and orders present.
 *
 * Drives the real server actions at the action boundary (list/switch/login)
 * with an in-memory request context (tenant header + cookie jar). The real JWT
 * mint/verify, account/membership reads, and epoch writes run.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { SupabaseClient } from '@supabase/supabase-js';

import { login, listAdminRestaurants, switchAdminRestaurant } from '@/app/actions/authActions';
import { getOrdersForOwner } from '@/app/actions/ownerActions';
import { isDBConfigured, makeAdmin, tenantTag } from '../tenancy/tenant-helpers';

const PASSWORD = 'LiveSwitchPassword2026!';

const ctx = vi.hoisted(() => ({
  slug: '',
  cookie: undefined as string | undefined,
}));

vi.mock('next/headers', () => ({
  headers: async () => {
    const h = new Headers();
    if (ctx.slug) h.set('x-go4bite-tenant', ctx.slug);
    h.set('x-real-ip', '203.0.113.43');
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

(live ? describe : describe.skip)('S4-03 restaurant switcher (live)', () => {
  const tag = tenantTag();
  const slugA = `zz-s403-a-${tag}`;
  const slugB = `zz-s403-b-${tag}`;
  const slugC = `zz-s403-c-${tag}`;
  const email = `asha+${tag}@example.test`;
  const soloEmail = `solo+${tag}@example.test`;
  const orderIds: string[] = [];

  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let tenantC: string;
  let accountId: string;
  let soloAccountId: string;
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
      customer_name: `S4-03 ${label}`,
      customer_phone: '9900040301',
      delivery_address: 'S4-03 test address',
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

  async function loginAt(slug: string, asEmail = email) {
    atTenant(slug);
    clearCookie();
    return login(asEmail, PASSWORD);
  }

  async function membershipEpoch(tenantId: string, account = accountId): Promise<number> {
    const { data, error } = await admin
      .from('restaurant_members')
      .select('token_version')
      .eq('restaurant_id', tenantId)
      .eq('account_id', account)
      .single();
    if (error || !data) throw new Error(`membershipEpoch failed: ${error?.message}`);
    return data.token_version as number;
  }

  async function setMembershipStatus(tenantId: string, status: 'active' | 'disabled') {
    const { error } = await admin
      .from('restaurant_members')
      .update({ status })
      .eq('restaurant_id', tenantId)
      .eq('account_id', accountId);
    if (error) throw new Error(`setMembershipStatus failed: ${error.message}`);
  }

  async function setRestaurantStatus(tenantId: string, status: 'active' | 'suspended') {
    const { error } = await admin.from('restaurants').update({ status }).eq('id', tenantId);
    if (error) throw new Error(`setRestaurantStatus failed: ${error.message}`);
  }

  beforeAll(async () => {
    admin = makeAdmin();
    // Same owner email reuses the existing account and adds a second membership.
    const a = await provision(slugA, 'Spice Garden', email);
    tenantA = a.restaurant_id;
    accountId = a.account_id;
    const b = await provision(slugB, 'Pizza Place', email);
    tenantB = b.restaurant_id;
    if (b.account_id !== accountId) throw new Error('provisioning did not reuse the owner account');

    // A second account with exactly one membership.
    const c = await provision(slugC, 'Single Store', soloEmail);
    tenantC = c.restaurant_id;
    soloAccountId = c.account_id;

    // Make the shared account's live hash the known test password.
    const { error } = await admin
      .from('accounts')
      .update({ password_hash: bcrypt.hashSync(PASSWORD, 4) })
      .eq('id', accountId);
    if (error) throw new Error(`password seed failed: ${error.message}`);

    orderA = await seedOrder(tenantA, 'A');
    orderB = await seedOrder(tenantB, 'B');
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds);
    await admin.from('owner_totp').delete().in('restaurant_id', [tenantA, tenantB, tenantC]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB, tenantC]);
    if (soloAccountId) await admin.from('accounts').delete().eq('id', soloAccountId);
    if (accountId) await admin.from('accounts').delete().eq('id', accountId);
  }, 60_000);

  beforeEach(() => {
    atTenant(slugA);
    clearCookie();
  });

  it('lists both active restaurants and switches the session to the target restaurant orders', async () => {
    const loginResult = await loginAt(slugA);
    expect(loginResult).toEqual({ success: true });
    const tokenA = ctx.cookie;
    expect(tokenA).toEqual(expect.any(String));

    const listed = await listAdminRestaurants();
    expect(listed.success).toBe(true);
    expect(listed.data?.currentSlug).toBe(slugA);
    expect(listed.data?.restaurants.map((row) => row.slug).sort()).toEqual(
      [slugA, slugB].sort()
    );
    expect(listed.data?.restaurants.every((row) => row.role === 'owner')).toBe(true);

    // A switch does not bump any epoch.
    const epochABefore = await membershipEpoch(tenantA);
    const epochBBefore = await membershipEpoch(tenantB);

    const switched = await switchAdminRestaurant(slugB);
    expect(switched).toEqual({ success: true, data: { slug: slugB } });
    const tokenB = ctx.cookie;
    expect(tokenB).toEqual(expect.any(String));
    expect(tokenB).not.toBe(tokenA);
    expect(await membershipEpoch(tenantA)).toBe(epochABefore);
    expect(await membershipEpoch(tenantB)).toBe(epochBBefore);

    // The re-scoped cookie only works on the target path, and the target
    // dashboard lists the target restaurant's orders.
    atTenant(slugA);
    expect(await getOrdersForOwner()).toMatchObject({ success: false, error: 'Unauthorized' });

    atTenant(slugB);
    const bOrders = await getOrdersForOwner();
    expect(bOrders.success).toBe(true);
    const bIds = (bOrders.data ?? []).map((row) => row.id);
    expect(bIds).toContain(orderB);
    expect(bIds).not.toContain(orderA);

    // Switching back re-scopes to the original restaurant.
    const back = await switchAdminRestaurant(slugA);
    expect(back).toEqual({ success: true, data: { slug: slugA } });
    atTenant(slugA);
    const aOrders = await getOrdersForOwner();
    expect(aOrders.success).toBe(true);
    const aIds = (aOrders.data ?? []).map((row) => row.id);
    expect(aIds).toContain(orderA);
    expect(aIds).not.toContain(orderB);
  });

  it('refuses a no-membership, disabled-membership, or suspended target and leaves the session unchanged', async () => {
    const loginResult = await loginAt(slugA);
    expect(loginResult).toEqual({ success: true });
    const tokenA = ctx.cookie;
    expect(tokenA).toEqual(expect.any(String));

    // No membership at the third restaurant.
    atTenant(slugA);
    expect(await switchAdminRestaurant(slugC)).toMatchObject({ success: false });
    expect(ctx.cookie).toBe(tokenA);
    atTenant(slugA);
    expect((await getOrdersForOwner()).success).toBe(true);

    // Disabled membership at B.
    await setMembershipStatus(tenantB, 'disabled');
    atTenant(slugA);
    expect(await switchAdminRestaurant(slugB)).toMatchObject({ success: false });
    expect(ctx.cookie).toBe(tokenA);
    await setMembershipStatus(tenantB, 'active');

    // Suspended restaurant B.
    await setRestaurantStatus(tenantB, 'suspended');
    atTenant(slugA);
    expect(await switchAdminRestaurant(slugB)).toMatchObject({ success: false });
    expect(ctx.cookie).toBe(tokenA);
    await setRestaurantStatus(tenantB, 'active');

    // The untouched cookie still authenticates the original restaurant.
    atTenant(slugA);
    const after = await getOrdersForOwner();
    expect(after.success).toBe(true);
    expect((after.data ?? []).map((row) => row.id)).toContain(orderA);
  });

  it('lists a single restaurant for an account with one membership', async () => {
    atTenant(slugC);
    clearCookie();
    const soloLogin = await login(soloEmail, PASSWORD);
    expect(soloLogin).toEqual({ success: true });

    const listed = await listAdminRestaurants();
    expect(listed.success).toBe(true);
    expect(listed.data?.currentSlug).toBe(slugC);
    expect(listed.data?.restaurants).toEqual([
      { slug: slugC, name: 'Single Store', role: 'owner' },
    ]);
  });
});
