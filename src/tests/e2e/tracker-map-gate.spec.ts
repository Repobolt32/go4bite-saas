import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { SignJWT } from 'jose';
import { hkdfSync } from 'node:crypto';
import bcrypt from 'bcryptjs';

/**
 * Cost gate (Maps billing): the tracking page must not fetch the Maps JS API
 * until the customer taps "Show Live Map". Every untapped open is a saved
 * billable Dynamic Maps load.
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const jwtSecret = process.env.JWT_SECRET || '';
const supabase = createClient(supabaseUrl, supabaseKey);
const TAG = `ZZ-MAPGATE-${Date.now().toString().slice(-8)}`;

const customerPhone = `96${Date.now().toString().slice(-8)}`;
const riderPhone = `97${Date.now().toString().slice(-8)}`;

async function customerSession(phone: string, orderIds: string[]): Promise<string> {
  const encoder = new TextEncoder();
  const secret = new Uint8Array(
    hkdfSync(
      'sha256',
      encoder.encode(jwtSecret),
      encoder.encode('go4bite-jwt-v2'),
      encoder.encode('go4bite:customer'),
      32
    )
  );
  return new SignJWT({ phone, orderIds, role: 'customer', phone_verified: false })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('go4bite')
    .setAudience('go4bite:customer')
    .setExpirationTime('7d')
    .sign(secret);
}

async function setCustomerSession(page: Page, phone: string, ids: string[]): Promise<void> {
  await page.context().addCookies([
    {
      name: 'customer_session',
      value: await customerSession(phone, ids),
      url: 'http://localhost:3000',
    },
  ]);
}

test.describe('Tracker map tap-to-load gate', () => {
  let riderId = '';
  let orderId = '';

  test.beforeAll(async () => {
    const { data: rider, error: riderError } = await supabase
      .from('riders')
      .insert({
        name: `${TAG}-RIDER`,
        phone: riderPhone,
        username: TAG.toLowerCase(),
        password_hash: await bcrypt.hash('test123', 10),
        is_active: true,
        is_online: true,
        total_settled: 0,
      })
      .select('id')
      .single();
    if (riderError || !rider) throw new Error(`seed rider: ${riderError?.message}`);
    riderId = rider.id as string;

    const { data: order, error: orderError } = await supabase
      .from('orders')
      .insert({
        customer_name: `${TAG}-CUSTOMER`,
        customer_phone: customerPhone,
        delivery_address: `${TAG}-ADDRESS`,
        rider_phone: riderPhone,
        payment_method: 'cod',
        total_amount: 100,
        items: [{ name: 'Gate Item', price: 100, quantity: 1, price_at_order: 100 }],
        order_status: 'out_for_delivery',
        pickup_otp_verified_at: new Date().toISOString(),
        rider_id: riderId,
        lat: 24.7975,
        lng: 85.01,
      })
      .select('id')
      .single();
    if (orderError || !order) throw new Error(`seed order: ${orderError?.message}`);
    orderId = order.id as string;

    const { error: locationError } = await supabase.from('rider_locations').insert({
      rider_id: riderId,
      lat: 24.7976,
      lng: 85.0101,
      location: { lat: 24.7976, lng: 85.0101 },
    });
    if (locationError) throw new Error(`seed location: ${locationError.message}`);
  });

  test.afterAll(async () => {
    await supabase.from('rider_locations').delete().eq('rider_id', riderId);
    await supabase.from('orders').delete().eq('id', orderId);
    await supabase.from('riders').delete().eq('id', riderId);
  });

  test('tracker open makes zero Maps requests until the customer taps', async ({ page }) => {
    const mapsRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('maps.googleapis.com')) mapsRequests.push(req.url());
    });

    await setCustomerSession(page, customerPhone, [orderId]);
    await page.goto(`/track/order/${orderId}`);

    await expect(page.getByTestId('order-status-heading')).toHaveText(/out for delivery/i, {
      timeout: 20000,
    });
    await expect(page.getByTestId('show-map-button')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('live-rider-map')).toHaveCount(0);
    expect(mapsRequests).toHaveLength(0);
  });

  test('tapping Show Live Map fetches the Maps script exactly once', async ({ page }) => {
    const mapsRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('maps.googleapis.com')) mapsRequests.push(req.url());
    });

    await setCustomerSession(page, customerPhone, [orderId]);
    await page.goto(`/track/order/${orderId}`);

    await expect(page.getByTestId('show-map-button')).toBeVisible({ timeout: 20000 });
    await page.getByTestId('show-map-button').click();

    await expect(page.getByTestId('live-rider-map')).toBeVisible({ timeout: 20000 });
    expect(mapsRequests.length).toBeGreaterThanOrEqual(1);
    const scriptFetches = mapsRequests.filter((u) => u.includes('/maps/api/js'));
    expect(scriptFetches).toHaveLength(1);
  });
});
