import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { mintAdminToken, adminSessionCookie } from './authTokens';
import { e2eAdminPath } from './e2eMenuSeed';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

let testOrderId: string | null = null;

async function cleanupTestData() {
  if (testOrderId) {
    await supabase.from('order_items').delete().eq('order_id', testOrderId);
    await supabase.from('orders').delete().eq('id', testOrderId);
    testOrderId = null;
  }
}

test.afterEach(async () => {
  await cleanupTestData();
});

const RESTO_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT || 24.7975);
const RESTO_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG || 85.01);
// In range, but outside the 50m proximity override that requires a verifiable address.
const GEO_NEAR = { latitude: RESTO_LAT + 0.01, longitude: RESTO_LNG } as const;

async function mockGeolocation(page: Page) {
  await page.evaluate(([latitude, longitude]) => {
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
  }, [GEO_NEAR.latitude, GEO_NEAR.longitude] as const);
}

async function placeCODOrder(page: Page, context: { grantPermissions: (permissions: string[]) => Promise<void> }): Promise<string> {
  const customerPhone = `98${Date.now().toString().slice(-8)}`;

  await page.goto('/');
  await page.waitForSelector('button[aria-label^="Add"]', { timeout: 15000 });
  await page.locator('button[aria-label^="Add"]').first().click();

  await page.waitForSelector('a[href="/checkout"]', { timeout: 10000 });
  await page.click('a[href="/checkout"]');
  await page.waitForURL('/checkout', { timeout: 10000 });

  await page.fill('#customer-name', 'E2E Cancel Window');
  await page.fill('#customer-phone', customerPhone);
  await page.getByTestId('delivery-location-row').click();
  await expect(page.getByTestId('add-address-sheet')).toBeVisible();
  await page.fill('#delivery-address', '456 Cancel Road, Test City');

  await context.grantPermissions(['geolocation']);
  await mockGeolocation(page);
  await page.getByTestId('use-current-location-btn').click();

  await expect.poll(async () => {
    const status = page.getByTestId('location-status');
    const text = (await status.textContent().catch(() => '')) || '';
    return text.includes('✅') || text.includes('📍') || text.includes('Verified');
  }, { timeout: 15000, intervals: [500] }).toBe(true);
  await page.getByTestId('address-sheet-close').click();
  await expect(page.getByTestId('add-address-sheet')).toBeHidden();

  await page.click('button:has-text("Cash on Delivery")');
  await page.waitForURL(/\/checkout\/success/, { timeout: 20000 });

  const url = new URL(page.url());
  const orderId = url.searchParams.get('order_id') || '';
  expect(orderId.length).toBeGreaterThan(0);
  return orderId;
}

test.describe('COD Cancel Window', () => {
  test('customer can cancel order within the grace window', async ({ page, context }) => {
    test.setTimeout(60000);
    testOrderId = await placeCODOrder(page, context);

    // Load can eat into the 30s grace window between order creation and cancel;
    // freshen created_at so the cancel flow is deterministic under parallel load.
    await supabase
      .from('orders')
      .update({ created_at: new Date().toISOString() })
      .eq('id', testOrderId);

    // Navigate to tracking page
    await page.goto(`/track/order/${testOrderId}`);
    await page.waitForSelector('[data-testid="order-status-heading"]', { timeout: 15000 });

    // Verify cancel button is visible
    await expect(page.getByTestId('floating-cancel-button')).toBeVisible({ timeout: 10000 });

    // Click cancel and confirm
    await page.getByTestId('floating-cancel-button').click();
    await page.getByRole('button', { name: 'Yes, Cancel Order', exact: true }).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Yes, Cancel Order', exact: true }).click();

    // Verify cancelled state appears
    await page.waitForSelector('text=ORDER CANCELLED', { timeout: 15000 });
    await expect(page.locator('[data-testid="order-status-heading"]')).toContainText('cancelled');

    // Verify help form is shown for cancelled orders
    await expect(page.locator('text=Need Help? Tell us what happened:')).toBeVisible();
  });

  test('after grace window expires customer sees cancel plus call-restaurant fallback', async ({ page, context }) => {
    test.setTimeout(60000);
    testOrderId = await placeCODOrder(page, context);

    // Manually expire the grace window by backdating created_at in DB
    const expiredCreatedAt = new Date(Date.now() - 65000).toISOString();
    await supabase
      .from('orders')
      .update({ created_at: expiredCreatedAt })
      .eq('id', testOrderId);

    // Navigate to tracking page
    await page.goto(`/track/order/${testOrderId}`);
    await page.waitForSelector('[data-testid="order-status-heading"]', { timeout: 15000 });

    // Stage 1 is still self-serve; the partial-refund disclosure is inside the panel
    await expect(page.getByTestId('floating-cancel-button')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('floating-cancel-button').click();
    await page.getByRole('button', { name: 'Yes, Cancel Order', exact: true }).waitFor({ timeout: 5000 });
    await expect(page.getByText(/refund may be partial/i)).toBeVisible({ timeout: 15000 });
    await expect(page.locator('a:has-text("Call Restaurant")')).toBeHidden();
    await page.click('button:has-text("Keep Order")');
    await expect(page.locator('a:has-text("Call Restaurant")')).toBeVisible({ timeout: 15000 });

    // The cancel must actually succeed. The order was never accepted, so the
    // acceptance-based stage is 0 (S1-07) and a COD order captures no money
    // (ADR-0012): both the fee and the refund amount stay 0.
    await page.getByTestId('floating-cancel-button').click();
    await page.getByRole('button', { name: 'Yes, Cancel Order', exact: true }).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Yes, Cancel Order', exact: true }).click();
    await page.waitForSelector('text=ORDER CANCELLED', { timeout: 15000 });

    const { data: cancelledRow } = await supabase
      .from('orders')
      .select('order_status, cancelled_by, cancellation_stage, cancellation_fee_amount, cancellation_refund_amount, accepted_at')
      .eq('id', testOrderId)
      .single();
    expect(cancelledRow).toMatchObject({
      order_status: 'cancelled',
      cancelled_by: 'customer',
      cancellation_stage: 0,
      accepted_at: null,
    });
    expect(Number(cancelledRow?.cancellation_fee_amount)).toBe(0);
    expect(Number(cancelledRow?.cancellation_refund_amount)).toBe(0);
  });

  test('owner bell notification is delayed by the 30-second grace window', async ({ page, context }) => {
    test.setTimeout(90000);
    testOrderId = await placeCODOrder(page, context);

    // Load can eat into the 30s grace window; freshen created_at so the
    // "popup hidden, then appears after grace" assertions are deterministic.
    await supabase
      .from('orders')
      .update({ created_at: new Date().toISOString() })
      .eq('id', testOrderId);

    // Login as Admin
    const adminToken = await mintAdminToken();
    await context.addCookies([
      adminSessionCookie(adminToken),
    ]);

    // Go to admin dashboard
    await page.goto(e2eAdminPath('/admin/orders'));
    await page.waitForSelector('text=Owner Dashboard', { timeout: 15000 });

    // Assert that the popup does NOT appear during the grace window's first seconds.
    // Scope by customer_name: parallel workers' confirmed orders also render
    // popups and would trip an unscoped locator.
    await page.waitForTimeout(5000);
    const popup = page.locator('[data-testid="new-order-popup"]:has-text("E2E Cancel Window")');
    await expect(popup).not.toBeVisible();

    // Now wait for the popup to appear once the 30s grace window elapses
    await expect(popup).toBeVisible({ timeout: 40000 });
  });
});
