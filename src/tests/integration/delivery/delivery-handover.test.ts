import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHmac, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';

const authMocks = vi.hoisted(() => ({
  verifyRiderToken: vi.fn(),
  verifyRiderSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

// S2-05: the owner action resolves the path tenant from the proxy header.
const tenantHeader = vi.hoisted(() => ({ slug: '' }));

vi.mock('@/lib/auth', () => ({
  verifyRiderToken: authMocks.verifyRiderToken,
  verifyRiderSession: authMocks.verifyRiderSession,
  verifyAdminSession: authMocks.verifyAdminSession,
  signRiderSession: vi.fn(),
  refreshRiderToken: vi.fn(),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

vi.mock('next/headers', () => ({
  headers: vi.fn(async () =>
    new Headers(tenantHeader.slug ? { 'x-go4bite-tenant': tenantHeader.slug } : {})),
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn(),
    set: vi.fn(),
    delete: vi.fn(),
  }),
}));

import { markOrderAsDeliveredRider } from '@/app/actions/riderActions.server';
import { ownerConfirmDelivery } from '@/app/actions/ownerActions';

/**
 * VC-4.1 (DB half): code binding in create_order_with_items, verify_delivery_code
 * attempt/lockout transitions, deliver_order handover gate, atomic owner override,
 * and single-credit invariant.
 *
 * Uses permissive real-DB fixtures (all rows exist and pickup is verified);
 * never relies on "not found" to pass.
 *
 * Irreversible integration test policy: all synthetic orders, order_items,
 * riders, and auto-upserted customers are deleted in afterAll by TAG/ids.
 */
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  '';
const isDBConfigured =
  Boolean(supabaseUrl) &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder';

const TAG = `VC41-${Date.now().toString(36)}`;
const TEST_SECRET = 'vc41-integration-secret-key-32bytes';

function testHash(code: string, orderId: string): string {
  return createHmac('sha256', TEST_SECRET)
    .update(`delivery-code:v1:${orderId}:${code.trim()}`)
    .digest('hex');
}

describe.skipIf(!isDBConfigured)('VC-4.1: delivery handover proof (DB)', () => {
  let admin: SupabaseClient;
  let anon: SupabaseClient;
  let riderId = '';
  let otherRiderId = '';
  let menuItem: { id: string; price: number } | null = null;
  let tenantId = '';
  const orderIds: string[] = [];
  const customerPhones: string[] = [];
  const membershipIds: string[] = [];
  let seq = 0;

  beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey);
    anon = createClient(supabaseUrl, anonKey || serviceKey);

    const { data: item, error: itemErr } = await admin
      .from('menu_items')
      .select('id, price, restaurant_id')
      .eq('is_available', true)
      .limit(1)
      .single();
    if (itemErr || !item) throw new Error(`seed menu_item: ${itemErr?.message}`);
    menuItem = { id: item.id as string, price: Number(item.price) };

    // S1-01: order creation takes the server tenant as p_restaurant_id.
    tenantId = (item.restaurant_id as string | null) ?? '';
    if (!tenantId) {
      const { data: tenant, error: tenantErr } = await admin
        .from('restaurants')
        .select('id')
        .limit(1)
        .single();
      if (tenantErr || !tenant) throw new Error(`seed tenant: ${tenantErr?.message}`);
      tenantId = tenant.id as string;
    }

    const hash = await bcrypt.hash('test123', 10);
    const seedOneRider = async (suffix: string) => {
      const { data, error } = await admin
        .from('riders')
        .insert({
          name: `${TAG}_${suffix}`,
          phone: `9993${Date.now().toString().slice(-4)}${suffix}`,
          username: `${TAG}_${suffix}`.toLowerCase(),
          password_hash: hash,
          is_active: true,
          is_online: true,
          total_deliveries: 0,
          total_earnings: 0,
        })
        .select('id')
        .single();
      if (error || !data) throw new Error(`seed rider ${suffix}: ${error?.message}`);
      return data.id as string;
    };

    riderId = await seedOneRider('1');
    otherRiderId = await seedOneRider('2');

    // S2-05: delivery asserts the rider's active membership at the tenant, and
    // the owner override resolves the slug the proxy would have set.
    for (const id of [riderId, otherRiderId]) {
      const { data, error } = await admin
        .from('rider_memberships')
        .insert({ rider_id: id, restaurant_id: tenantId, status: 'active' })
        .select('id')
        .single();
      if (error || !data) throw new Error(`seed membership: ${error?.message}`);
      membershipIds.push(data.id as string);
    }

    const { data: restaurant } = await admin
      .from('restaurants')
      .select('slug')
      .eq('id', tenantId)
      .single();
    tenantHeader.slug = (restaurant?.slug as string | null) ?? '';
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    const { data: tagOrders } = await admin
      .from('orders')
      .select('id')
      .ilike('customer_name', `${TAG}%`);
    const allOrderIds = Array.from(
      new Set([...orderIds, ...(tagOrders ?? []).map((r) => r.id as string)]),
    );
    if (allOrderIds.length > 0) {
      await admin.from('order_items').delete().in('order_id', allOrderIds);
      await admin.from('orders').delete().in('id', allOrderIds);
    }
    if (customerPhones.length > 0) {
      await admin.from('customers').delete().in('phone', customerPhones);
    }
    if (membershipIds.length > 0) {
      await admin.from('rider_memberships').delete().in('id', membershipIds);
    }
    const riderIds = [riderId, otherRiderId].filter(Boolean);
    if (riderIds.length > 0) {
      await admin.from('riders').delete().in('id', riderIds);
    }
    tenantHeader.slug = '';
  });

  function nextPhone(): string {
    seq += 1;
    const phone = `9899${String(Date.now()).slice(-4)}${String(seq).padStart(2, '0')}`;
    customerPhones.push(phone);
    return phone;
  }

  async function seedHandoverOrder(overrides: Record<string, unknown> = {}) {
    const id = randomUUID();
    const code = '246810';
    const hash = testHash(code, id);
    const { data, error } = await admin
      .from('orders')
      .insert({
        id,
        customer_name: `${TAG}_Cust_${++seq}`,
        customer_phone: nextPhone(),
        delivery_address: '41 Handover Lane, Test City',
        items: [{ id: menuItem!.id, name: 'Dish', price: menuItem!.price, quantity: 1 }],
        total_amount: menuItem!.price,
        delivery_fee: 45,
        discount_amount: 0,
        payment_method: 'cod',
        payment_status: 'pending',
        order_status: 'out_for_delivery',
        pickup_otp_verified_at: new Date().toISOString(),
        rider_id: riderId,
        rider_earning: 45,
        restaurant_id: tenantId,
        distance_km: 2,
        lat: 24.79,
        lng: 85.01,
        delivery_code_required: true,
        delivery_code_hash: hash,
        delivery_code_encrypted: 'v1.mockiv.mocktag.mockcipher',
        ...overrides,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`seedHandoverOrder: ${error?.message}`);
    orderIds.push(data.id as string);
    return { id: data.id as string, code, hash };
  }

  function buildOrderRpcArgs(overrides: Record<string, unknown> = {}) {
    const item = menuItem!;
    return {
      p_order: {
        customer_name: `${TAG}_RPC_${++seq}`,
        customer_phone: nextPhone(),
        delivery_address: '41 RPC Street, Test City',
        items: [{ id: item.id, name: 'Dish', price: item.price, quantity: 1 }],
        total_amount: item.price,
        tax_amount: 0,
        tax_rate: 0,
        payment_method: 'cod',
        payment_status: 'pending',
        order_status: 'confirmed',
        lat: 24.79,
        lng: 85.01,
        distance_km: 2,
        duration_seconds: 300,
        discount_amount: 0,
        delivery_fee: 0,
        applied_offers: null,
        idempotency_key: null,
        restaurant_id: null,
        ...overrides,
      },
      p_items: [
        {
          menu_item_id: item.id,
          price_at_order: item.price,
          quantity: 1,
        },
      ],
      p_restaurant_id: tenantId,
    };
  }

  it('create_order_with_items honors supplied id, stores delivery code fields, generates id when omitted, and keeps idempotency replay immutable', async () => {
    const suppliedId = randomUUID();
    const expectedHash = testHash('012345', suppliedId);
    const idempKey = `${TAG}-idemp-${Date.now()}`;

    const first = await admin.rpc(
      'create_order_with_items',
      buildOrderRpcArgs({
        id: suppliedId,
        idempotency_key: idempKey,
        delivery_code_required: true,
        delivery_code_hash: expectedHash,
        delivery_code_encrypted: 'v1.iv1.tag1.ct1',
      }),
    );
    expect(first.error).toBeNull();
    expect(first.data).toBe(suppliedId);
    orderIds.push(suppliedId);

    const { data: row1 } = await admin
      .from('orders')
      .select('id, delivery_code_required, delivery_code_hash, delivery_code_encrypted, delivery_code_attempts')
      .eq('id', suppliedId)
      .single();
    expect(row1).toEqual({
      id: suppliedId,
      delivery_code_required: true,
      delivery_code_hash: expectedHash,
      delivery_code_encrypted: 'v1.iv1.tag1.ct1',
      delivery_code_attempts: 0,
    });

    // Idempotency replay with a different id and code must return the original id and leave the original code untouched
    const replayId = randomUUID();
    const replay = await admin.rpc(
      'create_order_with_items',
      buildOrderRpcArgs({
        id: replayId,
        idempotency_key: idempKey,
        delivery_code_required: true,
        delivery_code_hash: testHash('999999', replayId),
        delivery_code_encrypted: 'v1.iv2.tag2.ct2',
      }),
    );
    expect(replay.error).toBeNull();
    expect(replay.data).toBe(suppliedId);

    const { data: rowAfterReplay } = await admin
      .from('orders')
      .select('delivery_code_hash, delivery_code_encrypted')
      .eq('id', suppliedId)
      .single();
    expect(rowAfterReplay?.delivery_code_hash).toBe(expectedHash);
    expect(rowAfterReplay?.delivery_code_encrypted).toBe('v1.iv1.tag1.ct1');

    // Call without an id generates one and defaults delivery_code_required=false
    const legacy = await admin.rpc('create_order_with_items', buildOrderRpcArgs());
    expect(legacy.error).toBeNull();
    expect(typeof legacy.data).toBe('string');
    const legacyId = legacy.data as string;
    orderIds.push(legacyId);

    const { data: legacyRow } = await admin
      .from('orders')
      .select('delivery_code_required, delivery_code_hash, delivery_code_encrypted')
      .eq('id', legacyId)
      .single();
    expect(legacyRow).toEqual({
      delivery_code_required: false,
      delivery_code_hash: null,
      delivery_code_encrypted: null,
    });
  });

  it('verify_delivery_code enforces 5 attempts, 15-minute lockout, recovery after expiry, and already_verified', async () => {
    const { id, code, hash } = await seedHandoverOrder();
    const wrongHash = testHash('999999', id);

    // Wrong rider / wrong status -> not_available without writing
    const wrongRider = await admin.rpc('verify_delivery_code', {
      p_restaurant_id: tenantId,
      p_order_id: id,
      p_rider_id: otherRiderId,
      p_code_hash: hash,
    });
    expect(wrongRider.error).toBeNull();
    expect(wrongRider.data?.[0]?.status).toBe('not_available');

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await admin.rpc('verify_delivery_code', {
        p_restaurant_id: tenantId,
        p_order_id: id,
        p_rider_id: riderId,
        p_code_hash: wrongHash,
      });
      expect(res.error).toBeNull();
      expect(res.data?.[0]).toMatchObject({
        status: 'invalid',
        attempts_remaining: 5 - attempt,
        locked_until: null,
      });
    }

    // 5th wrong attempt locks for ~15 minutes
    const fifth = await admin.rpc('verify_delivery_code', {
      p_restaurant_id: tenantId,
      p_order_id: id,
      p_rider_id: riderId,
      p_code_hash: wrongHash,
    });
    expect(fifth.error).toBeNull();
    expect(fifth.data?.[0]?.status).toBe('locked');
    expect(fifth.data?.[0]?.locked_until).toBeTruthy();

    // Correct hash while locked must still refuse and leave verified_at null
    const whileLocked = await admin.rpc('verify_delivery_code', {
      p_restaurant_id: tenantId,
      p_order_id: id,
      p_rider_id: riderId,
      p_code_hash: hash,
    });
    expect(whileLocked.error).toBeNull();
    expect(whileLocked.data?.[0]?.status).toBe('locked');

    const { data: lockedOrder } = await admin
      .from('orders')
      .select('delivery_code_verified_at')
      .eq('id', id)
      .single();
    expect(lockedOrder?.delivery_code_verified_at).toBeNull();

    // Simulate lockout expiry via SQL update into the past
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const { error: unlockErr } = await admin
      .from('orders')
      .update({ delivery_code_locked_until: pastIso })
      .eq('id', id);
    expect(unlockErr).toBeNull();

    // Uppercase hex from caller also matches normalized lowercase hash
    const ok = await admin.rpc('verify_delivery_code', {
      p_restaurant_id: tenantId,
      p_order_id: id,
      p_rider_id: riderId,
      p_code_hash: testHash(code, id).toUpperCase(),
    });
    expect(ok.error).toBeNull();
    expect(ok.data?.[0]?.status).toBe('ok');

    const { data: verifiedOrder } = await admin
      .from('orders')
      .select('delivery_code_verified_at, delivery_code_attempts, delivery_code_locked_until')
      .eq('id', id)
      .single();
    expect(verifiedOrder?.delivery_code_verified_at).toBeTruthy();
    expect(verifiedOrder?.delivery_code_attempts).toBe(0);
    expect(verifiedOrder?.delivery_code_locked_until).toBeNull();

    // Repeating after verified -> already_verified
    const repeat = await admin.rpc('verify_delivery_code', {
      p_restaurant_id: tenantId,
      p_order_id: id,
      p_rider_id: riderId,
      p_code_hash: wrongHash,
    });
    expect(repeat.error).toBeNull();
    expect(repeat.data?.[0]?.status).toBe('already_verified');
  });

  it('deliver_order refuses unverified code-required order, refuses blank overrides, allows valid override or verified code, and credits rider once', async () => {
    const { id: unverifiedId } = await seedHandoverOrder();

    const beforeRider = (
      await admin.from('riders').select('total_deliveries, total_earnings').eq('id', riderId).single()
    ).data!;

    // Tenant-scoped delivery on unverified required order must fail
    const ungated = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantId,
      p_order_id: unverifiedId,
      p_rider_id: riderId,
    });
    expect(ungated.error).not.toBeNull();
    expect(ungated.error?.message).toMatch(/Delivery code required/i);

    // An override with a null or whitespace reason must fail
    for (const badReason of [null, '', '   ', 'ab']) {
      const badOverride = await admin.rpc('deliver_order', {
        p_restaurant_id: tenantId,
        p_order_id: unverifiedId,
        p_rider_id: riderId,
        p_override_reason: badReason,
        p_override_by: 'owner',
      });
      expect(badOverride.error).not.toBeNull();
      expect(badOverride.error?.message).toMatch(/Delivery code required/i);
    }

    // Order must still be out_for_delivery and rider uncredited
    const afterFailedDeliver = (
      await admin.from('riders').select('total_deliveries, total_earnings').eq('id', riderId).single()
    ).data!;
    expect(afterFailedDeliver).toEqual(beforeRider);

    // A valid override reason + actor delivers and stamps the audit columns atomically
    const overridden = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantId,
      p_order_id: unverifiedId,
      p_rider_id: riderId,
      p_override_reason: '  Customer phone off at gate  ',
      p_override_by: 'owner',
    });
    expect(overridden.error).toBeNull();

    const { data: overriddenRow } = await admin
      .from('orders')
      .select('order_status, payment_status, delivered_at, rider_earning, delivery_override_at, delivery_override_reason, delivery_override_by')
      .eq('id', unverifiedId)
      .single();
    expect(overriddenRow).toMatchObject({
      order_status: 'delivered',
      payment_status: 'paid',
      delivery_override_reason: 'Customer phone off at gate',
      delivery_override_by: 'owner',
    });
    expect(overriddenRow?.delivered_at).toBeTruthy();
    expect(overriddenRow?.delivery_override_at).toBeTruthy();
    expect(Number(overriddenRow?.rider_earning)).toBe(45);

    const afterOne = (
      await admin.from('riders').select('total_deliveries, total_earnings').eq('id', riderId).single()
    ).data!;
    expect(Number(afterOne.total_deliveries)).toBe(Number(beforeRider.total_deliveries) + 1);
    expect(Number(afterOne.total_earnings)).toBe(Number(beforeRider.total_earnings) + 45);

    // Second deliver_order call must raise and not credit again
    const doubleCredit = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantId,
      p_order_id: unverifiedId,
      p_rider_id: riderId,
    });
    expect(doubleCredit.error).not.toBeNull();
    const afterSecond = (
      await admin.from('riders').select('total_deliveries, total_earnings').eq('id', riderId).single()
    ).data!;
    expect(afterSecond).toEqual(afterOne);

    // Legacy order (delivery_code_required=false) -> no code needed
    const { id: legacyId } = await seedHandoverOrder({
      delivery_code_required: false,
      delivery_code_hash: null,
      delivery_code_encrypted: null,
    });
    const legacyDeliver = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantId,
      p_order_id: legacyId,
      p_rider_id: riderId,
    });
    expect(legacyDeliver.error).toBeNull();

    // Verified code-required order -> no override needed
    const { id: verifiedId, hash: verifiedHash } = await seedHandoverOrder();
    const verifiedRes = await admin.rpc('verify_delivery_code', {
      p_restaurant_id: tenantId,
      p_order_id: verifiedId,
      p_rider_id: riderId,
      p_code_hash: verifiedHash,
    });
    expect(verifiedRes.data?.[0]?.status).toBe('ok');

    const verifiedDeliver = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantId,
      p_order_id: verifiedId,
      p_rider_id: riderId,
    });
    expect(verifiedDeliver.error).toBeNull();

    const afterThree = (
      await admin.from('riders').select('total_deliveries, total_earnings').eq('id', riderId).single()
    ).data!;
    expect(Number(afterThree.total_deliveries)).toBe(Number(beforeRider.total_deliveries) + 3);
    expect(Number(afterThree.total_earnings)).toBe(Number(beforeRider.total_earnings) + 135);
  });

  it('denies anon execution of verify_delivery_code and deliver_order', async () => {
    const canary = await anon.from('menu_items').select('id').limit(1);
    expect(canary.error).toBeNull();

    const denialPattern = /denied|not found|permission|unauthorized|forbidden|could not find/i;
    const resVerify = await anon.rpc('verify_delivery_code', {
      p_restaurant_id: tenantId,
      p_order_id: randomUUID(),
      p_rider_id: riderId,
      p_code_hash: 'deadbeef',
    });
    expect(resVerify.error).not.toBeNull();
    expect(`${resVerify.error?.message} ${resVerify.error?.details ?? ''}`).toMatch(denialPattern);

    const resDeliver = await anon.rpc('deliver_order', {
      p_restaurant_id: tenantId,
      p_order_id: randomUUID(),
      p_rider_id: riderId,
      p_override_reason: 'anon bypass',
      p_override_by: 'anon',
    });
    expect(resDeliver.error).not.toBeNull();
    expect(`${resDeliver.error?.message} ${resDeliver.error?.details ?? ''}`).toMatch(denialPattern);
  });

  it('VC-4.2 (integration): markOrderAsDeliveredRider + real RPC delivers with delivery_code_verified_at set, and ownerConfirmDelivery overrides atomically', async () => {
    const prevSecret = process.env.DELIVERY_CODE_SECRET;
    process.env.DELIVERY_CODE_SECRET = TEST_SECRET;
    try {
      await admin
        .from('riders')
        .update({
          current_location: { lat: 24.79, lng: 85.01 },
          location_updated_at: new Date().toISOString(),
        })
        .eq('id', riderId);

      authMocks.verifyAdminSession.mockResolvedValue({ success: false });
      authMocks.verifyRiderToken.mockResolvedValue({
        success: true,
        session: { id: riderId, name: `${TAG}_1`, phone: '9993000001' },
      });

      const { id: riderOrderId, code } = await seedHandoverOrder();
      const wrongRes = await markOrderAsDeliveredRider('tok', riderOrderId, riderId, '000000');
      expect(wrongRes.success).toBe(false);
      expect(wrongRes.error).toMatch(/4 attempts remaining/i);

      const okRes = await markOrderAsDeliveredRider('tok', riderOrderId, riderId, code);
      expect(okRes).toEqual({ success: true });

      const { data: deliveredRow } = await admin
        .from('orders')
        .select('order_status, delivery_code_verified_at')
        .eq('id', riderOrderId)
        .single();
      expect(deliveredRow?.order_status).toBe('delivered');
      expect(deliveredRow?.delivery_code_verified_at).toBeTruthy();

      // Owner override on an unverified code-required order settles atomically
      const { id: overrideOrderId } = await seedHandoverOrder();
      authMocks.verifyAdminSession.mockResolvedValueOnce({ success: true, session: {} });
      const overrideRes = await ownerConfirmDelivery(overrideOrderId, 'Customer unreachable at handover');
      expect(overrideRes).toEqual({ success: true });

      const { data: overriddenRow } = await admin
        .from('orders')
        .select('order_status, delivery_override_at, delivery_override_reason, delivery_override_by')
        .eq('id', overrideOrderId)
        .single();
      expect(overriddenRow?.order_status).toBe('delivered');
      expect(overriddenRow?.delivery_override_at).toBeTruthy();
      expect(overriddenRow?.delivery_override_reason).toBe('Customer unreachable at handover');
      expect(overriddenRow?.delivery_override_by).toBe('owner');
    } finally {
      if (prevSecret === undefined) delete process.env.DELIVERY_CODE_SECRET;
      else process.env.DELIVERY_CODE_SECRET = prevSecret;
    }
  });
});
