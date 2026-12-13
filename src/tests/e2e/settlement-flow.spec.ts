import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { mintAdminToken } from './authTokens';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TEST_PREFIX = 'E2E_SETTLE';
const RUN_TAG = Date.now().toString().slice(-6);
const TEST_RIDER_PHONE = `9998${RUN_TAG}`;
const TEST_RIDER_USERNAME = `${TEST_PREFIX}_user_${RUN_TAG}`;

let testRiderId: string;

test.beforeAll(async () => {
  const hashedPassword = await (await import('bcryptjs')).default.hash('testpass', 10);
  const { data: rider, error } = await supabase
    .from('riders')
    .insert({
      name: `${TEST_PREFIX}_Rider`,
      phone: TEST_RIDER_PHONE,
      username: TEST_RIDER_USERNAME,
      password_hash: hashedPassword,
      is_active: true,
      is_online: false,
    })
    .select()
    .single();

  if (error || !rider) throw new Error(`Failed to create test rider: ${error?.message}`);
  testRiderId = rider.id;

  // Seed test orders for the current week
  const now = new Date();
  const weekStart = new Date(now);
  weekStart.setDate(now.getDate() - now.getDay() + 1);
  weekStart.setHours(10, 0, 0, 0);

  for (let i = 0; i < 7; i++) {
    const deliveredAt = new Date(weekStart);
    deliveredAt.setDate(weekStart.getDate() + Math.floor(i / 4));
    deliveredAt.setHours(10 + i, 0, 0, 0);

    await supabase.from('orders').insert({
      customer_name: `${TEST_PREFIX}_Customer_${i}`,
      customer_phone: '9000000000',
      delivery_address: 'Test Address',
      payment_method: 'cod',
      total_amount: 200,
      order_status: 'delivered',
      rider_id: testRiderId,
      rider_earning: 41,
      distance_km: 2.0,
      delivered_at: deliveredAt.toISOString(),
    });
  }
});

test.afterAll(async () => {
  // Cleanup test orders
  if (testRiderId) {
    await supabase
      .from('orders')
      .delete()
      .eq('rider_id', testRiderId);
  }
  // Cleanup test rider
  if (testRiderId) {
    await supabase.from('riders').delete().eq('id', testRiderId);
  }
});

test.describe('Settlement Feature', () => {
  test('should render admin orders page with RiderPayoutsPanel', async ({ page }) => {
    const adminToken = await mintAdminToken();
    await page.context().addCookies([
      { name: '__Host-admin_session', value: adminToken, url: 'http://localhost:3000', httpOnly: true, secure: true, sameSite: 'Strict' },
    ]);

    const consoleErrors: string[] = [];
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    const response = await page.goto('/admin/orders');
    expect(response?.status()).toBe(200);

    // Check that RiderPayoutsPanel renders (heading or empty state). The
    // panel streams in after hydration, so auto-wait instead of counting.
    await expect(
      page.locator('text=Rider Payouts').or(page.locator('text=No rider payouts')).first()
    ).toBeVisible({ timeout: 20000 });

    // No critical JS errors (filter pre-existing CSP/Razorpay noise)
    const criticalErrors = consoleErrors.filter(e =>
      !e.includes('hydrat') &&
      !e.includes('ResizeObserver') &&
      !e.includes('favicon') &&
      !e.includes('supabase') &&
      !e.includes('razorpay') &&
      !e.includes('Content Security Policy') &&
      !e.includes('checkout.js')
    );
    expect(criticalErrors).toEqual([]);
  });

  test('should render settlements page', async ({ page }) => {
    const adminToken = await mintAdminToken();
    await page.context().addCookies([
      { name: '__Host-admin_session', value: adminToken, url: 'http://localhost:3000', httpOnly: true, secure: true, sameSite: 'Strict' },
    ]);

    const consoleErrors: string[] = [];
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    const response = await page.goto('/admin/settlements');
    expect(response?.status()).toBe(200);

    await page.waitForTimeout(2000);

    // Check heading renders
    await expect(page.locator('h1')).toContainText('Rider Settlements');

    // No critical JS errors (filter pre-existing CSP/Razorpay noise)
    const criticalErrors = consoleErrors.filter(e =>
      !e.includes('hydrat') &&
      !e.includes('ResizeObserver') &&
      !e.includes('favicon') &&
      !e.includes('supabase') &&
      !e.includes('razorpay') &&
      !e.includes('Content Security Policy') &&
      !e.includes('checkout.js')
    );
    expect(criticalErrors).toEqual([]);
  });
});
