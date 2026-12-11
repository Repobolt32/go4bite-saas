// @vitest-environment node
/**
 * S2-04 — tenant-aware pickup code and dispatch (live).
 *
 * Runs only against a throwaway Supabase (SUPABASE_URL + service key); skipped
 * when no database is configured. Both tenants are provisioned and each has a
 * rider with an active membership, so a cross-tenant dispatch cannot pass by
 * accident.
 */
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { makeAdmin, tenantTag, provisionTenant, isDBConfigured } from '../tenancy/tenant-helpers';
import type { SupabaseClient } from '@supabase/supabase-js';
import { encryptPickupOtp, hashPickupOtp } from '@/lib/pickupOtp';

const TAG = `riderpickup${Date.now().toString(36)}`;
let riderSeq = 0;
let RIDER_A = '';
let RIDER_B = '';
let admin: SupabaseClient;
let tenantA = '';
let tenantB = '';
const created: string[] = [];
const batchIds: string[] = [];
const customerPhones: string[] = [];
const membershipIds: string[] = [];

async function seedRider(suffix: string) {
  const unique = `${TAG}${riderSeq++}`;
  const phone = `${unique}-${suffix}`;
  const { data, error } = await admin
    .from('riders')
    .insert({
      name: phone,
      phone,
      username: `${unique}_${suffix}`.toLowerCase(),
      password_hash: await bcrypt.hash('rider-pickup-test-pass', 10),
      is_active: true,
      is_online: true,
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed rider failed: ${error?.message}`);
  return data.id as string;
}

async function seedMembership(riderId: string, restaurantId: string) {
  const { data, error } = await admin
    .from('rider_memberships')
    .insert({ rider_id: riderId, restaurant_id: restaurantId, status: 'active' })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed membership failed: ${error?.message}`);
  membershipIds.push(data.id as string);
}

async function seedBatch(batchId: string, riderId: string) {
  const { error } = await admin.from('batches').insert({ id: batchId, rider_id: riderId });
  if (error) throw new Error(`seed batch failed: ${error.message}`);
  batchIds.push(batchId);
}

async function seedOrder(overrides: Record<string, unknown> = {}) {
  const phone = `9${(Date.now() + riderSeq++).toString().slice(-9)}`;
  customerPhones.push(phone);
  const { data, error } = await admin
    .from('orders')
    .insert({
      customer_name: TAG,
      customer_phone: phone,
      delivery_address: 'Rider pickup test',
      items: [],
      total_amount: 100,
      payment_method: 'cod',
      order_status: 'ready',
      restaurant_id: tenantA,
      rider_id: RIDER_A,
      rider_earning: 0,
      distance_km: 1,
      lat: 24.79,
      lng: 85.01,
      ...overrides,
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed order failed: ${error?.message}`);
  created.push(data.id as string);
  return data.id as string;
}

async function seedCode(orderId: string, code: string, restaurantId: string = tenantA) {
  const { error } = await admin.from('order_pickup_codes').insert({
    order_id: orderId,
    restaurant_id: restaurantId,
    code_hash: hashPickupOtp(code, orderId),
    code_enc: encryptPickupOtp(code),
  });
  if (error) throw new Error(`seed code failed: ${error.message}`);
}

async function cleanup() {
  if (created.length > 0) {
    await admin.from('order_pickup_codes').delete().in('order_id', created);
    await admin.from('orders').delete().in('id', created);
    created.length = 0;
  }
  if (batchIds.length > 0) {
    await admin.from('batches').delete().in('id', batchIds);
    batchIds.length = 0;
  }
  if (membershipIds.length > 0) {
    await admin.from('rider_memberships').delete().in('id', membershipIds);
    membershipIds.length = 0;
  }
  if (customerPhones.length > 0) {
    await admin.from('customers').delete().in('phone', customerPhones);
    customerPhones.length = 0;
  }
}

describe.skipIf(!isDBConfigured)('rider-entered pickup OTP (live, tenant-aware)', () => {
  beforeAll(async () => {
    process.env.PICKUP_OTP_SECRET = process.env.PICKUP_OTP_SECRET
      || 'test_pickup_otp_secret_32_bytes_long!';
    admin = makeAdmin();
    const tag = tenantTag();
    tenantA = await provisionTenant(admin, `zz-s204-a-${tag}`, `${tag} A`);
    tenantB = await provisionTenant(admin, `zz-s204-b-${tag}`, `${tag} B`);
  });

  beforeEach(async () => {
    RIDER_A = await seedRider('a');
    RIDER_B = await seedRider('b');
    await seedMembership(RIDER_A, tenantA);
    await seedMembership(RIDER_B, tenantB);
  });

  afterEach(async () => {
    await cleanup();
    const riderIds = [RIDER_A, RIDER_B].filter(Boolean);
    if (riderIds.length > 0) {
      await admin.from('riders').delete().in('id', riderIds);
    }
    RIDER_A = '';
    RIDER_B = '';
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', [tenantA, tenantB]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
  });

  it('dispatches and closes the code on the correct code', async () => {
    const orderId = await seedOrder();
    await seedCode(orderId, '123456');

    const { data, error } = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: hashPickupOtp('123456', orderId),
    });
    expect(error).toBeNull();
    expect(data).toEqual([{ order_id: orderId, dispatched: true }]);

    const { data: order } = await admin
      .from('orders')
      .select('order_status, pickup_otp_verified_at, manual_dispatch')
      .eq('id', orderId)
      .single();
    expect(order?.order_status).toBe('out_for_delivery');
    expect(order?.pickup_otp_verified_at).toBeTruthy();
    expect(order?.manual_dispatch).toBe(false);

    const { data: code } = await admin
      .from('order_pickup_codes')
      .select('closed_at, closed_reason, closed_by')
      .eq('order_id', orderId)
      .single();
    expect(code?.closed_at).toBeTruthy();
    expect(code?.closed_reason).toBe('dispatched');
    expect(code?.closed_by).toBe('rider');
  });

  it('refuses a wrong code hash and a code whose attempts are locked', async () => {
    const orderId = await seedOrder();
    await seedCode(orderId, '234567');

    const wrong = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: hashPickupOtp('999999', orderId),
    });
    expect(wrong.error).toBeNull();
    expect(wrong.data).toEqual([{ order_id: orderId, dispatched: false }]);

    const first = await admin.rpc('record_pickup_code_failure', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_max_attempts: 2,
      p_lockout_seconds: 120,
    });
    expect(first.error).toBeNull();
    expect(first.data?.[0]?.attempts).toBe(1);
    expect(first.data?.[0]?.locked_until).toBeNull();

    const second = await admin.rpc('record_pickup_code_failure', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_max_attempts: 2,
      p_lockout_seconds: 120,
    });
    expect(second.data?.[0]?.attempts).toBe(2);
    expect(second.data?.[0]?.locked_until).toBeTruthy();

    const locked = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: hashPickupOtp('234567', orderId),
    });
    expect(locked.error).toBeNull();
    expect(locked.data).toEqual([{ order_id: orderId, dispatched: false }]);

    const { data: order } = await admin
      .from('orders')
      .select('order_status')
      .eq('id', orderId)
      .single();
    expect(order?.order_status).toBe('ready');
  });

  it("refuses tenant A's rider dispatching tenant B's order", async () => {
    const orderB = await seedOrder({ restaurant_id: tenantB, rider_id: RIDER_B });
    await seedCode(orderB, '345678', tenantB);

    // Correct code and order, but the caller's tenant is wrong.
    const wrongTenant = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderB,
      p_rider_id: RIDER_B,
      p_code_hash: hashPickupOtp('345678', orderB),
    });
    expect(wrongTenant.error).toBeNull();
    expect(wrongTenant.data).toEqual([{ order_id: orderB, dispatched: false }]);

    // Correct tenant, but tenant A's rider has no membership there.
    const wrongRider = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantB,
      p_order_id: orderB,
      p_rider_id: RIDER_A,
      p_code_hash: hashPickupOtp('345678', orderB),
    });
    expect(wrongRider.error).toBeNull();
    expect(wrongRider.data).toEqual([{ order_id: orderB, dispatched: false }]);

    const { data: order } = await admin
      .from('orders')
      .select('order_status')
      .eq('id', orderB)
      .single();
    expect(order?.order_status).toBe('ready');
  });

  it('rejects a different rider, a non-ready order, and a closed code', async () => {
    const orderId = await seedOrder();
    await seedCode(orderId, '456789');

    const wrongRider = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_B,
      p_code_hash: hashPickupOtp('456789', orderId),
    });
    expect(wrongRider.data).toEqual([{ order_id: orderId, dispatched: false }]);

    await admin.from('orders').update({ order_status: 'preparing' }).eq('id', orderId);
    const preparing = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: hashPickupOtp('456789', orderId),
    });
    expect(preparing.data).toEqual([{ order_id: orderId, dispatched: false }]);

    await admin.from('orders').update({ order_status: 'ready' }).eq('id', orderId);
    await admin
      .from('order_pickup_codes')
      .update({ closed_at: new Date().toISOString(), closed_reason: 'cancelled', closed_by: 'owner' })
      .eq('order_id', orderId);
    const closed = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: hashPickupOtp('456789', orderId),
    });
    expect(closed.data).toEqual([{ order_id: orderId, dispatched: false }]);
  });

  it('dispatches a ready batch atomically and refuses a partially ready batch', async () => {
    const batchId = crypto.randomUUID();
    await seedBatch(batchId, RIDER_A);
    const firstId = await seedOrder({ batch_id: batchId });
    const secondId = await seedOrder({ batch_id: batchId });
    await seedCode(firstId, '567890');
    await seedCode(secondId, '678901');

    const { data } = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantA,
      p_order_id: firstId,
      p_rider_id: RIDER_A,
      p_code_hash: hashPickupOtp('567890', firstId),
    });
    expect(data).toEqual(
      expect.arrayContaining([
        { order_id: firstId, dispatched: true },
        { order_id: secondId, dispatched: true },
      ]),
    );

    const { data: batchOrders } = await admin
      .from('orders')
      .select('id, order_status')
      .eq('batch_id', batchId);
    expect(batchOrders?.every((row) => row.order_status === 'out_for_delivery')).toBe(true);

    const partialBatch = crypto.randomUUID();
    await seedBatch(partialBatch, RIDER_B);
    const thirdId = await seedOrder({ batch_id: partialBatch, rider_id: RIDER_B, restaurant_id: tenantB });
    const fourthId = await seedOrder({
      batch_id: partialBatch,
      rider_id: RIDER_B,
      restaurant_id: tenantB,
      order_status: 'preparing',
    });
    await seedCode(thirdId, '789012', tenantB);

    const partial = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantB,
      p_order_id: thirdId,
      p_rider_id: RIDER_B,
      p_code_hash: hashPickupOtp('789012', thirdId),
    });
    expect(partial.data).toEqual([{ order_id: thirdId, dispatched: false }]);

    const { data: partialOrders } = await admin
      .from('orders')
      .select('id, order_status')
      .in('id', [thirdId, fourthId]);
    expect(partialOrders?.every((row) => row.order_status !== 'out_for_delivery')).toBe(true);
  });

  it('is idempotent after the first dispatch', async () => {
    const orderId = await seedOrder();
    await seedCode(orderId, '890123');

    const first = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: hashPickupOtp('890123', orderId),
    });
    expect(first.data).toEqual([{ order_id: orderId, dispatched: true }]);

    const second = await admin.rpc('verify_pickup_code', {
      p_restaurant_id: tenantA,
      p_order_id: orderId,
      p_rider_id: RIDER_A,
      p_code_hash: hashPickupOtp('890123', orderId),
    });
    expect(second.error).toBeNull();
    expect(second.data).toEqual([{ order_id: orderId, dispatched: true }]);
  });

  it('manual owner dispatch is tenant-scoped, audited, closes the code, and retries idempotently', async () => {
    const orderId = await seedOrder({ rider_id: null });
    await seedCode(orderId, '901234');

    // A different tenant cannot dispatch this order.
    const wrongTenant = await admin.rpc('dispatch_pickup_order', {
      p_restaurant_id: tenantB,
      p_order_ids: [orderId],
      p_dispatched_by: 'owner',
    });
    expect(wrongTenant.error).toBeNull();
    expect(wrongTenant.data).toEqual([{ order_id: orderId, dispatched: false }]);

    const { data } = await admin.rpc('dispatch_pickup_order', {
      p_restaurant_id: tenantA,
      p_order_ids: [orderId],
      p_dispatched_by: 'owner',
    });
    expect(data).toEqual([{ order_id: orderId, dispatched: true }]);

    const { data: order } = await admin
      .from('orders')
      .select('order_status, pickup_otp_verified_at, manual_dispatch, manual_dispatch_by, manual_dispatch_note')
      .eq('id', orderId)
      .single();
    expect(order?.order_status).toBe('out_for_delivery');
    expect(order?.pickup_otp_verified_at).toBeTruthy();
    expect(order?.manual_dispatch).toBe(true);
    expect(order?.manual_dispatch_by).toBe('owner');
    expect(order?.manual_dispatch_note).toMatch(/owner dispatch/i);

    const { data: code } = await admin
      .from('order_pickup_codes')
      .select('closed_at, closed_reason, closed_by')
      .eq('order_id', orderId)
      .single();
    expect(code?.closed_at).toBeTruthy();
    expect(code?.closed_reason).toBe('dispatched');
    expect(code?.closed_by).toBe('owner');

    const retry = await admin.rpc('dispatch_pickup_order', {
      p_restaurant_id: tenantA,
      p_order_ids: [orderId],
      p_dispatched_by: 'owner',
    });
    expect(retry.error).toBeNull();
    expect(retry.data).toEqual([{ order_id: orderId, dispatched: true }]);
  });
});
