// @vitest-environment node
/**
 * S2-05 — tenant-aware delivery and pay-once (live).
 *
 * Runs only against a throwaway Supabase (SUPABASE_URL + service key); skipped
 * when no database is configured. Both tenants are provisioned with one rider
 * and one active membership each, so a cross-tenant delivery cannot pass by
 * accident. Assertions read the order row, the rider aggregate totals, and the
 * audited override columns — not just RPC return values.
 */
import bcrypt from 'bcryptjs';
import { createHmac } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { makeAdmin, tenantTag, provisionTenant, isDBConfigured } from './tenant-helpers';

const TAG = `riderdeliver${Date.now().toString(36)}`;
const DELIVERY_SECRET = 's205-delivery-code-secret-32-bytes';
const FEE_A = 45;

let riderSeq = 0;
let RIDER_A = '';
let RIDER_B = '';
let admin: SupabaseClient;
let tenantA = '';
let tenantB = '';

const orderIds: string[] = [];
const batchIds: string[] = [];
const customerPhones: string[] = [];
const membershipIds: string[] = [];
const riderIds: string[] = [];

function deliveryHash(code: string, orderId: string): string {
  return createHmac('sha256', DELIVERY_SECRET)
    .update(`delivery-code:v1:${orderId}:${code.trim()}`)
    .digest('hex');
}

