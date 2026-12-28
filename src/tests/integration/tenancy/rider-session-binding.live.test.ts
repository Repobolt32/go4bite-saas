// @vitest-environment node
/**
 * S4-04 — tenant-bound rider session and membership gate (live, two tenants).
 *
 * Runs against the throwaway Supabase configured for the agent run and is
 * skipped when no database is configured. The real auth module is used (no
 * '@/lib/auth' mock), so the JWT claims, the path binding, and the DB
 * membership epoch are all exercised end to end:
 *
 *   login at A -> redeem A's code -> accept + deliver A's order
 *     -> A token refused at B's delivery path
 *     -> disconnect A revokes only A's membership epoch, not the identity
 *     -> join B and deliver there.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { randomInt } from 'node:crypto';

import {
  acceptOrder,
  loginRider,
  logoutRider,
  markOrderAsDeliveredRider,
} from '@/app/actions/riderActions.server';
import {
  disconnectRiderMembership,
  redeemRiderJoinCode,
} from '@/app/actions/riderMembershipActions';
import { requireRiderMembership, signRiderSession, verifyRiderToken } from '@/lib/auth';
import { hashRiderJoinCode } from '@/lib/riderMembership';
import {
  isDBConfigured,
  makeAdmin,
  provisionTenant,
  tenantTag,
} from '../tenancy/tenant-helpers';

const request = vi.hoisted(() => ({
  slug: '',
  cookies: new Map<string, string>(),
}));

vi.mock('next/headers', () => ({
  headers: async () => {
    const h = new Headers();
    if (request.slug) h.set('x-go4bite-tenant', request.slug);
    h.set('x-forwarded-for', '127.0.0.1');
    return h;
  },
  cookies: async () => ({
    get: (name: string) => {
      const value = request.cookies.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string) => {
      request.cookies.set(name, value);
    },
    delete: (name: string) => {
      request.cookies.delete(name);
    },
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: () => {},
  unstable_cache: (fn: unknown) => fn,
}));

function at(slug: string) {
  request.slug = slug;
}

async function mintJoinCode(
  admin: SupabaseClient,
  tenantId: string,
  code: string
): Promise<string> {
  const { error } = await admin.rpc('create_rider_join_code', {
    p_restaurant_id: tenantId,
    p_code_hash: hashRiderJoinCode(code, tenantId),
    p_expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    p_created_by: 's4-04-live-test',
  });
  if (error) throw new Error(`create_rider_join_code failed: ${error.message}`);
  return code;
}

interface SeededOrder {
  id: string;
  lat: number;
  lng: number;
}

async function insertOrder(
  admin: SupabaseClient,
  restaurantId: string,
  label: string,
  deliveryFee: number
): Promise<SeededOrder> {
  const lat = 24.79;
  const lng = 85.01;
  const { data, error } = await admin
    .from('orders')
    .insert({
      restaurant_id: restaurantId,
      customer_name: `S404 Customer ${label}`,
      customer_phone: `98${String(randomInt(0, 100_000_000)).padStart(8, '0')}`,
      delivery_address: `S404 Address ${label}`,
      items: [],
      total_amount: 200,
      payment_method: 'cod',
      order_status: 'preparing',
      lat,
      lng,
      distance_km: 2,
      duration_seconds: 300,
      prep_deadline: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
      delivery_fee: deliveryFee,
      // Placement-frozen payout: 2 km × default ₹12 rider base rate = ₹24,
      // deliberately distinct from the customer's delivery fee (#148).
      rider_base_pay: 24,
      rider_earning: 24,
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed order ${label} failed: ${error?.message}`);
  return { id: data.id as string, lat, lng };
}

const live = isDBConfigured;

(live ? describe : describe.skip)('S4-04 rider session binding (live)', () => {
  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let slugA: string;
  let slugB: string;
  let riderId: string;
  const phone = `9${String(Date.now()).slice(-9)}`;
  const password = 's4-04-live-pass-123';
  const orderIds: string[] = [];
  const membershipIds: string[] = [];

  beforeAll(async () => {
    admin = makeAdmin();
    const tag = tenantTag();
    slugA = `${tag}-a`;
    slugB = `${tag}-b`;
    tenantA = await provisionTenant(admin, slugA, 'S4-04 Spice Garden');
    tenantB = await provisionTenant(admin, slugB, 'S4-04 Pizza Place');

    const passwordHash = await bcrypt.hash(password, 10);
    const { data: rider, error } = await admin
      .from('riders')
      .insert({
        username: `s404_${tag}`.toLowerCase(),
        phone,
        password_hash: passwordHash,
        name: 'S4-04 Rider',
        is_active: true,
        is_online: true,
      })
      .select('id')
      .single();
    if (error || !rider) throw new Error(`seed rider failed: ${error?.message}`);
    riderId = rider.id as string;
  }, 45_000);

  afterAll(async () => {
    if (!admin) return;
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds);
    if (riderId) {
      await admin.from('rider_locations').delete().eq('rider_id', riderId);
      await admin.from('rider_memberships').delete().eq('rider_id', riderId);
      await admin.from('riders').delete().eq('id', riderId);
    }
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
  }, 45_000);

  it('binds login, redemption, accept, and delivery to the path tenant', async () => {
    // 1. Login at spice-garden before any membership exists. The identity token
    //    is tenant-bound but carries no membership epoch yet.
    at(slugA);
    const login = await loginRider(phone, password);
    expect(login.success).toBe(true);
    const preMembershipToken = (login as { token: string }).token;
    const preClaims = await verifyRiderToken(preMembershipToken);
    expect(preClaims.success).toBe(true);
    expect(preClaims.session).toMatchObject({ id: riderId, tenantId: tenantA });
    expect(preClaims.session?.membershipEpoch ?? null).toBeNull();
    // A pre-membership token cannot deliver.
    expect((await requireRiderMembership(preMembershipToken)).success).toBe(false);

    // 2. Redeem A's join code; the action re-mints the token with the epoch.
    const codeA = await mintJoinCode(admin, tenantA, '404001');
    const redeemed = await redeemRiderJoinCode(preMembershipToken, codeA);
    expect(redeemed.success).toBe(true);
    expect(redeemed.data?.restaurantId).toBe(tenantA);
    expect(redeemed.data?.membershipEpoch).toBe(1);
    expect(redeemed.data?.token).toBeTruthy();

    const tokenA = redeemed.data!.token as string;
    const claimsA = await verifyRiderToken(tokenA);
    expect(claimsA.session).toMatchObject({
      id: riderId,
      tenantId: tenantA,
      membershipEpoch: 1,
    });

    const membershipA = await admin
      .from('rider_memberships')
      .select('id, status, membership_epoch')
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantA)
      .single();
    expect(membershipA.data).toMatchObject({ status: 'active', membership_epoch: 1 });
    membershipIds.push(membershipA.data!.id as string);

    // 3. Accept and deliver an A order with the tenant-bound token.
    const orderA = await insertOrder(admin, tenantA, 'A', 48);
    orderIds.push(orderA.id);

    const accepted = await acceptOrder(tokenA, orderA.id, riderId);
    expect(accepted.success).toBe(true);
    expect(accepted.earning).toBe(24);

    const acceptedRow = await admin
      .from('orders')
      .select('rider_id, rider_earning, restaurant_id')
      .eq('id', orderA.id)
      .single();
    expect(acceptedRow.data).toMatchObject({
      rider_id: riderId,
      rider_earning: 24,
      restaurant_id: tenantA,
    });

    // Simulate the pickup handover, then put the rider at the drop point.
    await admin
      .from('orders')
      .update({
        order_status: 'out_for_delivery',
        pickup_otp_verified_at: new Date().toISOString(),
        rider_started_at: new Date().toISOString(),
      })
      .eq('id', orderA.id);
    await admin
      .from('riders')
      .update({
        current_location: { lat: orderA.lat, lng: orderA.lng },
        location_updated_at: new Date().toISOString(),
      })
      .eq('id', riderId);

    const delivered = await markOrderAsDeliveredRider(tokenA, orderA.id, riderId);
    expect(delivered.success).toBe(true);

    const deliveredRow = await admin
      .from('orders')
      .select('order_status, delivered_at, rider_earning')
      .eq('id', orderA.id)
      .single();
    expect(deliveredRow.data?.order_status).toBe('delivered');
    expect(deliveredRow.data?.delivered_at).toBeTruthy();
    expect(Number(deliveredRow.data?.rider_earning)).toBe(24);
  }, 90_000);

  it('refuses the same token on the other tenant path and without an active membership', async () => {
    const { data: row } = await admin
      .from('rider_memberships')
      .select('membership_epoch')
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantA)
      .single();
    const tokenA = await signRiderSession(
      {
        id: riderId,
        name: 'S4-04 Rider',
        phone,
        tenantId: tenantA,
        membershipEpoch: row?.membership_epoch as number,
      },
      0
    );

    const orderB = await insertOrder(admin, tenantB, 'B-cross', 60);
    orderIds.push(orderB.id);

    // The A token is rejected for a delivery action addressed to pizza-place.
    at(slugB);
    const crossTenant = await acceptOrder(tokenA, orderB.id, riderId);
    expect(crossTenant.success).toBe(false);
    expect(crossTenant.error).toMatch(/Unauthorized/i);

    const untouchedB = await admin
      .from('orders')
      .select('rider_id')
      .eq('id', orderB.id)
      .single();
    expect(untouchedB.data?.rider_id).toBeNull();

    // A token logged in at pizza-place without a pizza-place membership is a
    // valid identity but cannot accept pizza-place orders either.
    const loginB = await loginRider(phone, password);
    expect(loginB.success).toBe(true);
    const tokenBNoMember = (loginB as { token: string }).token;
    const claimsB = await verifyRiderToken(tokenBNoMember);
    expect(claimsB.session).toMatchObject({ tenantId: tenantB });
    expect(claimsB.session?.membershipEpoch ?? null).toBeNull();

    const notMember = await acceptOrder(tokenBNoMember, orderB.id, riderId);
    expect(notMember.success).toBe(false);
    expect(notMember.error).toMatch(/not an active rider|active membership|Unauthorized/i);

    const stillUntouched = await admin
      .from('orders')
      .select('rider_id')
      .eq('id', orderB.id)
      .single();
    expect(stillUntouched.data?.rider_id).toBeNull();
  }, 90_000);

  it('disconnecting A revokes only A membership; identity and B membership survive', async () => {
    // Seed a disconnected B membership with a known epoch. A is active, so the
    // one-active rule is respected; B's row is dormant.
    const { data: dormantB, error: dormantError } = await admin
      .from('rider_memberships')
      .insert({
        rider_id: riderId,
        restaurant_id: tenantB,
        status: 'disconnected',
        membership_epoch: 7,
      })
      .select('id, membership_epoch')
      .single();
    expect(dormantError).toBeNull();
    membershipIds.push(dormantB!.id as string);

    // A session minted for B while its epoch was 7 (identity-only now).
    const tokenBBefore = await signRiderSession(
      {
        id: riderId,
        name: 'S4-04 Rider',
        phone,
        tenantId: tenantB,
        membershipEpoch: 7,
      },
      0
    );

    const beforeIdentity = await admin
      .from('riders')
      .select('token_version')
      .eq('id', riderId)
      .single();
    expect(beforeIdentity.data?.token_version).toBe(0);

    at(slugA);
    const tokenA = await signRiderSession(
      {
        id: riderId,
        name: 'S4-04 Rider',
        phone,
        tenantId: tenantA,
        membershipEpoch: 1,
      },
      0
    );

    const disconnected = await disconnectRiderMembership(tokenA);
    expect(disconnected.success).toBe(true);
    expect(disconnected.data?.membershipEpoch).toBe(2);

    // A's epoch moved; the global rider epoch and B's dormant membership did not.
    const afterA = await admin
      .from('rider_memberships')
      .select('status, membership_epoch')
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantA)
      .single();
    expect(afterA.data).toMatchObject({ status: 'disconnected', membership_epoch: 2 });

    const afterIdentity = await admin
      .from('riders')
      .select('token_version')
      .eq('id', riderId)
      .single();
    expect(afterIdentity.data?.token_version).toBe(0);

    const afterB = await admin
      .from('rider_memberships')
      .select('status, membership_epoch')
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantB)
      .single();
    expect(afterB.data).toMatchObject({ status: 'disconnected', membership_epoch: 7 });

    // The stale A token is refused for delivery, while the B identity session
    // still verifies (the disconnect did not bump the global identity epoch).
    at(slugA);
    expect((await requireRiderMembership(tokenA)).success).toBe(false);
    expect((await verifyRiderToken(tokenBBefore)).success).toBe(true);

    // The rider can now join B; only B's membership epoch changes.
    const codeB = await mintJoinCode(admin, tenantB, '404002');
    at(slugB);
    const loginB = await loginRider(phone, password);
    expect(loginB.success).toBe(true);
    const joinedB = await redeemRiderJoinCode((loginB as { token: string }).token, codeB);
    expect(joinedB.success).toBe(true);
    expect(joinedB.data?.membershipEpoch).toBe(8);
    expect(joinedB.data?.token).toBeTruthy();

    const tokenB = joinedB.data!.token as string;
    const claimsB = await verifyRiderToken(tokenB);
    expect(claimsB.session).toMatchObject({
      tenantId: tenantB,
      membershipEpoch: 8,
    });
    expect((await requireRiderMembership(tokenB)).success).toBe(true);

    // And a B order can be accepted with the re-minted B token.
    const orderB = await insertOrder(admin, tenantB, 'B-after', 60);
    orderIds.push(orderB.id);
    const acceptedB = await acceptOrder(tokenB, orderB.id, riderId);
    expect(acceptedB.success).toBe(true);

    const rowB = await admin
      .from('orders')
      .select('rider_id, restaurant_id')
      .eq('id', orderB.id)
      .single();
    expect(rowB.data).toMatchObject({ rider_id: riderId, restaurant_id: tenantB });

    // Logout at B revokes only B's membership epoch, not the identity.
    at(slugB);
    const logout = await logoutRider(riderId, tokenB);
    expect(logout.success).toBe(true);
    const afterLogoutB = await admin
      .from('rider_memberships')
      .select('membership_epoch')
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantB)
      .single();
    expect(afterLogoutB.data?.membership_epoch).toBe(9);
    const identityAfterLogout = await admin
      .from('riders')
      .select('token_version')
      .eq('id', riderId)
      .single();
    expect(identityAfterLogout.data?.token_version).toBe(0);
  }, 90_000);
});
