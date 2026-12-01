import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { SignJWT } from 'jose';
import { hkdfSync } from 'node:crypto';
import bcrypt from 'bcryptjs';

/**
 * P2 live VC: a leaked order UUID is not a credential. Without the customer
 * session the tracking page exposes neither PII nor rider location; with the
 * legitimate order-scoped session the tracker still works.
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const jwtSecret = process.env.JWT_SECRET || '';
const supabase = createClient(supabaseUrl, supabaseKey);
const TAG = `ZZ-P2-${Date.now().toString().slice(-8)}`;

const customerPhone = `95${Date.now().toString().slice(-8)}`;
const riderPhone = `94${Date.now().toString().slice(-8)}`;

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

test.describe('P2 order tracking requires the customer session', () => {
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
        delivery_address: `${TAG}-SECRET-ADDRESS`,
        rider_phone: riderPhone,
        payment_method: 'cod',
        total_amount: 100,
        items: [{ name: 'P2 Item', price: 100, quantity: 1, price_at_order: 100 }],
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

  test('anonymous UUID sees no PII and no rider location', async ({ page }) => {
    await page.goto(`/track/order/${orderId}`);
    await expect(page.getByText('Order Not Found')).toBeVisible({ timeout: 20000 });

    const body = (await page.locator('body').innerText()).toLowerCase();
    expect(body).not.toContain(`${TAG}-customer`.toLowerCase());
    expect(body).not.toContain(`${TAG}-secret-address`.toLowerCase());
    expect(body).not.toContain(customerPhone);
    expect(body).not.toContain(riderPhone);
    await expect(page.getByTestId('live-rider-map')).toHaveCount(0);
  });

  test('the order-scoped customer session still gets tracking', async ({ page }) => {
    await setCustomerSession(page, customerPhone, [orderId]);
    await page.goto(`/track/order/${orderId}`);

    await expect(page.getByTestId('order-status-heading')).toHaveText(/out for delivery/i, {
      timeout: 20000,
    });
    await expect(page.getByText(`${TAG}-SECRET-ADDRESS`)).toBeVisible();
    await page.getByTestId('show-map-button').click();
    await expect(page.getByTestId('live-rider-map')).toBeVisible({ timeout: 20000 });
  });
});
