import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken, mintRiderToken } from './authTokens';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TIMESTAMP = Date.now().toString().slice(-6);
const TEST_PREFIX = `E2E_LIFECYCLE_${TIMESTAMP}`;
const TEST_RIDER_PHONE = `9998${TIMESTAMP}`;

let testRiderId: string;
const createdOrderIds: string[] = [];

async function seedOrder(override: Record<string, unknown>): Promise<string> {
  const row: Record<string, unknown> = {
    customer_name: `${TEST_PREFIX}_C`,
    customer_phone: '9000000001',
    delivery_address: '123 Lifecycle Lane, Test City',
    items: [{ id: 'i1', name: 'Dish', price: 200, quantity: 1 }],
    total_amount: 240,
    delivery_fee: 40,
    discount_amount: 0,
    payment_method: 'cod',
    payment_status: 'pending',
    order_status: 'ready',
    lat: 24.7975,
    lng: 85.01,
    distance_km: 3,
    created_at: new Date().toISOString(),
    ...override,
  };
  // VC-5.2 invariant: out_for_delivery requires recorded pickup proof.
  if (row.order_status === 'out_for_delivery' && row.pickup_otp_verified_at == null) {
    row.pickup_otp_verified_at = new Date().toISOString();
  }
  const { data, error } = await supabase
    .from('orders')
    .insert(row)
    .select('id')
    .single();
  if (error || !data) throw new Error(`Failed to seed order: ${error?.message}`);
  createdOrderIds.push(data.id);
  return data.id;
}

async function cleanupTestData() {
  if (createdOrderIds.length > 0) {
    await supabase.from('order_returns').delete().in('order_id', createdOrderIds);
    await supabase.from('order_pickup_otps').delete().in('order_id', createdOrderIds);
    await supabase.from('order_items').delete().in('order_id', createdOrderIds);
    await supabase.from('orders').delete().in('id', createdOrderIds);
    createdOrderIds.length = 0;
  }
}

test.beforeAll(async () => {
  const { data: existingRiders } = await supabase
    .from('riders')
    .select('id')
    .ilike('phone', '9998%');
  if (existingRiders && existingRiders.length > 0) {
    await supabase.from('riders').delete().in('id', existingRiders.map((r: { id: string }) => r.id));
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
    })
    .select()
    .single();

  if (error || !rider) throw new Error(`Failed to create test rider: ${error?.message}`);
  testRiderId = rider.id;
});

test.afterAll(async () => {
  await cleanupTestData();
  if (testRiderId) {
    await supabase.from('riders').delete().eq('id', testRiderId);
  }
});

async function mockGeolocation(page: Page) {
  await page.evaluate(() => {
    const mockPosition = {
      coords: {
        latitude: 24.7975,
        longitude: 85.01,
        accuracy: 10,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
      },
      timestamp: Date.now(),
    };
    navigator.geolocation.getCurrentPosition = (success) => {
      success(mockPosition as GeolocationPosition);
    };
    navigator.geolocation.watchPosition = (success) => {
      success(mockPosition as GeolocationPosition);
      return 1;
    };
    navigator.geolocation.clearWatch = () => {};
  });
}

async function openRiderDashboard(page: Page) {
  await page.goto('/rider/dashboard');
  await page.waitForSelector('text=Terminal', { timeout: 20000 });
  await mockGeolocation(page);
  const goOnline = page.locator('button:has-text("Go Online")');
  if (await goOnline.isVisible().catch(() => false)) {
    await goOnline.click();
    await expect.poll(async () => {
      const { data } = await supabase.from('riders').select('is_online').eq('id', testRiderId).single();
      return data?.is_online;
    }, { timeout: 15000 }).toBe(true);
  }
}

