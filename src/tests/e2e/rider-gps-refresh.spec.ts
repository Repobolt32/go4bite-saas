import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintRiderToken } from './authTokens';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TIMESTAMP = Date.now().toString().slice(-6);
const TEST_PREFIX = `E2E_GPS_${TIMESTAMP}`;
const TEST_RIDER_PHONE = `9996${TIMESTAMP}`;
const RESTO_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT ?? 24.7975);
const RESTO_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG ?? 85.01);

const DROP = { lat: RESTO_LAT + 0.01, lng: RESTO_LNG };
const STALE_FAR = { lat: RESTO_LAT + 0.5, lng: RESTO_LNG + 0.5 };
const FRESH_FAR = { lat: DROP.lat + 0.0025, lng: DROP.lng };

let testRiderId: string;
let riderPhone: string;
const createdOrderIds: string[] = [];

async function seedDeliverableOrder(): Promise<string> {
  const { data, error } = await supabase
    .from('orders')
    .insert({
      customer_name: `${TEST_PREFIX}_${createdOrderIds.length}_${Date.now()}`,
      customer_phone: '9000000026',
      delivery_address: '26 GPS Refresh Lane, Test City',
      items: [{ id: 'i1', name: 'Dish', price: 200, quantity: 1 }],
      total_amount: 240,
      delivery_fee: 40,
      discount_amount: 0,
      payment_method: 'cod',
      payment_status: 'pending',
      order_status: 'out_for_delivery',
      pickup_otp_verified_at: new Date().toISOString(),
      rider_started_at: new Date().toISOString(),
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

async function resetRiderLocation(location: { lat: number; lng: number }): Promise<void> {
  const { error } = await supabase
    .from('riders')
    .update({
      current_location: location,
      location_updated_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      is_online: true,
    })
    .eq('id', testRiderId);
  if (error) throw new Error(`Failed to reset rider location: ${error.message}`);
}

async function addRiderCookie(context: BrowserContext): Promise<void> {
  const token = await mintRiderToken({ id: testRiderId, name: `${TEST_PREFIX}_Rider`, phone: riderPhone });
  await context.addCookies([
    { name: 'rider_session', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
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

async function deliverViaModal(page: Page): Promise<void> {
  const delivered = page.getByRole('button', { name: 'Delivered', exact: true }).first();
  await delivered.waitFor({ timeout: 20000 });
  await delivered.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 10000 });
  await dialog.getByRole('button', { name: /Yes, Delivered/ }).click();
}

async function orderStatus(orderId: string): Promise<string | undefined> {
  const { data } = await supabase.from('orders').select('order_status').eq('id', orderId).single();
  return data?.order_status;
}

test.beforeAll(async () => {
  const { data: existingRiders } = await supabase.from('riders').select('id').ilike('phone', '9996%');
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
      current_location: STALE_FAR,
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

test.describe.serial('Rider GPS refresh before settlement', () => {
  test('fresh fix at the drop pin allows delivery and updates the rider location', async ({ page, context }) => {
    test.setTimeout(120000);
    await resetRiderLocation(STALE_FAR);
    const orderId = await seedDeliverableOrder();
    await addRiderCookie(context);
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: DROP.lat, longitude: DROP.lng });

    await openRiderDashboard(page);
    await deliverViaModal(page);

    await expect.poll(() => orderStatus(orderId), { timeout: 20000 }).toBe('delivered');

    const { data: rider } = await supabase
      .from('riders')
      .select('current_location')
      .eq('id', testRiderId)
      .single();
    const location = rider?.current_location as { lat?: number; lng?: number } | null;
    expect(typeof location?.lat).toBe('number');
    expect(Math.abs(Number(location?.lat) - DROP.lat)).toBeLessThan(0.01);
    expect(Math.abs(Number(location?.lng) - DROP.lng)).toBeLessThan(0.01);
  });

  test('fresh fix away from the drop pin keeps the delivery refusal', async ({ page, context }) => {
    test.setTimeout(120000);
    await resetRiderLocation(STALE_FAR);
    const orderId = await seedDeliverableOrder();
    await addRiderCookie(context);
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: FRESH_FAR.lat, longitude: FRESH_FAR.lng });

    await openRiderDashboard(page);
    await resetRiderLocation(DROP);
    await deliverViaModal(page);

    await expect(page.getByRole('dialog').getByText(/not at the delivery address/i)).toBeVisible({ timeout: 20000 });
    expect(await orderStatus(orderId)).toBe('out_for_delivery');
  });

  test('denied geolocation falls back to the stale stored fix and refuses delivery', async ({ page, context }) => {
    test.setTimeout(120000);
    await resetRiderLocation(STALE_FAR);
    const orderId = await seedDeliverableOrder();
    await addRiderCookie(context);
    await context.addInitScript(() => {
      const denied = {
        code: 1,
        message: 'User denied Geolocation',
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      };
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition: (_success: PositionCallback, error?: PositionErrorCallback) => {
            error?.(denied as GeolocationPositionError);
          },
          watchPosition: (_success: PositionCallback, error?: PositionErrorCallback) => {
            error?.(denied as GeolocationPositionError);
            return 1;
          },
          clearWatch: () => {},
        },
      });
    });

    await openRiderDashboard(page);
    await deliverViaModal(page);

    await expect(
      page.getByRole('dialog').getByText(/not at the delivery address|rider location unavailable/i),
    ).toBeVisible({ timeout: 20000 });
    expect(await orderStatus(orderId)).toBe('out_for_delivery');
  });
});
