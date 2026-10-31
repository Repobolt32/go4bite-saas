import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintRiderToken } from '../src/tests/e2e/authTokens';
import { setCustomerSession } from '../src/tests/e2e/e2eSession';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TAG = `live_${Date.now()}`;
let testRiderId: string | null = null;
let testOrderId: string | null = null;
let riderToken: string = '';

test.beforeAll(async () => {
  const hashedPassword = await bcrypt.hash('test123pass', 10);
  const { data: rider, error: riderErr } = await supabase
    .from('riders')
    .insert({
      name: `Rider_${TAG}`,
      phone: `9977${TAG.slice(-6)}`,
      username: `r_${TAG}`,
      password_hash: hashedPassword,
      is_active: true,
      is_online: true,
      current_location: { lat: 24.7975, lng: 85.01 },
      location_updated_at: new Date().toISOString(),
    })
    .select()
    .single();

  if (riderErr || !rider) throw new Error(`Failed to create test rider: ${riderErr?.message}`);
  testRiderId = rider.id;

  riderToken = await mintRiderToken({
    id: rider.id,
    name: rider.name,
    phone: rider.phone,
  });

  const { data: order, error: orderErr } = await supabase
    .from('orders')
    .insert({
      customer_name: `Cust_${TAG}`,
      customer_phone: '9111133333',
      delivery_address: 'Station Road, Gaya',
      payment_method: 'cod',
      total_amount: 200,
      order_status: 'out_for_delivery',
      pickup_otp_verified_at: new Date().toISOString(),
      rider_id: testRiderId,
      rider_phone: rider.phone,
      rider_started_at: new Date().toISOString(),
      lat: 24.8,
      lng: 85.02,
      items: [{ name: 'Chicken Biryani', price: 200, quantity: 1 }],
    })
    .select()
    .single();

  if (orderErr || !order) throw new Error(`Failed to create test order: ${orderErr?.message}`);
  testOrderId = order.id;
});

test.afterAll(async () => {
  if (testOrderId) {
    await supabase.from('orders').delete().eq('id', testOrderId);
  }
  if (testRiderId) {
    await supabase.from('rider_locations').delete().eq('rider_id', testRiderId);
    await supabase.from('riders').delete().eq('id', testRiderId);
  }
});

test('Customer gets rider location updates consistently as rider moves along route', async ({ page, request }) => {
  test.setTimeout(90000);

  // 1. Initial fix: rider posts at (24.7975, 85.0100)
  const res1 = await request.post('/api/rider/location', {
    headers: { Authorization: `Bearer ${riderToken}`, 'Content-Type': 'application/json' },
    data: { lat: 24.7975, lng: 85.01 },
  });
  expect(res1.ok()).toBe(true);

  // 2. Customer opens tracking page with the order-scoped session (P2)
  await setCustomerSession(page, '9111133333', [testOrderId!]);
  await page.goto(`/track/order/${testOrderId}`);
  await page.waitForSelector('button[title="Recenter Map"]');

  // Verify map container rendered
  const mapElement = page.locator('[data-testid="live-rider-map"]');
  await expect(mapElement).toBeVisible();

  // Fresh location: staleness badge must NOT be visible
  const badge = page.getByTestId('rider-fix-age');
  await expect(badge).toBeHidden();

  // 3. Track response payloads from the page's 10s poll
  const receivedLocations: Array<{ lat: number; lng: number }> = [];
  page.on('response', async (response) => {
    if (response.request().method() === 'POST' && response.url().includes(`/track/order/${testOrderId}`)) {
      try {
        const text = await response.text();
        console.log('[DEBUG-RESPONSE]', text);
        const match = text.match(/"lat":\s*([0-9.]+),\s*"lng":\s*([0-9.]+)/);
        if (match) {
          receivedLocations.push({ lat: parseFloat(match[1]), lng: parseFloat(match[2]) });
        }
      } catch {
        // ignore parsing noise
      }
    }
  });

  // 4. Rider posts move 1: (24.7985, 85.0115)
  // The P5.3 guard rejects >120 km/h; leave enough time for the ~174 m hop.
  await page.waitForTimeout(6000);
  const postRes1 = await request.post('/api/rider/location', {
    headers: { Authorization: `Bearer ${riderToken}`, 'Content-Type': 'application/json' },
    data: { lat: 24.7985, lng: 85.0115 },
  });
  expect(postRes1.ok()).toBe(true);

  const pollRes1 = await page.waitForResponse(
    async (r) => {
      if (r.request().method() !== 'POST' || !r.url().includes(`/track/order/${testOrderId}`)) return false;
      const t = await r.text().catch(() => '');
      return t.includes('24.7985');
    },
    { timeout: 20000 }
  );
  const pollText1 = await pollRes1.text();
  expect(pollText1).toContain('24.7985');
  expect(pollText1).toContain('85.0115');

  // Verify rider is at move 1 in DB
  const { data: dbRider1 } = await supabase.from('riders').select('current_location, location_updated_at').eq('id', testRiderId!).single();
  expect((dbRider1?.current_location as { lat: number; lng: number })?.lat).toBe(24.7985);

  // 5. Rider posts move 2: (24.7995, 85.0125)
  await page.waitForTimeout(5000);
  const postRes2 = await request.post('/api/rider/location', {
    headers: { Authorization: `Bearer ${riderToken}`, 'Content-Type': 'application/json' },
    data: { lat: 24.7995, lng: 85.0125 },
  });
  expect(postRes2.ok()).toBe(true);

  const pollRes2 = await page.waitForResponse(
    async (r) => {
      if (r.request().method() !== 'POST' || !r.url().includes(`/track/order/${testOrderId}`)) return false;
      const t = await r.text().catch(() => '');
      return t.includes('24.7995');
    },
    { timeout: 20000 }
  );
  const pollText2 = await pollRes2.text();
  expect(pollText2).toContain('24.7995');
  expect(pollText2).toContain('85.0125');

  // Verify rider is at move 2 in DB
  const { data: dbRider2 } = await supabase.from('riders').select('current_location, location_updated_at').eq('id', testRiderId!).single();
  expect((dbRider2?.current_location as { lat: number; lng: number })?.lat).toBe(24.7995);

  // Map is still actively displayed throughout the ride
  await expect(mapElement).toBeVisible();
  // Badge remains hidden because updates are fresh (< 60s)
  await expect(badge).toBeHidden();
});
