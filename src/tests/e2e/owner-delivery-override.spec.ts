import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken } from './authTokens';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TIMESTAMP = Date.now().toString().slice(-6);
const TEST_PREFIX = `E2E_OVERRIDE_${TIMESTAMP}`;
const TEST_RIDER_PHONE = `9997${TIMESTAMP}`;
const SEED_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT ?? 24.7975);
const SEED_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG ?? 85.01);

let testRiderId: string;
const createdOrderIds: string[] = [];
let seedSeq = 0;

async function seedOrder(customerSuffix: string): Promise<{ orderId: string; customerName: string }> {
  const customerName = `${TEST_PREFIX}_${customerSuffix}_${++seedSeq}_${Date.now()}`;
  const { data, error } = await supabase
    .from('orders')
    .insert({
      customer_name: customerName,
      customer_phone: '9000000017',
      delivery_address: '467 Override Road, Test City',
      items: [{ id: 'i1', name: 'Dish', price: 200, quantity: 1 }],
      total_amount: 250,
      delivery_fee: 50,
      discount_amount: 0,
      payment_method: 'cod',
      payment_status: 'pending',
      order_status: 'out_for_delivery',
      pickup_otp_verified_at: new Date().toISOString(),
      lat: SEED_LAT + 0.0225,
      lng: SEED_LNG,
      distance_km: 4,
      rider_id: testRiderId,
      created_at: new Date().toISOString(),
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`Failed to seed override order: ${error?.message}`);
  createdOrderIds.push(data.id);
  return { orderId: data.id, customerName };
}

async function loginAsAdmin(context: import('@playwright/test').BrowserContext): Promise<void> {
  const token = await mintAdminToken();
  await context.addCookies([
    { name: '__Host-admin_session', value: token, url: 'http://localhost:3000', httpOnly: true, secure: true, sameSite: 'Strict' },
  ]);
}

function cardFor(page: import('@playwright/test').Page, customerName: string) {
  return page.locator('.glass-card', { hasText: customerName });
}

test.beforeAll(async () => {
  const hashedPassword = await bcrypt.hash('testpass', 10);
  const { data: rider, error } = await supabase
    .from('riders')
    .insert({
      name: `${TEST_PREFIX}_Rider`,
      phone: TEST_RIDER_PHONE,
      username: `${TEST_PREFIX}_user`,
      password_hash: hashedPassword,
      is_active: true,
      is_online: true,
      current_location: { lat: SEED_LAT + 1.0, lng: SEED_LNG + 1.0 },
    })
    .select('id')
    .single();
  if (error || !rider) throw new Error(`Failed to create test rider: ${error?.message}`);
  testRiderId = rider.id;
});

test.afterAll(async () => {
  if (createdOrderIds.length > 0) {
    await supabase.from('order_pickup_otps').delete().in('order_id', createdOrderIds);
    await supabase.from('order_items').delete().in('order_id', createdOrderIds);
    await supabase.from('orders').delete().in('id', createdOrderIds);
  }
  if (testRiderId) await supabase.from('riders').delete().eq('id', testRiderId);
});

test.describe.serial('Owner delivery override', () => {
  test('override settles the delivery, credits the rider and stamps the audit reason', async ({ page, context }) => {
    test.setTimeout(120000);
    const { orderId, customerName } = await seedOrder('POS');
    await loginAsAdmin(context);

    page.on('dialog', (dialog) => dialog.accept('rider stuck at door — GPS stale'));

    await page.goto('/admin/orders');
    const card = cardFor(page, customerName);
    await card.waitFor({ timeout: 30000 });
    await card.getByRole('button', { name: 'Override' }).click();

    await expect
      .poll(async () => {
        const { data } = await supabase
          .from('orders')
          .select('order_status, delivery_override_reason, rider_earning')
          .eq('id', orderId)
          .single();
        return data;
      }, { timeout: 30000 })
      .toMatchObject({
        order_status: 'delivered',
        delivery_override_reason: 'rider stuck at door — GPS stale',
      });

    const { data: settled } = await supabase
      .from('orders')
      .select('rider_earning, delivery_override_at, delivery_override_by')
      .eq('id', orderId)
      .single();
    expect(Number(settled?.rider_earning ?? 0)).toBeGreaterThan(0);
    expect(settled?.delivery_override_at).toBeTruthy();
    expect(settled?.delivery_override_by).toBe('owner');
  });

  test('short reason is refused client-side with a toast and no state change', async ({ page, context }) => {
    test.setTimeout(120000);
    const { orderId, customerName } = await seedOrder('NEG');
    await loginAsAdmin(context);

    page.on('dialog', (dialog) => dialog.accept('no'));

    await page.goto('/admin/orders');
    const card = cardFor(page, customerName);
    await card.waitFor({ timeout: 30000 });
    await card.getByRole('button', { name: 'Override' }).click();

    await expect(
      page.locator('[aria-live="polite"]').getByText(/Give a short reason/i),
    ).toBeVisible({ timeout: 15000 });
    await expect(card.getByText(/Override failed:/i)).toHaveCount(0);

    const { data: unchanged } = await supabase
      .from('orders')
      .select('order_status, delivery_override_at')
      .eq('id', orderId)
      .single();
    expect(unchanged?.order_status).toBe('out_for_delivery');
    expect(unchanged?.delivery_override_at).toBeNull();
  });
});
