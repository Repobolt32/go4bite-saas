import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken, mintRiderToken } from './authTokens';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TIMESTAMP = Date.now().toString().slice(-6);
const TEST_PREFIX = `E2E_MANUAL_DISPATCH_${TIMESTAMP}`;
const TEST_RIDER_PHONE = `9995${TIMESTAMP}`;
const RESTO_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT ?? 24.7975);
const RESTO_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG ?? 85.01);
const DROP = { lat: RESTO_LAT + 0.01, lng: RESTO_LNG };

let testRiderId: string;
let riderPhone: string;
const createdOrderIds: string[] = [];

async function seedReadyOrder(customerName: string): Promise<string> {
  const { data, error } = await supabase
    .from('orders')
    .insert({
      customer_name: customerName,
      customer_phone: '9000000025',
      delivery_address: '25 Manual Dispatch Lane, Test City',
      items: [{ id: 'i1', name: 'Dish', price: 200, quantity: 1 }],
      total_amount: 240,
      delivery_fee: 40,
      discount_amount: 0,
      payment_method: 'cod',
      payment_status: 'pending',
      order_status: 'ready',
      lat: DROP.lat,
      lng: DROP.lng,
      distance_km: 3,
      rider_earning: 40,
      rider_id: testRiderId,
      created_at: new Date().toISOString(),
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`Failed to seed order: ${error?.message}`);
  createdOrderIds.push(data.id);
  return data.id;
}

async function addCookies(context: BrowserContext): Promise<void> {
  const adminToken = await mintAdminToken();
  const riderToken = await mintRiderToken({ id: testRiderId, name: `${TEST_PREFIX}_Rider`, phone: riderPhone });
  await context.addCookies([
    { name: '__Host-admin_session', value: adminToken, url: 'http://localhost:3000', httpOnly: true, secure: true, sameSite: 'Strict' },
    { name: 'rider_session', value: riderToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
  ]);
}

async function openRiderDashboard(page: Page): Promise<void> {
  await page.goto('/rider/dashboard');
  await page.waitForSelector('text=Terminal', { timeout: 20000 });
  const goOnline = page.locator('button:has-text("Go Online")');
  if (await goOnline.isVisible().catch(() => false)) {
    await goOnline.click();
  }
  await expect.poll(async () => {
    const { data } = await supabase.from('riders').select('is_online').eq('id', testRiderId).single();
    return data?.is_online;
  }, { timeout: 15000 }).toBe(true);
}

test.beforeAll(async () => {
  const { data: existingRiders } = await supabase.from('riders').select('id').ilike('phone', '9995%');
  if (existingRiders && existingRiders.length > 0) {
    await supabase.from('riders').delete().in('id', existingRiders.map((r: { id: string }) => r.id));
  }

  riderPhone = TEST_RIDER_PHONE;
  const hashedPassword = await bcrypt.hash('testpass', 10);
  const { data: rider, error } = await supabase
    .from('riders')
    .insert({
      name: `${TEST_PREFIX}_Rider`,
      phone: riderPhone,
      username: `${TEST_PREFIX}_user`,
      password_hash: hashedPassword,
      is_active: true,
      is_online: true,
      current_location: DROP,
      location_updated_at: new Date().toISOString(),
    })
    .select('id')
    .single();
  if (error || !rider) throw new Error(`Failed to create test rider: ${error?.message}`);
  testRiderId = rider.id;
});

test.afterAll(async () => {
  if (createdOrderIds.length > 0) {
    await supabase.from('order_returns').delete().in('order_id', createdOrderIds);
    await supabase.from('order_pickup_codes').delete().in('order_id', createdOrderIds);
    await supabase.from('order_pickup_otps').delete().in('order_id', createdOrderIds);
    await supabase.from('order_items').delete().in('order_id', createdOrderIds);
    await supabase.from('orders').delete().in('id', createdOrderIds);
  }
  if (testRiderId) await supabase.from('riders').delete().eq('id', testRiderId);
});

test.describe.serial('Admin manual dispatch and rider delivery', () => {
  test('Manual dispatch stamps the handover and the rider can still complete delivery', async ({ page, context }) => {
    test.setTimeout(160000);
    const customerName = `${TEST_PREFIX}_C_${Date.now()}`;
    const orderId = await seedReadyOrder(customerName);
    await addCookies(context);

    await page.goto('/admin/orders');
    const card = page.locator('.glass-card', { hasText: customerName });
    await card.waitFor({ timeout: 30000 });
    await card.getByRole('button', { name: /Manual dispatch/ }).click();

    await expect.poll(async () => {
      const { data } = await supabase
        .from('orders')
        .select('order_status, pickup_otp_verified_at, manual_dispatch, manual_dispatch_note')
        .eq('id', orderId)
        .single();
      return data;
    }, { timeout: 30000 }).toMatchObject({
      order_status: 'out_for_delivery',
      manual_dispatch: true,
    });

    const { data: dispatched } = await supabase
      .from('orders')
      .select('pickup_otp_verified_at, manual_dispatch_note, rider_earning')
      .eq('id', orderId)
      .single();
    expect(dispatched?.pickup_otp_verified_at).toBeTruthy();
    expect(String(dispatched?.manual_dispatch_note ?? '')).toMatch(/owner dispatch: visual pickup code confirmed/i);
    expect(Number(dispatched?.rider_earning ?? 0)).toBe(40);

    const { data: codeRow } = await supabase
      .from('order_pickup_codes')
      .select('closed_at, closed_reason')
      .eq('order_id', orderId)
      .maybeSingle();
    expect(codeRow?.closed_at).toBeTruthy();
    expect(codeRow?.closed_reason).toBe('dispatched');

    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: DROP.lat, longitude: DROP.lng });
    await openRiderDashboard(page);

    await page.getByRole('button', { name: 'Delivered', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 10000 });
    await dialog.getByRole('button', { name: /Yes, Delivered/ }).click();

    await expect.poll(async () => {
      const { data } = await supabase
        .from('orders')
        .select('order_status, delivered_at')
        .eq('id', orderId)
        .single();
      return data;
    }, { timeout: 20000 }).toMatchObject({ order_status: 'delivered' });

    const { data: delivered } = await supabase
      .from('orders')
      .select('delivered_at, rider_earning, manual_dispatch')
      .eq('id', orderId)
      .single();
    expect(delivered?.delivered_at).toBeTruthy();
    expect(delivered?.manual_dispatch).toBe(true);
    expect(Number(delivered?.rider_earning ?? 0)).toBe(40);
  });
});
