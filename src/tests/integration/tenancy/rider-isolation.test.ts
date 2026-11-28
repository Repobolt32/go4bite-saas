import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  cleanupRiderFixtures,
  isDBConfigured,
  makeAdmin,
  provisionTenant,
  seedJoinCode,
  seedMembership,
  seedRider,
  tenantTag,
  TEST_RIDER_PASSWORD,
  type SeededRider,
} from './tenant-helpers';
import { signRiderSession, verifyRiderToken } from '@/lib/auth';
import { _store } from '@/lib/rateLimit';
import { hashRiderJoinCode } from '@/lib/riderJoinCode';
import {
  acceptOrder,
  getOffersForRider,
  loginRider,
  markArrivedAtRestaurant,
  markOrderAsDeliveredRider,
  startRiding,
  verifyPickupOtp,
} from '@/app/actions/riderActions.server';
import { verifyReturnHandbackOtp } from '@/app/actions/returnOtpActions';
import {
  disconnectRiderFromRestaurant,
  redeemRiderJoinCode,
} from '@/app/actions/riderManagementActions';
import { notifyRidersOfOrder } from '@/lib/riderPush';

// The rider's tenant authority is the verified JWT constrained by the proxy
// path header. Only next/headers and next/cache are mocked; auth, tenant
// resolution and DB access stay real so every assertion is end-to-end.
const ctx = vi.hoisted(() => ({ slug: '', riderToken: '' }));
const pushSend = vi.hoisted(() => ({
  sendNotification: vi.fn(async (_sub: { endpoint: string }, _payload: string) => undefined),
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(ctx.slug ? { 'x-go4bite-tenant': ctx.slug } : {}),
  cookies: async () => ({
    get: (name: string) =>
      name === 'rider_session' && ctx.riderToken ? { value: ctx.riderToken } : undefined,
    set: vi.fn(),
    delete: vi.fn(),
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock('web-push', () => ({
  default: { sendNotification: pushSend.sendNotification },
}));

const tag = tenantTag();
const slugA = `zz-ri-a-${tag}`;
const slugB = `zz-ri-b-${tag}`;
const WEEK_START = '2026-06-15';
const WEEK_END = '2026-06-21';

interface MembershipSnapshot {
  id: string;
  status: string;
  ended_at: string | null;
  token_version: number;
  joined_at: string;
}

interface JoinedOrderRow {
  id: string;
  rider_id: string | null;
  order_status: string;
  rider_earning: number | null;
  batch_id: string | null;
  batch_index: number | null;
  pickup_otp_verified_at: string | null;
  rider_accepted_at: string | null;
  rider_started_at: string | null;
  delivered_at: string | null;
}

const MEMBERSHIP_COLUMNS = 'id, status, ended_at, token_version, joined_at';
const ORDER_COLUMNS =
  'id, rider_id, order_status, rider_earning, batch_id, batch_index, pickup_otp_verified_at, rider_accepted_at, rider_started_at, delivered_at';

describe.skipIf(!isDBConfigured)('multi-tenant rider and settlement isolation (live)', () => {
  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;

  let riderOneActive: SeededRider;
  let riderAccept: SeededRider;
  let riderOffers: SeededRider;
  let riderLifecycle: SeededRider;
  let riderLocation: SeededRider;
  let riderBatch: SeededRider;
  let riderSettle: SeededRider;
  let riderNoMembership: SeededRider;
  let riderDisconnect: SeededRider;
  let riderIdentity: SeededRider;
  let riderJoinValid: SeededRider;
  let riderJoinWrongTenant: SeededRider;
  let riderJoinExpired: SeededRider;
  let riderJoinConsumed: SeededRider;
  let riderJoinRevoked: SeededRider;
  let riderJoinElsewhere: SeededRider;
  let riderRejoin: SeededRider;
  let pushA1: SeededRider;
  let pushB1: SeededRider;
  let pushA2: SeededRider;

  let orderAcceptA: string;
  let orderAcceptB: string;
  let orderOfferA: string;
  let orderOfferB: string;
  let orderLifeB: string;
  let orderBatchA1: string;
  let orderBatchA2: string;
  let orderBatchB: string;
  let orderSettleA: string;
  let orderSettleB: string;
  let orderDisconnectA: string;
  let orderIdentityA: string;
  let orderPushA: string;

  const seededRiders: SeededRider[] = [];

  function track(rider: SeededRider): SeededRider {
    seededRiders.push(rider);
    return rider;
  }

  async function seedOrder(
    tenantId: string,
    label: string,
    overrides: Record<string, unknown> = {}
  ): Promise<string> {
    const { data, error } = await admin
      .from('orders')
      .insert({
        restaurant_id: tenantId,
        customer_name: `${tag} ${label}`,
        customer_phone: `9${Date.now().toString().slice(-9)}`,
        delivery_address: `${tag} ${label} address`,
        items: [{ name: `${label} item`, quantity: 1, price: 100 }],
        total_amount: 100,
        payment_method: 'cod',
        payment_status: 'pending',
        order_status: 'preparing',
        lat: 24.79,
        lng: 85.01,
        distance_km: 2,
        duration_seconds: 300,
        prep_deadline: '2099-01-01T00:00:00.000Z',
        ...overrides,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`seedOrder ${label} failed: ${error?.message}`);
    return (data as { id: string }).id;
  }

  async function getMembership(riderId: string, tenantId: string): Promise<MembershipSnapshot> {
    const { data, error } = await admin
      .from('rider_memberships')
      .select(MEMBERSHIP_COLUMNS)
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantId)
      .maybeSingle();
    if (error) throw new Error(`getMembership failed: ${error.message}`);
    if (!data) throw new Error(`membership missing for rider ${riderId} in ${tenantId}`);
    return data as MembershipSnapshot;
  }

  async function membershipRows(riderId: string): Promise<MembershipSnapshot[]> {
    const { data, error } = await admin
      .from('rider_memberships')
      .select(MEMBERSHIP_COLUMNS)
      .eq('rider_id', riderId)
      .in('restaurant_id', [tenantA, tenantB])
      .order('restaurant_id', { ascending: true });
    if (error) throw new Error(`membershipRows failed: ${error.message}`);
    return (data ?? []) as MembershipSnapshot[];
  }

  async function getOrder(orderId: string): Promise<JoinedOrderRow> {
    const { data, error } = await admin
      .from('orders')
      .select(ORDER_COLUMNS)
      .eq('id', orderId)
      .single();
    if (error || !data) throw new Error(`getOrder failed: ${error?.message}`);
    return data as JoinedOrderRow;
  }

  async function tenantToken(rider: SeededRider, tenantId: string): Promise<string> {
    const membership = await getMembership(rider.id, tenantId);
    return signRiderSession(
      {
        id: rider.id,
        name: rider.name,
        phone: rider.phone,
        restaurantId: tenantId,
      },
      rider.token_version ?? 0,
      membership.token_version
    );
  }

  async function identityToken(rider: SeededRider): Promise<string> {
    return signRiderSession(
      {
        id: rider.id,
        name: rider.name,
        phone: rider.phone,
        restaurantId: null,
      },
      rider.token_version ?? 0,
      null
    );
  }

  async function revokeLiveJoinCodes(tenantId: string): Promise<void> {
    const { error } = await admin
      .from('rider_join_codes')
      .update({ revoked_at: new Date().toISOString() })
      .eq('restaurant_id', tenantId)
      .is('consumed_at', null)
      .is('revoked_at', null);
    if (error) throw new Error(`revokeLiveJoinCodes failed: ${error.message}`);
  }

  function futureIso(offsetMs = 10 * 60_000): string {
    return new Date(Date.now() + offsetMs).toISOString();
  }

  function sentEndpoints(): string[] {
    return pushSend.sendNotification.mock.calls.map(([sub]) => sub.endpoint);
  }

  async function pushSubscription(params: { riderId: string; token: string }): Promise<void> {
    const { error } = await admin.from('push_subscriptions').insert({
      rider_id: params.riderId,
      platform: 'web',
      token: params.token,
      p256dh: `${tag}-p256dh`,
      auth: `${tag}-auth`,
    });
    if (error) throw new Error(`push subscription seed failed: ${error.message}`);
  }

  beforeAll(async () => {
    admin = makeAdmin();
    tenantA = await provisionTenant(admin, slugA, `${tag} A`);
    tenantB = await provisionTenant(admin, slugB, `${tag} B`);

    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ||= 'test-vapid-public-key';
    process.env.VAPID_PRIVATE_KEY ||= 'test-vapid-private-key';

    riderOneActive = track(await seedRider(admin, `${tag} one-active`));
    riderAccept = track(await seedRider(admin, `${tag} accept`));
    riderOffers = track(await seedRider(admin, `${tag} offers`));
    riderLifecycle = track(await seedRider(admin, `${tag} lifecycle`));
    riderLocation = track(await seedRider(admin, `${tag} location`));
    riderBatch = track(await seedRider(admin, `${tag} batch`));
    riderSettle = track(await seedRider(admin, `${tag} settle`));
    riderNoMembership = track(await seedRider(admin, `${tag} no-membership`));
    riderDisconnect = track(await seedRider(admin, `${tag} disconnect`));
    riderIdentity = track(await seedRider(admin, `${tag} identity`));
    riderJoinValid = track(await seedRider(admin, `${tag} join-valid`));
    riderJoinWrongTenant = track(await seedRider(admin, `${tag} join-wrong`));
    riderJoinExpired = track(await seedRider(admin, `${tag} join-expired`));
    riderJoinConsumed = track(await seedRider(admin, `${tag} join-consumed`));
    riderJoinRevoked = track(await seedRider(admin, `${tag} join-revoked`));
    riderJoinElsewhere = track(await seedRider(admin, `${tag} join-elsewhere`));
    riderRejoin = track(await seedRider(admin, `${tag} rejoin`));
    pushA1 = track(await seedRider(admin, `${tag} push-a1`));
    pushB1 = track(await seedRider(admin, `${tag} push-b1`));
    pushA2 = track(await seedRider(admin, `${tag} push-a2`));

    await seedMembership(admin, tenantA, riderOneActive.id);
    await seedMembership(admin, tenantA, riderAccept.id);
    await seedMembership(admin, tenantA, riderOffers.id);
    await seedMembership(admin, tenantA, riderLifecycle.id);
    await seedMembership(admin, tenantA, riderLocation.id);
    await seedMembership(admin, tenantB, riderLocation.id, 'disconnected');
    await seedMembership(admin, tenantA, riderBatch.id);
    await seedMembership(admin, tenantA, riderSettle.id);
    await seedMembership(admin, tenantB, riderSettle.id, 'disconnected');
    await seedMembership(admin, tenantA, riderDisconnect.id);
    await seedMembership(admin, tenantA, riderIdentity.id);
    await seedMembership(admin, tenantA, riderJoinElsewhere.id);
    await seedMembership(admin, tenantB, riderJoinElsewhere.id, 'disconnected');
    await seedMembership(admin, tenantA, riderRejoin.id);
    await seedMembership(admin, tenantA, pushA1.id);
    await seedMembership(admin, tenantB, pushB1.id);
    await seedMembership(admin, tenantA, pushA2.id, 'disconnected');

    orderAcceptA = await seedOrder(tenantA, 'accept-a');
    orderAcceptB = await seedOrder(tenantB, 'accept-b', { order_status: 'ready' });
    orderOfferA = await seedOrder(tenantA, 'offer-a');
    orderOfferB = await seedOrder(tenantB, 'offer-b', { order_status: 'ready' });
    orderLifeB = await seedOrder(tenantB, 'life-b');
    orderBatchA1 = await seedOrder(tenantA, 'batch-a1', {
      order_status: 'ready',
      rider_id: riderBatch.id,
    });
    orderBatchA2 = await seedOrder(tenantA, 'batch-a2', { order_status: 'ready' });
    orderBatchB = await seedOrder(tenantB, 'batch-b', { order_status: 'ready' });
    orderSettleA = await seedOrder(tenantA, 'settle-a', {
      order_status: 'delivered',
      rider_id: riderSettle.id,
      rider_earning: 40,
      delivered_at: '2026-06-16T10:00:00.000Z',
      pickup_otp_verified_at: '2026-06-16T09:00:00.000Z',
    });
    orderSettleB = await seedOrder(tenantB, 'settle-b', {
      order_status: 'delivered',
      rider_id: riderSettle.id,
      rider_earning: 60,
      delivered_at: '2026-06-17T10:00:00.000Z',
      pickup_otp_verified_at: '2026-06-17T09:00:00.000Z',
    });
    orderDisconnectA = await seedOrder(tenantA, 'disconnect-a', {
      order_status: 'out_for_delivery',
      rider_id: riderDisconnect.id,
      pickup_otp_verified_at: '2026-06-16T09:30:00.000Z',
    });
    orderIdentityA = await seedOrder(tenantA, 'identity-a');
    orderPushA = await seedOrder(tenantA, 'push-a');

    await pushSubscription({ riderId: pushA1.id, token: `https://push.test/${tag}/a1` });
    await pushSubscription({ riderId: pushB1.id, token: `https://push.test/${tag}/b1` });
    await pushSubscription({ riderId: pushA2.id, token: `https://push.test/${tag}/a2` });
  }, 120000);

  afterAll(async () => {
    if (!isDBConfigured || !admin) return;

    // Tenant rows owned by rider fixtures first (FK-safe before riders).
    for (const rider of seededRiders) {
      for (const tenantId of [tenantA, tenantB]) {
        await cleanupRiderFixtures(admin, tenantId, rider.id);
      }
    }

    const orderTables = [
      'order_pickup_otps',
      'order_return_otps',
      'order_returns',
      'payments',
      'delivery_assignments',
      'order_items',
      'orders',
      'batches',
    ];
    for (const table of orderTables) {
      const { error } = await admin.from(table).delete().in('restaurant_id', [tenantA, tenantB]);
      if (error) throw new Error(`cleanup ${table} failed: ${error.message}`);
    }

    for (const rider of seededRiders) {
      const { error } = await admin.from('push_subscriptions').delete().eq('rider_id', rider.id);
      if (error) throw new Error(`cleanup push_subscriptions failed: ${error.message}`);
      const { error: riderError } = await admin.from('riders').delete().eq('id', rider.id);
      if (riderError) throw new Error(`cleanup riders failed: ${riderError.message}`);
    }

    for (const table of ['restaurant_settings_v2', 'offers', 'menu_items', 'categories']) {
      const { error } = await admin.from(table).delete().in('restaurant_id', [tenantA, tenantB]);
      if (error) throw new Error(`cleanup ${table} failed: ${error.message}`);
    }
    const { error: tenantError } = await admin
      .from('restaurants')
      .delete()
      .in('id', [tenantA, tenantB]);
    if (tenantError) throw new Error(`cleanup restaurants failed: ${tenantError.message}`);

    const { count } = await admin
      .from('restaurants')
      .select('id', { count: 'exact', head: true })
      .in('id', [tenantA, tenantB]);
    expect(count ?? -1).toBe(0);
  }, 120000);

  it('1. rejects a second active membership and keeps exactly one active row', async () => {
    const { error } = await admin.from('rider_memberships').insert({
      restaurant_id: tenantB,
      rider_id: riderOneActive.id,
      status: 'active',
    });
    expect(error?.code).toBe('23505');

    const { data: rows } = await admin
      .from('rider_memberships')
      .select('restaurant_id, status')
      .eq('rider_id', riderOneActive.id)
      .in('restaurant_id', [tenantA, tenantB]);
    const active = (rows ?? []).filter((row) => row.status === 'active');
    expect(active).toHaveLength(1);
    expect(active[0].restaurant_id).toBe(tenantA);
    expect(rows ?? []).toHaveLength(1);
  }, 20000);

  it('2a. redeems a valid join code, consumes it, and creates the membership', async () => {
    await revokeLiveJoinCodes(tenantA);
    const code = '314159';
    const codeHash = hashRiderJoinCode(tenantA, code);
    const codeId = await seedJoinCode(admin, tenantA, codeHash, futureIso());

    ctx.slug = slugA;
    ctx.riderToken = await identityToken(riderJoinValid);
    _store.clear();

    const result = await redeemRiderJoinCode(code);
    expect(result.success).toBe(true);

    const membership = await getMembership(riderJoinValid.id, tenantA);
    expect(membership.status).toBe('active');
    expect(membership.ended_at).toBeNull();

    const { data: codeRow, error } = await admin
      .from('rider_join_codes')
      .select('code_hash, consumed_at, revoked_at')
      .eq('id', codeId)
      .single();
    expect(error).toBeNull();
    expect(codeRow?.consumed_at).not.toBeNull();
    expect(codeRow?.revoked_at).toBeNull();
    expect(codeRow?.code_hash).toBe(codeHash);
    expect(codeRow?.code_hash).not.toBe(code);
    expect(codeRow?.code_hash).toHaveLength(64);
  }, 20000);

  it('2b. wrong tenant, expired, consumed and revoked codes are refused with no side effects', async () => {
    // Wrong tenant: a valid code in B cannot be redeemed on A's path.
    await revokeLiveJoinCodes(tenantB);
    const wrongCode = '271828';
    const wrongCodeId = await seedJoinCode(
      admin,
      tenantB,
      hashRiderJoinCode(tenantB, wrongCode),
      futureIso()
    );
    ctx.slug = slugA;
    ctx.riderToken = await identityToken(riderJoinWrongTenant);
    _store.clear();
    const wrongTenant = await redeemRiderJoinCode(wrongCode);
    expect(wrongTenant.success).toBe(false);
    expect(await membershipRows(riderJoinWrongTenant.id)).toHaveLength(0);
    const { data: wrongRow } = await admin
      .from('rider_join_codes')
      .select('consumed_at, revoked_at')
      .eq('id', wrongCodeId)
      .single();
    expect(wrongRow?.consumed_at).toBeNull();
    expect(wrongRow?.revoked_at).toBeNull();

    // Expired code.
    await revokeLiveJoinCodes(tenantA);
    const expiredCode = '161803';
    const expiredId = await seedJoinCode(
      admin,
      tenantA,
      hashRiderJoinCode(tenantA, expiredCode),
      new Date(Date.now() - 60_000).toISOString()
    );
    ctx.slug = slugA;
    ctx.riderToken = await identityToken(riderJoinExpired);
    _store.clear();
    const expired = await redeemRiderJoinCode(expiredCode);
    expect(expired.success).toBe(false);
    expect(expired.error).toContain('expired');
    expect(await membershipRows(riderJoinExpired.id)).toHaveLength(0);
    const { data: expiredRow } = await admin
      .from('rider_join_codes')
      .select('consumed_at, revoked_at, expires_at')
      .eq('id', expiredId)
      .single();
    expect(expiredRow?.consumed_at).toBeNull();
    expect(expiredRow?.revoked_at).toBeNull();

    // Consumed code: row state must stay byte-identical.
    await revokeLiveJoinCodes(tenantA);
    const consumedCode = '141421';
    const consumedAt = new Date(Date.now() - 30_000).toISOString();
    const consumedId = await seedJoinCode(
      admin,
      tenantA,
      hashRiderJoinCode(tenantA, consumedCode),
      futureIso(),
      { consumedAt }
    );
    const { data: consumedBefore } = await admin
      .from('rider_join_codes')
      .select('code_hash, consumed_at, revoked_at, expires_at')
      .eq('id', consumedId)
      .single();
    ctx.slug = slugA;
    ctx.riderToken = await identityToken(riderJoinConsumed);
    _store.clear();
    const consumed = await redeemRiderJoinCode(consumedCode);
    expect(consumed.success).toBe(false);
    expect(await membershipRows(riderJoinConsumed.id)).toHaveLength(0);
    const { data: consumedAfter } = await admin
      .from('rider_join_codes')
      .select('code_hash, consumed_at, revoked_at, expires_at')
      .eq('id', consumedId)
      .single();
    expect(consumedAfter).toEqual(consumedBefore);

    // Revoked code: row state must stay byte-identical.
    await revokeLiveJoinCodes(tenantA);
    const revokedCode = '173205';
    const revokedAt = new Date(Date.now() - 30_000).toISOString();
    const revokedId = await seedJoinCode(
      admin,
      tenantA,
      hashRiderJoinCode(tenantA, revokedCode),
      futureIso(),
      { revokedAt }
    );
    const { data: revokedBefore } = await admin
      .from('rider_join_codes')
      .select('code_hash, consumed_at, revoked_at, expires_at')
      .eq('id', revokedId)
      .single();
    ctx.slug = slugA;
    ctx.riderToken = await identityToken(riderJoinRevoked);
    _store.clear();
    const revoked = await redeemRiderJoinCode(revokedCode);
    expect(revoked.success).toBe(false);
    expect(await membershipRows(riderJoinRevoked.id)).toHaveLength(0);
    const { data: revokedAfter } = await admin
      .from('rider_join_codes')
      .select('code_hash, consumed_at, revoked_at, expires_at')
      .eq('id', revokedId)
      .single();
    expect(revokedAfter).toEqual(revokedBefore);
  }, 20000);

  it('2c. a redeem by a rider active elsewhere leaves both membership rows unchanged', async () => {
    await revokeLiveJoinCodes(tenantB);
    const code = '223606';
    const codeId = await seedJoinCode(
      admin,
      tenantB,
      hashRiderJoinCode(tenantB, code),
      futureIso()
    );

    const before = await membershipRows(riderJoinElsewhere.id);
    expect(before).toHaveLength(2);
    expect(before.map((row) => row.status).sort()).toEqual(['active', 'disconnected']);

    ctx.slug = slugB;
    ctx.riderToken = await identityToken(riderJoinElsewhere);
    _store.clear();

    const result = await redeemRiderJoinCode(code);
    expect(result.success).toBe(false);
    expect(result.error).toContain('already active with another restaurant');

    const after = await membershipRows(riderJoinElsewhere.id);
    expect(after).toEqual(before);

    const { data: codeRow } = await admin
      .from('rider_join_codes')
      .select('consumed_at, revoked_at')
      .eq('id', codeId)
      .single();
    expect(codeRow?.consumed_at).toBeNull();
    expect(codeRow?.revoked_at).toBeNull();
  }, 20000);

  it('2d. allows only one live join code per tenant', async () => {
    await revokeLiveJoinCodes(tenantA);
    await seedJoinCode(admin, tenantA, hashRiderJoinCode(tenantA, '111111'), futureIso());

    const { error } = await admin.from('rider_join_codes').insert({
      restaurant_id: tenantA,
      code_hash: hashRiderJoinCode(tenantA, '222222'),
      expires_at: futureIso(),
    });
    expect(error?.code).toBe('23505');

    const { data: live } = await admin
      .from('rider_join_codes')
      .select('id')
      .eq('restaurant_id', tenantA)
      .is('consumed_at', null)
      .is('revoked_at', null);
    expect(live ?? []).toHaveLength(1);

    await revokeLiveJoinCodes(tenantA);
  }, 20000);

  it('3. disconnect then re-redeem reactivates the same membership row with a bumped epoch', async () => {
    const before = await getMembership(riderRejoin.id, tenantA);
    ctx.slug = slugA;
    ctx.riderToken = await tenantToken(riderRejoin, tenantA);
    expect((await verifyRiderToken(ctx.riderToken)).success).toBe(true);

    const disconnected = await disconnectRiderFromRestaurant(riderRejoin.id);
    expect(disconnected.success).toBe(true);

    const afterDisconnect = await getMembership(riderRejoin.id, tenantA);
    expect(afterDisconnect.id).toBe(before.id);
    expect(afterDisconnect.status).toBe('disconnected');
    expect(afterDisconnect.ended_at).not.toBeNull();
    expect(afterDisconnect.token_version).toBe(before.token_version + 1);

    const { data: riderRow } = await admin
      .from('riders')
      .select('token_version')
      .eq('id', riderRejoin.id)
      .single();
    expect(riderRow?.token_version).toBe(riderRejoin.token_version ?? 0);

    // Task 12 fallback: zero active memberships mints an identity-only session.
    _store.clear();
    const login = await loginRider(riderRejoin.phone, TEST_RIDER_PASSWORD);
    expect(login.success).toBe(true);
    expect(login.requiresMembership).toBe(true);
    expect(login.restaurantId).toBeNull();
    expect(login.token).toBeTruthy();
    ctx.riderToken = login.token as string;

    await revokeLiveJoinCodes(tenantA);
    const code = '424242';
    await seedJoinCode(admin, tenantA, hashRiderJoinCode(tenantA, code), futureIso());
    _store.clear();
    const redeemed = await redeemRiderJoinCode(code);
    expect(redeemed.success).toBe(true);

    const after = await getMembership(riderRejoin.id, tenantA);
    expect(after.id).toBe(before.id);
    expect(after.status).toBe('active');
    expect(after.ended_at).toBeNull();
    expect(after.token_version).toBe(afterDisconnect.token_version + 1);
    expect(redeemed.token).toBeTruthy();
    expect((await verifyRiderToken(redeemed.token as string)).success).toBe(true);
  }, 20000);

  it('4. cannot accept B order, then accepts its own A order in the same run', async () => {
    const token = await tenantToken(riderAccept, tenantA);
    const beforeB = await getOrder(orderAcceptB);

    const denied = await acceptOrder(token, orderAcceptB, riderAccept.id);
    expect(denied.success).toBe(false);
    expect(denied.error).toBe('Order not found');
    expect(await getOrder(orderAcceptB)).toEqual(beforeB);

    const allowed = await acceptOrder(token, orderAcceptA, riderAccept.id);
    expect(allowed.success).toBe(true);
    const afterA = await getOrder(orderAcceptA);
    expect(afterA.rider_id).toBe(riderAccept.id);
    expect(afterA.rider_earning).not.toBeNull();
    expect(afterA.order_status).toBe('preparing');

    const { data: activeRows } = await admin
      .from('orders')
      .select('id')
      .eq('restaurant_id', tenantA)
      .eq('rider_id', riderAccept.id)
      .not('order_status', 'in', '("delivered","cancelled")');
    expect(activeRows ?? []).toHaveLength(1);
    expect((activeRows ?? [])[0].id).toBe(orderAcceptA);
  }, 20000);

  it("5. getOffersForRider returns only A's unassigned orders", async () => {
    const token = await tenantToken(riderOffers, tenantA);
    const result = await getOffersForRider(token);
    expect(result.success).toBe(true);
    const ids = (result.data ?? []).map((order) => order.id);
    expect(ids).toContain(orderOfferA);
    expect(ids).not.toContain(orderOfferB);

    const { data: rows, error } = await admin
      .from('orders')
      .select('id, restaurant_id')
      .in('id', ids);
    expect(error).toBeNull();
    expect(rows ?? []).toHaveLength(ids.length);
    expect((rows ?? []).every((row) => row.restaurant_id === tenantA)).toBe(true);
  }, 20000);

  it("6. cannot start/pickup/deliver/hand-back B's order; B stays untouched", async () => {
    const token = await tenantToken(riderLifecycle, tenantA);
    const before = await getOrder(orderLifeB);

    const attempts: Array<[string, () => Promise<{ success: boolean }>]> = [
      ['start', () => startRiding(token, orderLifeB, riderLifecycle.id)],
      ['arrived', () => markArrivedAtRestaurant(token, orderLifeB, riderLifecycle.id)],
      ['pickup', () => verifyPickupOtp(token, orderLifeB, riderLifecycle.id, '123456')],
      ['deliver', () => markOrderAsDeliveredRider(token, orderLifeB, riderLifecycle.id)],
      ['hand-back', () => verifyReturnHandbackOtp(token, orderLifeB, '123456')],
    ];

    for (const [label, attempt] of attempts) {
      _store.clear();
      const result = await attempt();
      expect(result.success, `${label} must be refused`).toBe(false);
      expect(await getOrder(orderLifeB), `${label} must not mutate B`).toEqual(before);
    }

    expect(before.rider_id).toBeNull();
    expect(before.order_status).toBe('preparing');
  }, 20000);

  it('7. stamps rider_locations with A and refuses the same rider on B', async () => {
    const aResult = await admin.rpc('record_rider_location', {
      p_restaurant_id: tenantA,
      p_rider_id: riderLocation.id,
      p_lat: 24.791,
      p_lng: 85.011,
      p_order_stamps: [],
    });
    expect(aResult.error).toBeNull();

    const { data: history, error } = await admin
      .from('rider_locations')
      .select('rider_id, restaurant_id, lat, lng')
      .eq('rider_id', riderLocation.id)
      .order('created_at', { ascending: false })
      .limit(1);
    expect(error).toBeNull();
    expect(history ?? []).toHaveLength(1);
    expect(history?.[0].restaurant_id).toBe(tenantA);
    expect(history?.[0].rider_id).toBe(riderLocation.id);
    expect(Number(history?.[0].lat)).toBeCloseTo(24.791, 4);
    expect(Number(history?.[0].lng)).toBeCloseTo(85.011, 4);

    const aRider = await admin
      .from('riders')
      .select('current_location')
      .eq('id', riderLocation.id)
      .single();
    expect(aRider.data?.current_location).toEqual({ lat: 24.791, lng: 85.011 });

    // The B membership is disconnected (seeded for settlement coverage), so the
    // RPC's active-membership precondition must still refuse it.
    const bResult = await admin.rpc('record_rider_location', {
      p_restaurant_id: tenantB,
      p_rider_id: riderLocation.id,
      p_lat: 24.792,
      p_lng: 85.012,
      p_order_stamps: [],
    });
    expect(bResult.error?.code).toBe('42501');
    expect(bResult.error?.message).toContain('no active membership');

    const { count } = await admin
      .from('rider_locations')
      .select('id', { count: 'exact', head: true })
      .eq('rider_id', riderLocation.id)
      .eq('restaurant_id', tenantB);
    expect(count ?? -1).toBe(0);
  }, 20000);

  it('8. join_batch rejects an A+B pair and succeeds for A+A with the tenant stamped', async () => {
    const failedBatchId = randomUUID();
    const aPlusB = await admin.rpc('join_batch', {
      p_restaurant_id: tenantA,
      p_batch_id: failedBatchId,
      p_order_a_id: orderBatchA1,
      p_order_b_id: orderBatchB,
      p_rider_id: riderBatch.id,
      p_rider_phone: riderBatch.phone,
      p_stop_order: [{ orderId: orderBatchA1 }, { orderId: orderBatchB }],
      p_earning_a: 20,
      p_earning_b: 30,
      p_trip_km: 3,
      p_batched_eta_min_stop2: 10,
      p_solo_eta_min_stop2: 10,
      p_promise_min_stop2: 20,
      p_trip_dead_miles: 0,
      p_created_by: `${tag}-test`,
    });
    expect(aPlusB.error).not.toBeNull();
    expect(aPlusB.error?.message).toContain('order B');
    expect(aPlusB.error?.message).toContain('not found in tenant');

    expect((await getOrder(orderBatchA1)).batch_id).toBeNull();
    const beforeB = await getOrder(orderBatchB);
    expect(beforeB.batch_id).toBeNull();
    expect(beforeB.rider_id).toBeNull();
    expect(beforeB.order_status).toBe('ready');
    expect(beforeB.rider_earning).toBeNull();
    const { data: failedBatch } = await admin
      .from('batches')
      .select('id')
      .eq('id', failedBatchId);
    expect(failedBatch ?? []).toHaveLength(0);

    const batchId = randomUUID();
    const aPlusA = await admin.rpc('join_batch', {
      p_restaurant_id: tenantA,
      p_batch_id: batchId,
      p_order_a_id: orderBatchA1,
      p_order_b_id: orderBatchA2,
      p_rider_id: riderBatch.id,
      p_rider_phone: riderBatch.phone,
      p_stop_order: [{ orderId: orderBatchA1 }, { orderId: orderBatchA2 }],
      p_earning_a: 20,
      p_earning_b: 30,
      p_trip_km: 3,
      p_batched_eta_min_stop2: 10,
      p_solo_eta_min_stop2: 10,
      p_promise_min_stop2: 20,
      p_trip_dead_miles: 0,
      p_created_by: `${tag}-test`,
    });
    expect(aPlusA.error).toBeNull();

    const { data: batchRow, error: batchError } = await admin
      .from('batches')
      .select('restaurant_id, rider_id')
      .eq('id', batchId)
      .single();
    expect(batchError).toBeNull();
    expect(batchRow?.restaurant_id).toBe(tenantA);
    expect(batchRow?.rider_id).toBe(riderBatch.id);

    const first = await getOrder(orderBatchA1);
    const second = await getOrder(orderBatchA2);
    expect(first.batch_id).toBe(batchId);
    expect(first.batch_index).toBe(1);
    expect(second.batch_id).toBe(batchId);
    expect(second.batch_index).toBe(2);
    expect(second.rider_id).toBe(riderBatch.id);
    expect(await getOrder(orderBatchB)).toEqual(beforeB);
  }, 20000);

  it("9. settlement excludes B's delivered order, settles both tenants, and refuses non-members", async () => {
    const settleOrderA = await getOrder(orderSettleA);
    const settleOrderB = await getOrder(orderSettleB);
    expect(settleOrderA.rider_id).toBe(riderSettle.id);
    expect(settleOrderA.order_status).toBe('delivered');
    expect(settleOrderA.rider_earning).toBe(40);
    expect(settleOrderB.rider_id).toBe(riderSettle.id);
    expect(settleOrderB.order_status).toBe('delivered');
    expect(settleOrderB.rider_earning).toBe(60);

    const aSettle = await admin.rpc('settle_rider_week', {
      p_restaurant_id: tenantA,
      p_rider_id: riderSettle.id,
      p_week_start: WEEK_START,
      p_week_end: WEEK_END,
      p_total_deliveries: null,
      p_total_earnings: null,
      p_total_bonus: 0,
      p_total_amount: null,
      p_notes: `${tag} A settle`,
    });
    expect(aSettle.error).toBeNull();

    const { data: aRows, error: aError } = await admin
      .from('rider_settlements')
      .select('restaurant_id, total_deliveries, total_earnings, total_amount')
      .eq('rider_id', riderSettle.id);
    expect(aError).toBeNull();
    expect(aRows ?? []).toHaveLength(1);
    expect(aRows?.[0].restaurant_id).toBe(tenantA);
    expect(Number(aRows?.[0].total_amount)).toBe(40);
    expect(Number(aRows?.[0].total_earnings)).toBe(40);
    expect(aRows?.[0].total_deliveries).toBe(1);

    const bSettle = await admin.rpc('settle_rider_week', {
      p_restaurant_id: tenantB,
      p_rider_id: riderSettle.id,
      p_week_start: WEEK_START,
      p_week_end: WEEK_END,
      p_total_deliveries: null,
      p_total_earnings: null,
      p_total_bonus: 0,
      p_total_amount: null,
      p_notes: `${tag} B settle`,
    });
    expect(bSettle.error).toBeNull();

    const { data: allRows } = await admin
      .from('rider_settlements')
      .select('restaurant_id, total_deliveries, total_earnings, total_amount')
      .eq('rider_id', riderSettle.id);
    expect(allRows ?? []).toHaveLength(2);
    const byTenant = new Map((allRows ?? []).map((row) => [row.restaurant_id, row]));
    expect(Number(byTenant.get(tenantA)?.total_amount)).toBe(40);
    expect(Number(byTenant.get(tenantB)?.total_amount)).toBe(60);
    expect(byTenant.get(tenantA)?.total_deliveries).toBe(1);
    expect(byTenant.get(tenantB)?.total_deliveries).toBe(1);

    const noMembership = await admin.rpc('settle_rider_week', {
      p_restaurant_id: tenantA,
      p_rider_id: riderNoMembership.id,
      p_week_start: WEEK_START,
      p_week_end: WEEK_END,
      p_total_deliveries: 0,
      p_total_earnings: 0,
      p_total_bonus: 0,
      p_total_amount: null,
      p_notes: `${tag} no membership`,
    });
    expect(noMembership.error?.code).toBe('42501');
    expect(noMembership.error?.message).toContain('rider has no membership in tenant');
  }, 20000);

  it('10. blocks mid-delivery disconnect, then revokes the pre-disconnect token after delivery', async () => {
    const before = await getMembership(riderDisconnect.id, tenantA);
    const token = await tenantToken(riderDisconnect, tenantA);
    expect((await verifyRiderToken(token)).success).toBe(true);

    const direct = await admin.rpc('disconnect_rider_membership', {
      p_restaurant_id: tenantA,
      p_rider_id: riderDisconnect.id,
    });
    expect(direct.error?.code).toBe('P0001');
    expect(direct.error?.message).toContain('rider_membership_has_active_orders');
    expect((await getMembership(riderDisconnect.id, tenantA)).status).toBe('active');

    ctx.slug = slugA;
    ctx.riderToken = token;
    const refused = await disconnectRiderFromRestaurant(riderDisconnect.id);
    expect(refused.success).toBe(false);
    expect(refused.error).toBe(
      'Rider has an in-flight order. Reassign or complete it before disconnecting.'
    );
    expect((await getMembership(riderDisconnect.id, tenantA)).status).toBe('active');

    const { error: deliverError } = await admin
      .from('orders')
      .update({ order_status: 'delivered', delivered_at: new Date().toISOString() })
      .eq('id', orderDisconnectA);
    expect(deliverError).toBeNull();

    const disconnected = await disconnectRiderFromRestaurant(riderDisconnect.id);
    expect(disconnected.success).toBe(true);

    const after = await getMembership(riderDisconnect.id, tenantA);
    expect(after.status).toBe('disconnected');
    expect(after.ended_at).not.toBeNull();
    expect(after.token_version).toBe(before.token_version + 1);

    const { data: riderRow } = await admin
      .from('riders')
      .select('token_version')
      .eq('id', riderDisconnect.id)
      .single();
    expect(riderRow?.token_version).toBe(riderDisconnect.token_version ?? 0);

    expect((await verifyRiderToken(token)).success).toBe(false);
  }, 20000);

  it("11. push fan-out targets only A's active members for A's order", async () => {
    pushSend.sendNotification.mockClear();
    await notifyRidersOfOrder(tenantA, orderPushA);
    expect(sentEndpoints()).toEqual([`https://push.test/${tag}/a1`]);

    pushSend.sendNotification.mockClear();
    await notifyRidersOfOrder(tenantB, orderOfferB);
    expect(sentEndpoints()).toEqual([`https://push.test/${tag}/b1`]);
  }, 20000);

  it('12. an identity-only token cannot accept A order and touches nothing', async () => {
    ctx.slug = slugA;
    const token = await identityToken(riderIdentity);
    expect((await verifyRiderToken(token)).success).toBe(true);

    const beforeA = await getOrder(orderIdentityA);
    const beforeB = await getOrder(orderAcceptB);
    const result = await acceptOrder(token, orderIdentityA, riderIdentity.id);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Session tenant does not match request tenant');

    expect(await getOrder(orderIdentityA)).toEqual(beforeA);
    expect(await getOrder(orderAcceptB)).toEqual(beforeB);
    expect(beforeA.rider_id).toBeNull();
    expect(beforeA.order_status).toBe('preparing');
  }, 20000);
});
