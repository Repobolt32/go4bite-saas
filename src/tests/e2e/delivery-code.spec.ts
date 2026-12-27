import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken, mintRiderToken, adminSessionCookie } from './authTokens';

/**
 * VC-4.4 (E2E): End-to-end customer-held delivery handover proof.
 *
 * Irreversible test rows policy: this spec creates synthetic customer, order,
 * order_items, pickup-code, and rider rows against the configured test Supabase
 * instance; all created rows are swept in afterAll by orderId, phone, and riderId.
 */
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TIMESTAMP = Date.now().toString().slice(-6);
const TEST_PREFIX = `E2E_DCODE_${TIMESTAMP}`;
const TEST_RIDER_PHONE = `9992${TIMESTAMP}`;
const TEST_CUSTOMER_PHONE = `9822${TIMESTAMP.padStart(6, '0').slice(-6)}`;
const RESTO_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT ?? 24.7975);
const RESTO_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG ?? 85.01);
const DROP = { lat: RESTO_LAT + 0.01, lng: RESTO_LNG };

let testRiderId = '';
const createdOrderIds: string[] = [];

async function mockCheckoutGeolocation(page: Page): Promise<void> {
  await page.evaluate(
    ([latitude, longitude]) => {
      const mockPosition = {
        coords: {
          latitude,
          longitude,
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
    },
    [DROP.lat, DROP.lng] as const,
  );
}

test.beforeAll(async () => {
  const { data: existingRiders } = await supabase
    .from('riders')
    .select('id')
    .ilike('phone', '9992%');
  if (existingRiders && existingRiders.length > 0) {
    await supabase
      .from('riders')
      .delete()
      .in('id', existingRiders.map((r: { id: string }) => r.id));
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
      is_online: true,
      current_location: DROP,
      location_updated_at: new Date().toISOString(),
      total_deliveries: 0,
      total_earnings: 0,
    })
    .select('id')
    .single();
  if (error || !rider) throw new Error(`Failed to seed test rider: ${error?.message}`);
  testRiderId = rider.id as string;
});

test.afterAll(async () => {
  if (createdOrderIds.length > 0) {
    await supabase.from('order_returns').delete().in('order_id', createdOrderIds);
    await supabase.from('order_pickup_codes').delete().in('order_id', createdOrderIds);
    await supabase.from('order_pickup_otps').delete().in('order_id', createdOrderIds);
    await supabase.from('order_items').delete().in('order_id', createdOrderIds);
    await supabase.from('orders').delete().in('id', createdOrderIds);
  }
  await supabase.from('customers').delete().eq('phone', TEST_CUSTOMER_PHONE);
  if (testRiderId) {
    await supabase.from('riders').delete().eq('id', testRiderId);
  }
});

test.describe.serial('Delivery handover code end-to-end', () => {
  test('reveals the 6-digit code only during out_for_delivery, rejects a wrong code, and delivers on the right code', async ({
    page,
    context,
  }) => {
    test.setTimeout(160000);
    const customerName = `${TEST_PREFIX}_Customer_${Date.now()}`;

    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: DROP.lat, longitude: DROP.lng });

    // 1. Place a real COD order via checkout UI (sets customer_session + delivery_code_required=true)
    await page.goto('/');
    await page.waitForSelector('button[aria-label^="Add"]', { timeout: 20000 });
    await page.locator('button[aria-label^="Add"]').first().click();

    await page.waitForSelector('a[href="/checkout"]', { timeout: 10000 });
    await page.click('a[href="/checkout"]');
    await page.waitForURL('/checkout', { timeout: 10000 });

    await page.fill('#customer-name', customerName);
    await page.fill('#customer-phone', TEST_CUSTOMER_PHONE);
    await page.getByTestId('delivery-location-row').click();
    await expect(page.getByTestId('add-address-sheet')).toBeVisible();
    await page.fill('#delivery-address', '44 Handover Street, Test City');

    await mockCheckoutGeolocation(page);
    await page.getByTestId('use-current-location-btn').click();
    await expect
      .poll(
        async () => {
          const text = (await page.getByTestId('location-status').textContent().catch(() => '')) || '';
          return text.includes('✅') || text.includes('📍') || text.includes('Verified');
        },
        { timeout: 15000, intervals: [500] },
      )
      .toBe(true);
    await page.getByTestId('address-sheet-close').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();

    await page.click('button:has-text("Cash on Delivery")');
    const priceConfirm = page.locator('[data-testid="price-confirm"]');
    await priceConfirm.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (await priceConfirm.isVisible().catch(() => false)) {
      await priceConfirm.click();
    }

    await page.waitForURL(/\/checkout\/success/, { timeout: 30000 });
    const orderId = new URL(page.url()).searchParams.get('order_id') || '';
    expect(orderId).toBeTruthy();
    createdOrderIds.push(orderId);

    // 2. Customer tracker before out_for_delivery must NOT reveal the delivery code
    await page.goto(`/track/order/${orderId}`);
    await expect(page.locator('[data-testid="order-status-heading"]')).toContainText(/confirmed/i, {
      timeout: 20000,
    });
    await expect(page.locator('[data-testid="delivery-handover-code-card"]')).toHaveCount(0);

    // 3. Assign rider & mark ready, then owner triggers Manual dispatch
    const { error: prepErr } = await supabase
      .from('orders')
      .update({
        order_status: 'ready',
        accepted_at: new Date().toISOString(),
        food_ready_at: new Date().toISOString(),
        rider_id: testRiderId,
        rider_earning: 40,
      })
      .eq('id', orderId);
    if (prepErr) throw new Error(`Failed to prepare order for dispatch: ${prepErr.message}`);

    const adminToken = await mintAdminToken();
    const riderToken = await mintRiderToken({
      id: testRiderId,
      name: `${TEST_PREFIX}_Rider`,
      phone: TEST_RIDER_PHONE,
    });
    await context.addCookies([
      adminSessionCookie(adminToken),
      { name: 'rider_session', value: riderToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);

    await page.goto('/admin/orders');
    const card = page.locator('.glass-card', { hasText: customerName });
    await card.waitFor({ timeout: 30000 });
    await card.getByRole('button', { name: /Manual dispatch/ }).click();

    await expect
      .poll(
        async () => {
          const { data } = await supabase
            .from('orders')
            .select('order_status')
            .eq('id', orderId)
            .single();
          return data?.order_status;
        },
        { timeout: 30000 },
      )
      .toBe('out_for_delivery');

    // 4. Customer tracker now reveals the 6-digit delivery code
    await page.goto(`/track/order/${orderId}`);
    await expect(page.locator('[data-testid="order-status-heading"]')).toContainText(/out for delivery/i, {
      timeout: 20000,
    });
    const codeCard = page.locator('[data-testid="delivery-handover-code-card"]');
    await expect(codeCard).toBeVisible({ timeout: 15000 });
    const deliveryCode = ((await page.locator('[data-testid="delivery-handover-code-value"]').textContent()) || '').trim();
    expect(deliveryCode).toMatch(/^\d{6}$/);

    // 5. Rider delivers at customer pin: wrong code fails with attempts message, right code succeeds
    await page.goto('/rider/dashboard');
    await page.waitForSelector('text=Terminal', { timeout: 20000 });
    const deliveredBtn = page.getByRole('button', { name: 'Delivered', exact: true }).first();
    await expect(deliveredBtn).toBeVisible({ timeout: 20000 });
    await deliveredBtn.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 10000 });
    const codeInput = dialog.getByLabel(/customer delivery code/i);
    await expect(codeInput).toBeVisible();

    const wrongCode = deliveryCode === '000000' ? '111111' : '000000';
    await codeInput.fill(wrongCode);
    await dialog.getByRole('button', { name: /Yes, Delivered/ }).click();
    await expect(dialog).toContainText(/4 attempts remaining/i, { timeout: 15000 });
    await expect(dialog).toBeVisible();

    await codeInput.fill(deliveryCode);
    await dialog.getByRole('button', { name: /Yes, Delivered/ }).click();
    await expect(dialog).toBeHidden({ timeout: 20000 });
    await expect(page.getByRole('button', { name: 'Delivered', exact: true })).toHaveCount(0, {
      timeout: 20000,
    });

    // 6. SQL assertions: delivered, verified_at set, rider credited once
    await expect
      .poll(
        async () => {
          const { data } = await supabase
            .from('orders')
            .select('order_status, delivery_code_verified_at, delivered_at, payment_status')
            .eq('id', orderId)
            .single();
          return data;
        },
        { timeout: 20000 },
      )
      .toMatchObject({ order_status: 'delivered', payment_status: 'paid' });

    const { data: finalOrder } = await supabase
      .from('orders')
      .select('delivery_code_verified_at, delivered_at, rider_earning')
      .eq('id', orderId)
      .single();
    expect(finalOrder?.delivery_code_verified_at).toBeTruthy();
    expect(finalOrder?.delivered_at).toBeTruthy();

    const { data: finalRider } = await supabase
      .from('riders')
      .select('total_deliveries, total_earnings')
      .eq('id', testRiderId)
      .single();
    expect(finalRider?.total_deliveries).toBe(1);
    expect(Number(finalRider?.total_earnings ?? 0)).toBe(40);
  });
});