async function seedRider(suffix: string): Promise<string> {
  const unique = `${TAG}${riderSeq++}`;
  const phone = `${unique}-${suffix}`;
  const { data, error } = await admin
    .from('riders')
    .insert({
      name: phone,
      phone,
      username: `${unique}_${suffix}`.toLowerCase(),
      password_hash: await bcrypt.hash('rider-delivery-test-pass', 10),
      is_active: true,
      is_online: true,
      total_deliveries: 0,
      total_earnings: 0,
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed rider failed: ${error?.message}`);
  riderIds.push(data.id as string);
  return data.id as string;
}

async function seedMembership(riderId: string, restaurantId: string): Promise<void> {
  const { data, error } = await admin
    .from('rider_memberships')
    .insert({ rider_id: riderId, restaurant_id: restaurantId, status: 'active' })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed membership failed: ${error?.message}`);
  membershipIds.push(data.id as string);
}

async function seedDeliveryOrder(overrides: Record<string, unknown> = {}) {
  const phone = `9${(Date.now() + riderSeq++).toString().slice(-9)}`;
  customerPhones.push(phone);
  const { data, error } = await admin
    .from('orders')
    .insert({
      customer_name: TAG,
      customer_phone: phone,
      delivery_address: 'S2-05 delivery test',
      items: [],
      total_amount: 100,
      delivery_fee: FEE_A,
      payment_method: 'cod',
      payment_status: 'pending',
      order_status: 'out_for_delivery',
      pickup_otp_verified_at: new Date().toISOString(),
      restaurant_id: tenantA,
      rider_id: RIDER_A,
      rider_earning: FEE_A,
      distance_km: 2,
      lat: 24.79,
      lng: 85.01,
      delivery_code_required: false,
      ...overrides,
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed delivery order failed: ${error?.message}`);
  const id = data.id as string;
  orderIds.push(id);
  return id;
}

async function riderTotals(riderId: string) {
  const { data, error } = await admin
    .from('riders')
    .select('total_deliveries, total_earnings')
    .eq('id', riderId)
    .single();
  if (error || !data) throw new Error(`read rider totals failed: ${error?.message}`);
  return {
    deliveries: Number(data.total_deliveries),
    earnings: Number(data.total_earnings),
  };
}

async function readOrder(id: string) {
  const { data, error } = await admin
    .from('orders')
    .select('order_status, rider_earning, delivered_at, delivery_override_at, delivery_override_reason, delivery_override_by')
    .eq('id', id)
    .single();
  if (error || !data) throw new Error(`read order failed: ${error?.message}`);
  return data;
}

async function cleanup() {
  if (orderIds.length > 0) {
    await admin.from('orders').delete().in('id', orderIds);
    orderIds.length = 0;
  }
  if (batchIds.length > 0) {
    await admin.from('batches').delete().in('id', batchIds);
    batchIds.length = 0;
  }
  if (membershipIds.length > 0) {
    await admin.from('rider_memberships').delete().in('id', membershipIds);
    membershipIds.length = 0;
  }
  if (riderIds.length > 0) {
    await admin.from('riders').delete().in('id', riderIds);
    riderIds.length = 0;
  }
  if (customerPhones.length > 0) {
    await admin.from('customers').delete().in('phone', customerPhones);
    customerPhones.length = 0;
  }
}

describe.skipIf(!isDBConfigured)('tenant-aware delivery and pay-once (live)', () => {
  beforeAll(async () => {
    process.env.DELIVERY_CODE_SECRET = process.env.DELIVERY_CODE_SECRET || DELIVERY_SECRET;
    admin = makeAdmin();
    const tag = tenantTag();
    tenantA = await provisionTenant(admin, `zz-s205-a-${tag}`, `${tag} A`);
    tenantB = await provisionTenant(admin, `zz-s205-b-${tag}`, `${tag} B`);
  });

  beforeEach(async () => {
    RIDER_A = await seedRider('a');
    RIDER_B = await seedRider('b');
    await seedMembership(RIDER_A, tenantA);
    await seedMembership(RIDER_B, tenantB);
  });

  afterEach(async () => {
    await cleanup();
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', [tenantA, tenantB]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
  });

  it('credits the frozen rider earning exactly once', async () => {
    // #148: the placement-frozen earning deliberately differs from the
    // customer delivery fee; deliver_order must credit the frozen earning.
    const frozenEarning = FEE_A + 54;
    const orderId = await seedDeliveryOrder({
      rider_base_pay: frozenEarning,
      rider_earning: frozenEarning,
    });
    const before = await riderTotals(RIDER_A);

    const first = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
    });
    expect(first.error).toBeNull();

    const delivered = await readOrder(orderId);
    expect(delivered.order_status).toBe('delivered');
    expect(delivered.delivered_at).toBeTruthy();
    expect(Number(delivered.rider_earning)).toBe(frozenEarning);

    const afterFirst = await riderTotals(RIDER_A);
    expect(afterFirst.deliveries).toBe(before.deliveries + 1);
    expect(afterFirst.earnings).toBe(before.earnings + frozenEarning);

    // A retry is inert: no second credit, no second transition.
    const retry = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
    });
    expect(retry.error).not.toBeNull();
    expect(await riderTotals(RIDER_A)).toEqual(afterFirst);
  });

  it('refuses a cross-tenant delivery and a delivery by another tenant rider', async () => {
    const orderId = await seedDeliveryOrder();

    // Correct order and rider, wrong tenant supplied.
    const wrongTenant = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantB,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
    });
    expect(wrongTenant.error).not.toBeNull();

    // Correct tenant, but tenant A's order belongs to rider A; rider B is not
    // an active member at A either.
    const wrongRider = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_B,
    });
    expect(wrongRider.error).not.toBeNull();

    expect((await readOrder(orderId)).order_status).toBe('out_for_delivery');
  });

  it('refuses a delivery that is not out_for_delivery', async () => {
    const orderId = await seedDeliveryOrder({
      order_status: 'ready',
      pickup_otp_verified_at: null,
    });

    const res = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
    });
    expect(res.error).not.toBeNull();
    expect((await readOrder(orderId)).order_status).toBe('ready');
  });

  it('verifies the delivery code with tenant-scoped attempts and lockout', async () => {
    const code = '246810';
    const orderId = await seedDeliveryOrder({
      delivery_code_required: true,
      delivery_code_hash: deliveryHash(code, placeholderOrderId()),
      delivery_code_encrypted: 'v1.test.test.test',
    });
    // The hash binds to the real order id, so rewrite it now that it exists.
    await admin
      .from('orders')
      .update({ delivery_code_hash: deliveryHash(code, orderId) })
      .eq('id', orderId);

    // A different tenant does not even see the row: no attempt is consumed.
    const wrongTenant = await admin.rpc('verify_delivery_code', {
      p_restaurant_id: tenantB,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: deliveryHash(code, orderId),
    });
    expect(wrongTenant.error).toBeNull();
    expect(wrongTenant.data?.[0]?.status).toBe('not_available');

    const { data: untouched } = await admin
      .from('orders')
      .select('delivery_code_attempts')
      .eq('id', orderId)
      .single();
    expect(untouched?.delivery_code_attempts).toBe(0);

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const bad = await admin.rpc('verify_delivery_code', {
        p_restaurant_id: tenantA,
        p_order_id: orderId,
        p_rider_id: RIDER_A,
        p_code_hash: deliveryHash('999999', orderId),
      });
      expect(bad.error).toBeNull();
      expect(bad.data?.[0]).toMatchObject({
        status: 'invalid',
        attempts_remaining: 5 - attempt,
      });
    }

    const locked = await admin.rpc('verify_delivery_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: deliveryHash('999999', orderId),
    });
    expect(locked.data?.[0]?.status).toBe('locked');

    // The correct code is refused while locked.
    const whileLocked = await admin.rpc('verify_delivery_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: deliveryHash(code, orderId),
    });
    expect(whileLocked.data?.[0]?.status).toBe('locked');

    await admin
      .from('orders')
      .update({ delivery_code_locked_until: new Date(Date.now() - 60_000).toISOString() })
      .eq('id', orderId);

    const ok = await admin.rpc('verify_delivery_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: deliveryHash(code, orderId),
    });
    expect(ok.error).toBeNull();
    expect(ok.data?.[0]?.status).toBe('ok');

    const delivered = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
    });
    expect(delivered.error).toBeNull();
    expect((await readOrder(orderId)).order_status).toBe('delivered');
  });

  it('records an audited owner override and refuses an override without an actor', async () => {
    const noActorOrder = await seedDeliveryOrder({
      delivery_code_required: true,
      delivery_code_hash: deliveryHash('135790', placeholderOrderId()),
      delivery_code_encrypted: 'v1.test.test.test',
    });
    await admin
      .from('orders')
      .update({ delivery_code_hash: deliveryHash('135790', noActorOrder) })
      .eq('id', noActorOrder);

    const noActor = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: noActorOrder,
      p_rider_id: RIDER_A,
      p_override_reason: 'Customer phone off at gate',
    });
    expect(noActor.error).not.toBeNull();
    expect((await readOrder(noActorOrder)).order_status).toBe('out_for_delivery');

    const overridden = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: noActorOrder,
      p_rider_id: RIDER_A,
      p_override_reason: 'Customer phone off at gate',
      p_override_by: 'owner',
    });
    expect(overridden.error).toBeNull();

    const row = await readOrder(noActorOrder);
    expect(row.order_status).toBe('delivered');
    expect(row.delivery_override_at).toBeTruthy();
    expect(row.delivery_override_reason).toBe('Customer phone off at gate');
    expect(row.delivery_override_by).toBe('owner');
  });

  it('enforces batch stop order and pays each stop its frozen rider earning', async () => {
    const batchId = crypto.randomUUID();
    const { error: batchError } = await admin
      .from('batches')
      .insert({ id: batchId, rider_id: RIDER_A });
    if (batchError) throw new Error(`seed batch failed: ${batchError.message}`);
    batchIds.push(batchId);

    // #148: each stop's placement-frozen earning differs from its delivery fee
    // (30 and 55); deliver_order must pay the frozen earning per stop.
    const firstEarning = 36;
    const secondEarning = 42;
    const firstId = await seedDeliveryOrder({
      batch_id: batchId,
      batch_index: 1,
      delivery_fee: 30,
      rider_base_pay: firstEarning,
      rider_earning: firstEarning,
    });
    const secondId = await seedDeliveryOrder({
      batch_id: batchId,
      batch_index: 2,
      delivery_fee: 55,
      rider_base_pay: secondEarning,
      rider_earning: secondEarning,
    });

    const outOfOrder = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: secondId,
      p_rider_id: RIDER_A,
    });
    expect(outOfOrder.error).not.toBeNull();
    expect((await readOrder(secondId)).order_status).toBe('out_for_delivery');

    const first = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: firstId,
      p_rider_id: RIDER_A,
    });
    expect(first.error).toBeNull();
    expect(Number((await readOrder(firstId)).rider_earning)).toBe(firstEarning);

    const second = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: secondId,
      p_rider_id: RIDER_A,
    });
    expect(second.error).toBeNull();
    expect(Number((await readOrder(secondId)).rider_earning)).toBe(secondEarning);

    // Each stop paid its own frozen earning; no trip discount.
    const totals = await riderTotals(RIDER_A);
    expect(totals.deliveries).toBe(2);
    expect(totals.earnings).toBe(firstEarning + secondEarning);
  });
});

// A stable placeholder id used only to satisfy the NOT NULL hash check before
// the real order id is known; the hash is rewritten immediately afterwards.
function placeholderOrderId(): string {
  return '00000000-0000-4000-8000-000000000000';
}
