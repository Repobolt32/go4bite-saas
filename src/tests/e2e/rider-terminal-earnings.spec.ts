import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintRiderToken } from './authTokens';

/**
 * #155 Terminal earnings parity (live browser + DB):
 * the rider Terminal today/week earnings must include delivered legs plus
 * payable cancelled-after-pickup legs (stage 3, or owner UTF stage 2 with
 * utf_at), while delivery counts/distance remain delivered-only. Unpaid or
 * zero-earning cancellations and out-of-week orders are excluded, and a
 * return-leg row never adds pay (ADR-0003/0005).
 */
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TIMESTAMP = Date.now().toString().slice(-6);
const TEST_PREFIX = `E2E_STATS_${TIMESTAMP}`;
const TEST_RIDER_PHONE = `9994${TIMESTAMP}`;
const RIDER_NAME = `${TEST_PREFIX}_Rider`;

let tenantId = '';
let riderId = '';
const createdOrderIds: string[] = [];

test.setTimeout(180_000);

async function resolveTenantId(): Promise<string> {
  const legacyId = process.env.NEXT_PUBLIC_RESTO_ID?.trim();
  if (legacyId) {
    const { data } = await supabase
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyId)
      .maybeSingle();
    if (data?.id) return data.id as string;
  }
  const { data } = await supabase.from('restaurants').select('id').limit(1).maybeSingle();
  if (!data?.id) throw new Error('No restaurant tenant available for #155 e2e');
  return data.id as string;
}

async function seedOrder(overrides: Record<string, unknown>): Promise<string> {
  const nowIso = new Date().toISOString();
  const { data, error } = await supabase
    .from('orders')
    .insert({
      restaurant_id: tenantId,
      rider_id: riderId,
      customer_name: `${TEST_PREFIX}_C`,
      customer_phone: '9000000000',
      delivery_address: '1 Stats Lane, Test City',
      items: [{ id: 'i1', name: 'Stats Dish', price: 200, quantity: 1 }],
      total_amount: 240,
      delivery_fee: 40,
      discount_amount: 0,
      payment_method: 'cod',
      payment_status: 'pending',
      order_status: 'delivered',
      lat: 24.7975,
      lng: 85.01,
      created_at: nowIso,
      updated_at: nowIso,
      ...overrides,
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`Failed to seed #155 order: ${error?.message}`);
  createdOrderIds.push(data.id as string);
  return data.id as string;
}

test.beforeAll(async () => {
  tenantId = await resolveTenantId();

  const hashedPassword = await bcrypt.hash('testpass', 10);
  const { data: rider, error } = await supabase
    .from('riders')
    .insert({
      name: RIDER_NAME,
      phone: TEST_RIDER_PHONE,
      username: `${TEST_PREFIX}_user`,
      password_hash: hashedPassword,
      is_active: true,
      is_online: false,
    })
    .select('id')
    .single();
  if (error || !rider) throw new Error(`Failed to create #155 rider: ${error?.message}`);
  riderId = rider.id as string;

  const { error: membershipError } = await supabase.from('rider_memberships').insert({
    rider_id: riderId,
    restaurant_id: tenantId,
    status: 'active',
  });
  if (membershipError) {
    throw new Error(`Failed to seed #155 rider membership: ${membershipError.message}`);
  }
});

test.afterAll(async () => {
  if (createdOrderIds.length > 0) {
    await supabase.from('order_returns').delete().in('order_id', createdOrderIds);
    await supabase.from('orders').delete().in('id', createdOrderIds);
    createdOrderIds.length = 0;
  }
  if (riderId) {
    await supabase.from('rider_memberships').delete().eq('rider_id', riderId);
    await supabase.from('riders').delete().eq('id', riderId);
    riderId = '';
  }
});

test('terminal shows today/week earnings with paid cancelled legs, delivered-only counts, no return-leg pay', async ({
  page,
  context,
}) => {
  const nowIso = new Date().toISOString();
  const oldIso = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();

  // Delivered today/week: ₹60 + ₹40, 2 deliveries, 6.5 km.
  await seedOrder({
    order_status: 'delivered',
    rider_earning: 60,
    distance_km: 4.5,
    delivered_at: nowIso,
    updated_at: nowIso,
  });
  await seedOrder({
    order_status: 'delivered',
    rider_earning: 40,
    distance_km: 2.0,
    delivered_at: nowIso,
    updated_at: nowIso,
  });

  // Paid cancelled-after-pickup legs: stage 3 ₹48 + owner UTF stage 2 ₹35.
  const paidStage3OrderId = await seedOrder({
    order_status: 'cancelled',
    rider_earning: 48,
    distance_km: 4.0,
    cancellation_stage: 3,
    utf_at: null,
    delivered_at: null,
    updated_at: nowIso,
  });
  await seedOrder({
    order_status: 'cancelled',
    rider_earning: 35,
    distance_km: 3.0,
    cancellation_stage: 2,
    utf_at: nowIso,
    delivered_at: null,
    updated_at: nowIso,
  });

  // Excluded cancellations: owner stage 2 without utf_at, zero earning, and
  // a customer stage 1 with utf_at present.
  await seedOrder({
    order_status: 'cancelled',
    rider_earning: 50,
    cancellation_stage: 2,
    utf_at: null,
    delivered_at: null,
    updated_at: nowIso,
  });
  await seedOrder({
    order_status: 'cancelled',
    rider_earning: 0,
    cancellation_stage: 3,
    utf_at: null,
    delivered_at: null,
    updated_at: nowIso,
  });
  await seedOrder({
    order_status: 'cancelled',
    rider_earning: 60,
    cancellation_stage: 1,
    utf_at: nowIso,
    delivered_at: null,
    updated_at: nowIso,
  });

  // Out-of-week rows (8 days ago) must not count in week or today.
  await seedOrder({
    order_status: 'delivered',
    rider_earning: 77,
    distance_km: 5.0,
    delivered_at: oldIso,
    updated_at: oldIso,
  });
  await seedOrder({
    order_status: 'cancelled',
    rider_earning: 66,
    cancellation_stage: 3,
    utf_at: null,
    delivered_at: null,
    updated_at: oldIso,
  });

  // Return-leg row with a non-zero field must not add pay (ADR-0003/0005).
  const { error: returnError } = await supabase.from('order_returns').insert({
    order_id: paidStage3OrderId,
    rider_id: riderId,
    restaurant_id: tenantId,
    status: 'returned',
    return_leg_earning: 99,
    penalty_amount: 0,
    confirmed_at: nowIso,
  });
  if (returnError) throw new Error(`Failed to seed #155 return row: ${returnError.message}`);

  const riderToken = await mintRiderToken({
    id: riderId,
    name: RIDER_NAME,
    phone: TEST_RIDER_PHONE,
  });
  await context.addCookies([
    {
      name: 'rider_session',
      value: riderToken,
      domain: 'localhost',
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);

  await page.goto('/rider/dashboard');
  await page.waitForSelector('text=Terminal', { timeout: 20_000 });

  // Today: delivered 60+40 + paid cancelled 48+35 = 183; counts/distance delivered-only.
  await expect(page.getByTestId('today-earnings')).toHaveText('₹183', { timeout: 20_000 });
  await expect(page.getByTestId('today-orders')).toHaveText('2');
  await expect(page.getByTestId('today-distance')).toHaveText('6.5 km');

  // Week: 2 delivered deliveries plus the same paid cancelled legs, no return-leg 99.
  const week = page.getByTestId('week-earnings');
  await expect(week).toContainText('₹183');
  await expect(week).toContainText('2 deliveries');
});
