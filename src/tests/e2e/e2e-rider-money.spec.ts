import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';

/**
 * Phase 4 rider money (manual_testing.md Part 2: C-RIDER-03/04).
 * settle_rider_week delta semantics: the rider counter moves by the
 * DIFFERENCE against the stored ledger row, never by the full amount,
 * and same-day re-settlement is a no-op.
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TIMESTAMP = Date.now().toString().slice(-6);
const TEST_PREFIX = `E2E_MONEY_${TIMESTAMP}`;
const TEST_RIDER_PHONE = `9997${TIMESTAMP}`;
const WEEK_START = '2026-11-16';
const WEEK_END = '2026-11-22';

let riderId: string;
let orderId: string;
let restaurantId: string;

async function settle(totalAmount: number, deliveries = 2, earnings = totalAmount, bonus = 0) {
  return supabase.rpc('settle_rider_week', {
    p_restaurant_id: restaurantId,
    p_rider_id: riderId,
    p_week_start: WEEK_START,
    p_week_end: WEEK_END,
    p_total_deliveries: deliveries,
    p_total_earnings: earnings,
    p_total_bonus: bonus,
    p_total_amount: totalAmount,
    p_notes: `${TEST_PREFIX} settlement`,
  });
}

async function readState() {
  const [rider, settlement] = await Promise.all([
    supabase.from('riders').select('total_settled').eq('id', riderId).single(),
    supabase
      .from('rider_settlements')
      .select('total_amount')
      .eq('restaurant_id', restaurantId)
      .eq('rider_id', riderId)
      .eq('week_start', WEEK_START)
      .maybeSingle(),
  ]);
  return {
    totalSettled: Number(rider.data?.total_settled ?? 0),
    ledgerAmount: settlement.data?.total_amount == null ? null : Number(settlement.data.total_amount),
  };
}

test.describe.serial('e2e rider money (settlement ledger)', () => {
  test.beforeAll(async () => {
    const { data: existingRiders } = await supabase
      .from('riders')
      .select('id')
      .ilike('phone', '9997%');
    for (const r of existingRiders ?? []) {
      await supabase.from('rider_settlements').delete().eq('rider_id', r.id);
      await supabase.from('riders').delete().eq('id', r.id);
    }

    const hashedPassword = await bcrypt.hash('testpass', 10);
    const { data: rider, error } = await supabase
      .from('riders')
      .insert({
        name: `${TEST_PREFIX}_Rider`,
        phone: TEST_RIDER_PHONE,
        username: `${TEST_PREFIX}_user`,
        password_hash: hashedPassword,
        is_active: true,
        is_online: false,
        total_settled: 0,
      })
      .select('id')
      .single();
    if (error || !rider) throw new Error(`Failed to create rider: ${error?.message}`);
    riderId = rider.id;

    const { data: tenantId, error: tenantError } = await supabase.rpc('provision_tenant', {
      p_slug: `e2e-money-${TIMESTAMP}`,
      p_name: TEST_PREFIX,
    });
    if (tenantError || !tenantId) throw new Error(`Failed to create tenant: ${tenantError?.message}`);
    restaurantId = tenantId as string;

    const { data: order, error: orderErr } = await supabase
      .from('orders')
      .insert({
        restaurant_id: restaurantId,
        customer_name: `${TEST_PREFIX}_C`,
        customer_phone: '9000000002',
        delivery_address: '5 Ledger Lane, Test City',
        items: [{ id: 'm1', name: 'Dish', price: 200, quantity: 1 }],
        total_amount: 240,
        delivery_fee: 40,
        discount_amount: 0,
        payment_method: 'cod',
        payment_status: 'paid',
        order_status: 'delivered',
        rider_id: riderId,
        rider_earning: 41,
        distance_km: 2,
        lat: 24.7975,
        lng: 85.01,
        delivered_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      })
      .select('id')
      .single();
    if (orderErr || !order) throw new Error(`Failed to seed order: ${orderErr?.message}`);
    orderId = order.id;
  });

  test.afterAll(async () => {
    if (riderId) {
      await supabase.from('rider_settlements').delete().eq('rider_id', riderId);
      await supabase.from('order_items').delete().eq('order_id', orderId);
      await supabase.from('orders').delete().eq('id', orderId);
      await supabase.from('riders').delete().eq('id', riderId);
    }
    if (restaurantId) await supabase.from('restaurants').delete().eq('id', restaurantId);
  });

  test('C-RIDER-03 first settlement stores the amount and moves the counter', async () => {
    const { error } = await settle(82, 2, 82);
    expect(error, error?.message).toBeNull();

    const state = await readState();
    expect(state.ledgerAmount).toBe(82);
    expect(state.totalSettled).toBe(82);
  });

  test('C-RIDER-04 re-settling the same amount is a no-op', async () => {
    const { error } = await settle(82, 2, 82);
    expect(error, error?.message).toBeNull();

    const state = await readState();
    expect(state.ledgerAmount).toBe(82);
    expect(state.totalSettled).toBe(82);
  });

  test('C-RIDER-04b settled counter moves by the delta only', async () => {
    const { error } = await settle(100, 2, 100);
    expect(error, error?.message).toBeNull();

    const state = await readState();
    expect(state.ledgerAmount).toBe(100);
    expect(state.totalSettled).toBe(100);
  });

  test('C-RIDER-04c concurrent settlements stay consistent (no double count)', async () => {
    const [a, b] = await Promise.all([settle(82, 2, 82), settle(100, 2, 100)]);
    expect(a.error, a.error?.message).toBeNull();
    expect(b.error, b.error?.message).toBeNull();

    const state = await readState();
    expect([82, 100]).toContain(state.ledgerAmount);
    expect(state.totalSettled).toBe(state.ledgerAmount);
  });
});