test.describe.serial('Order lifecycle hardening', () => {
  test('rider-assigned pickup OTP gate is enforced server-side (flip: rider shows, owner verifies)', async ({ page, context }) => {
    test.setTimeout(120000);
    const orderId = await seedOrder({ order_status: 'ready', rider_id: testRiderId, manual_dispatch: true });
    const riderToken = await mintRiderToken({ id: testRiderId, name: `${TEST_PREFIX}_Rider`, phone: TEST_RIDER_PHONE });
    await context.addCookies([{ name: 'rider_session', value: riderToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    await openRiderDashboard(page);

    const arrived = page.locator('button:has-text("Arrived at restaurant")');
    await arrived.waitFor({ timeout: 30000 });
    await arrived.click();

    await expect.poll(async () => {
      const { data } = await supabase.from('orders').select('order_status').eq('id', orderId).single();
      return data?.order_status;
    }, { timeout: 20000 }).toBe('awaiting_pickup_otp');

    // Rider now SHOWS the code (no typing input on this page).
    await expect(page.getByTestId('pickup-code-display')).toBeVisible({ timeout: 20000 });
    const realCode = (await page.getByTestId('pickup-code-display').locator('p').first().innerText()).trim();
    expect(realCode).toMatch(/^\d{4,10}$/);

    // Owner panel verifies.
    const adminPage = await context.newPage();
    const adminToken = await mintAdminToken();
    await context.addCookies([{ name: 'admin_session', value: adminToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    await adminPage.goto('/admin/orders');
    const ownerCard = adminPage.locator('.glass-card', { hasText: `${TEST_PREFIX}_C` });
    await ownerCard.getByLabel('Owner pickup code').waitFor({ timeout: 20000 });

    await ownerCard.getByLabel('Owner pickup code').fill(realCode === '000000' ? '111111' : '000000');
    await ownerCard.getByRole('button', { name: 'Verify' }).click();
    await expect(ownerCard.getByText(/Incorrect code|Too many wrong codes/i)).toBeVisible({ timeout: 15000 });
    const { data: afterWrong } = await supabase.from('orders').select('order_status').eq('id', orderId).single();
    expect(afterWrong?.order_status).toBe('awaiting_pickup_otp');

    await ownerCard.getByLabel('Owner pickup code').fill(realCode);
    await ownerCard.getByRole('button', { name: 'Verify' }).click();
    await ownerCard.getByText('Pickup verified').waitFor({ timeout: 20000 });

    await expect.poll(async () => {
      const { data } = await supabase.from('orders').select('order_status').eq('id', orderId).single();
      return data?.order_status;
    }, { timeout: 20000 }).toBe('out_for_delivery');
    const { data: orderRow } = await supabase.from('orders').select('rider_started_at, pickup_otp_verified_at').eq('id', orderId).single();
    expect(orderRow?.pickup_otp_verified_at).toBeTruthy();
    expect(orderRow?.rider_started_at).toBeNull();

    // The single-use code is consumed.
    const { data: remainingOtp } = await supabase.from('order_pickup_otps').select('order_id').eq('order_id', orderId);
    expect(remainingOtp ?? []).toHaveLength(0);
  });

  test('rider with a pending return is shown the handback card', async ({ page, context }) => {
    test.setTimeout(90000);
    const orderId = await seedOrder({ order_status: 'out_for_delivery', rider_id: testRiderId });
    const { error: returnErr } = await supabase.from('order_returns').insert({
      order_id: orderId,
      rider_id: testRiderId,
      status: 'pending',
      return_leg_earning: 20,
    });
    if (returnErr) throw new Error(`Failed to seed return: ${returnErr.message}`);

    const riderToken = await mintRiderToken({
      id: testRiderId,
      name: `${TEST_PREFIX}_Rider`,
      phone: TEST_RIDER_PHONE,
    });
    await context.addCookies([
      { name: 'rider_session', value: riderToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);

    await openRiderDashboard(page);

    // C6: the rider terminal surfaces the return-to-restaurant card.
    await expect(page.locator('text=Return to restaurant').first()).toBeVisible({ timeout: 30000 });
  });
});
