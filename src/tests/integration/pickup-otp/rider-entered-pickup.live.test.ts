import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { encryptPickupOtp, hashPickupOtp } from '@/lib/pickupOtp';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const isDBConfigured =
  supabaseUrl !== '' &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder';

const TAG = `riderpickup${Date.now().toString(36)}`;
let riderSeq = 0;
let RIDER_A = '';
let RIDER_B = '';
const created: string[] = [];
const batchIds: string[] = [];
const customerPhones: string[] = [];

async function seedRider(suffix: string) {
  const unique = `${TAG}${riderSeq++}`;
  const phone = `${unique}-${suffix}`;
  const { data, error } = await supabase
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

async function seedBatch(batchId: string, riderId: string) {
  const { error } = await supabase.from('batches').insert({ id: batchId, rider_id: riderId });
  if (error) throw new Error(`seed batch failed: ${error.message}`);
  batchIds.push(batchId);
}

async function seedOrder(overrides: Record<string, unknown> = {}) {
  const phone = `9${(Date.now() + riderSeq++).toString().slice(-9)}`;
  customerPhones.push(phone);
  const { data, error } = await supabase
    .from('orders')
    .insert({
      customer_name: TAG,
      customer_phone: phone,
      delivery_address: 'Rider pickup test',
      items: [],
      total_amount: 100,
      payment_method: 'cod',
      order_status: 'ready',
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

async function seedCode(orderId: string, code: string) {
  const { error } = await supabase.from('order_pickup_codes').insert({
    order_id: orderId,
    restaurant_id: null,
    code_hash: hashPickupOtp(code, orderId),
    code_enc: encryptPickupOtp(code),
  });
  if (error) throw new Error(`seed code failed: ${error.message}`);
}

async function cleanup() {
  if (created.length > 0) {
    await supabase.from('order_pickup_codes').delete().in('order_id', created);
    await supabase.from('orders').delete().in('id', created);
    created.length = 0;
  }
  if (batchIds.length > 0) {
    await supabase.from('batches').delete().in('id', batchIds);
    batchIds.length = 0;
  }
  if (customerPhones.length > 0) {
    await supabase.from('customers').delete().in('phone', customerPhones);
    customerPhones.length = 0;
  }
}

describe.skipIf(!isDBConfigured)('rider-entered pickup OTP (live)', () => {
  beforeAll(() => {
    process.env.PICKUP_OTP_SECRET = process.env.PICKUP_OTP_SECRET
      || 'test_pickup_otp_secret_32_bytes_long!';
  });

  beforeEach(async () => {
    RIDER_A = await seedRider('a');
    RIDER_B = await seedRider('b');
  });

  afterEach(async () => {
    await cleanup();
    const riderIds = [RIDER_A, RIDER_B].filter(Boolean);
    if (riderIds.length > 0) {
      await supabase.from('riders').delete().in('id', riderIds);
    }
    RIDER_A = '';
    RIDER_B = '';
  });

  it('dispatches and closes the code on the correct code', async () => {
    const orderId = await seedOrder();
    await seedCode(orderId, '123456');

    const { data, error } = await supabase.rpc('verify_pickup_code', {
      p_order_id: orderId,
      p_rider_id: RIDER_A,
    });
    expect(error).toBeNull();
    expect(data).toEqual([{ order_id: orderId, dispatched: true }]);

    const { data: order } = await supabase
      .from('orders')
      .select('order_status, pickup_otp_verified_at, manual_dispatch')
      .eq('id', orderId)
      .single();
    expect(order?.order_status).toBe('out_for_delivery');
    expect(order?.pickup_otp_verified_at).toBeTruthy();
    expect(order?.manual_dispatch).toBe(false);

    const { data: code } = await supabase
      .from('order_pickup_codes')
      .select('closed_at, closed_reason, closed_by')
      .eq('order_id', orderId)
      .single();
    expect(code?.closed_at).toBeTruthy();
    expect(code?.closed_reason).toBe('dispatched');
    expect(code?.closed_by).toBe('rider');
  });

  it('increments attempts, locks after the cap, and refuses dispatch while locked', async () => {
    const orderId = await seedOrder();
    await seedCode(orderId, '234567');

    const first = await supabase.rpc('record_pickup_code_failure', {
      p_order_id: orderId,
      p_max_attempts: 2,
      p_lockout_seconds: 120,
    });
    expect(first.error).toBeNull();
    expect(first.data?.[0]?.attempts).toBe(1);
    expect(first.data?.[0]?.locked_until).toBeNull();

    const second = await supabase.rpc('record_pickup_code_failure', {
      p_order_id: orderId,
      p_max_attempts: 2,
      p_lockout_seconds: 120,
    });
    expect(second.data?.[0]?.attempts).toBe(2);
    expect(second.data?.[0]?.locked_until).toBeTruthy();

    const locked = await supabase.rpc('verify_pickup_code', {
      p_order_id: orderId,
      p_rider_id: RIDER_A,
    });
    expect(locked.error).toBeNull();
    expect(locked.data).toEqual([{ order_id: orderId, dispatched: false }]);

    const { data: order } = await supabase
      .from('orders')
      .select('order_status')
      .eq('id', orderId)
      .single();
    expect(order?.order_status).toBe('ready');
  });

  it('rejects a different rider, a non-ready order, and a closed code', async () => {
    const orderId = await seedOrder();
    await seedCode(orderId, '345678');

    const wrongRider = await supabase.rpc('verify_pickup_code', {
      p_order_id: orderId,
      p_rider_id: RIDER_B,
    });
    expect(wrongRider.data).toEqual([{ order_id: orderId, dispatched: false }]);

    await supabase.from('orders').update({ order_status: 'preparing' }).eq('id', orderId);
    const preparing = await supabase.rpc('verify_pickup_code', {
      p_order_id: orderId,
      p_rider_id: RIDER_A,
    });
    expect(preparing.data).toEqual([{ order_id: orderId, dispatched: false }]);

    await supabase.from('orders').update({ order_status: 'ready' }).eq('id', orderId);
    await supabase
      .from('order_pickup_codes')
      .update({ closed_at: new Date().toISOString(), closed_reason: 'cancelled', closed_by: 'owner' })
      .eq('order_id', orderId);
    const closed = await supabase.rpc('verify_pickup_code', {
      p_order_id: orderId,
      p_rider_id: RIDER_A,
    });
    expect(closed.data).toEqual([{ order_id: orderId, dispatched: false }]);
  });

  it('dispatches a ready batch atomically and refuses a partially ready batch', async () => {
    const batchId = crypto.randomUUID();
    await seedBatch(batchId, RIDER_A);
    const firstId = await seedOrder({ batch_id: batchId });
    const secondId = await seedOrder({ batch_id: batchId });
    await seedCode(firstId, '456789');
    await seedCode(secondId, '567890');

    const { data } = await supabase.rpc('verify_pickup_code', {
      p_order_id: firstId,
      p_rider_id: RIDER_A,
    });
    expect(data).toEqual(
      expect.arrayContaining([
        { order_id: firstId, dispatched: true },
        { order_id: secondId, dispatched: true },
      ]),
    );

    const { data: batchOrders } = await supabase
      .from('orders')
      .select('id, order_status')
      .eq('batch_id', batchId);
    expect(batchOrders?.every((row) => row.order_status === 'out_for_delivery')).toBe(true);

    const partialBatch = crypto.randomUUID();
    await seedBatch(partialBatch, RIDER_B);
    const thirdId = await seedOrder({ batch_id: partialBatch, rider_id: RIDER_B });
    const fourthId = await seedOrder({
      batch_id: partialBatch,
      rider_id: RIDER_B,
      order_status: 'preparing',
    });
    await seedCode(thirdId, '678901');

    const partial = await supabase.rpc('verify_pickup_code', {
      p_order_id: thirdId,
      p_rider_id: RIDER_B,
    });
    expect(partial.data).toEqual([{ order_id: thirdId, dispatched: false }]);

    const { data: partialOrders } = await supabase
      .from('orders')
      .select('id, order_status')
      .in('id', [thirdId, fourthId]);
    expect(partialOrders?.every((row) => row.order_status !== 'out_for_delivery')).toBe(true);
  });

  it('is idempotent after the first dispatch', async () => {
    const orderId = await seedOrder();
    await seedCode(orderId, '789012');

    await supabase.rpc('verify_pickup_code', { p_order_id: orderId, p_rider_id: RIDER_A });
    const second = await supabase.rpc('verify_pickup_code', {
      p_order_id: orderId,
      p_rider_id: RIDER_A,
    });
    expect(second.error).toBeNull();
    expect(second.data).toEqual([{ order_id: orderId, dispatched: true }]);
  });
});
