import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TIMESTAMP = Date.now().toString().slice(-6);
const CUSTOMER_PHONE = `97${Date.now().toString().slice(-8)}`;

let createdOrderId: string | null = null;

async function cleanupOrder() {
  if (createdOrderId) {
    await supabase.from('whatsapp_outbox').delete().eq('order_id', createdOrderId);
    await supabase.from('order_items').delete().eq('order_id', createdOrderId);
    await supabase.from('orders').delete().eq('id', createdOrderId);
  } else if (CUSTOMER_PHONE) {
    const { data } = await supabase.from('orders').select('id').eq('customer_phone', CUSTOMER_PHONE);
    if (data && data.length > 0) {
      for (const row of data) {
        await supabase.from('whatsapp_outbox').delete().eq('order_id', row.id);
        await supabase.from('order_items').delete().eq('order_id', row.id);
        await supabase.from('orders').delete().eq('id', row.id);
      }
    }
  }
}

const RESTO_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT || 24.7975);
const RESTO_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG || 85.01);
const GEO_NEAR = { latitude: RESTO_LAT + 0.01, longitude: RESTO_LNG } as const;

async function mockGeolocation(page: Page) {
  await page.evaluate(([latitude, longitude]: [number, number]) => {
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

test.describe('Cross-Device Tracking Link & WhatsApp Outbox (VC-2.3)', () => {
  test.afterAll(async () => {
    await cleanupOrder();
  });

  test('places consenting COD order, copies tracking link, and opens in fresh cookie-less context', async ({
    page,
    context,
    browser,
  }) => {
    test.setTimeout(180000);

    // Grant clipboard permissions so the page can write and we can read
    await context.grantPermissions(['geolocation', 'clipboard-read', 'clipboard-write']);

    // ------------------------------------------------------------------------
    // Step 1: Add menu item and go to checkout
    // ------------------------------------------------------------------------
    await page.goto('/');
    await page.waitForSelector('button[aria-label^="Add"]', { timeout: 15000 });
    await page.locator('button[aria-label^="Add"]').first().click();

    await page.waitForSelector('a[href="/checkout"]', { timeout: 10000 });
    await page.click('a[href="/checkout"]');
    await page.waitForURL('/checkout', { timeout: 10000 });

    // ------------------------------------------------------------------------
    // Step 2: Fill checkout form with WhatsApp opt-in checked
    // ------------------------------------------------------------------------
    await page.waitForSelector('#customer-name', { timeout: 10000 });
    await page.fill('#customer-name', `E2E Link Customer ${TIMESTAMP}`);
    await page.fill('#customer-phone', CUSTOMER_PHONE);
    await page.getByTestId('delivery-location-row').click();
    await expect(page.getByTestId('add-address-sheet')).toBeVisible();
    await page.fill('#delivery-address', '10 Marine Drive, Nariman Point');

    await mockGeolocation(page);
    await page.getByTestId('use-current-location-btn').click();
    await expect.poll(
      async () => {
        const text = (await page.getByTestId('location-status').textContent().catch(() => '')) || '';
        return text.includes('✅') || text.includes('📍') || text.includes('Verified');
      },
      { timeout: 15000, intervals: [500] }
    ).toBe(true);
    await page.getByTestId('address-sheet-close').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();

    // Ensure WhatsApp confirmation opt-in checkbox is checked
    const optInCheckbox = page.locator('#whatsapp-opt-in');
    await expect(optInCheckbox).toBeVisible({ timeout: 5000 });
    if (!(await optInCheckbox.isChecked())) {
      await optInCheckbox.check();
    }
    expect(await optInCheckbox.isChecked()).toBe(true);

    // Submit COD Order
    await page.click('button:has-text("Cash on Delivery")');

    // Handle price confirmation modal if concurrent specs modified prices
    const priceConfirm = page.locator('[data-testid="price-confirm"]');
    await priceConfirm.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (await priceConfirm.isVisible().catch(() => false)) {
      await priceConfirm.click();
    }

    // ------------------------------------------------------------------------
    // Step 3: Success page shows "Copy tracking link"
    // ------------------------------------------------------------------------
    await page.waitForURL(/\/checkout\/success/, { timeout: 30000 });
    const successUrl = new URL(page.url());
    createdOrderId = successUrl.searchParams.get('order_id');
    expect(createdOrderId).toBeTruthy();

    // Verify WhatsApp outbox row was enqueued atomically in DB
    const { data: outboxRows } = await supabase
      .from('whatsapp_outbox')
      .select('*')
      .eq('order_id', createdOrderId as string);

    expect(outboxRows?.length).toBe(1);
    expect(outboxRows![0].event_type).toBe('order_confirmation');
    expect(outboxRows![0].status).toBe('pending');

    // Click "Copy tracking link" button
    const copyBtn = page.locator('button:has-text("Copy tracking link")');
    await expect(copyBtn).toBeVisible({ timeout: 10000 });
    await copyBtn.click();

    // Confirm button states "Copied!"
    await expect(page.locator('button:has-text("Copied!")')).toBeVisible({ timeout: 5000 });

    // Read the copied tracking URL from clipboard
    const copiedUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedUrl).toContain('/t/');
    const trackingToken = copiedUrl.split('/t/')[1].split('?')[0];
    expect(trackingToken).toBeTruthy();

    // ------------------------------------------------------------------------
    // Step 4: Open in brand new cookie-less browser context (simulate another device)
    // ------------------------------------------------------------------------
    const freshContext = await browser.newContext();
    try {
      const freshPage = await freshContext.newPage();

      // Navigate to copied URL (follows 307 redirect to /track/order/[id]?t=[token])
      const redirectResponse = await freshPage.goto(copiedUrl);
      expect(redirectResponse?.status()).toBe(200);

      // Verify URL landed on /track/order/[id]?t=[token]
      await freshPage.waitForURL(new RegExp(`/track/order/${createdOrderId}`), { timeout: 15000 });
      expect(freshPage.url()).toContain(`t=${trackingToken}`);

      // Verify order tracker rendered and shows status
      await expect(freshPage.locator('[data-testid="order-status-heading"]')).toBeVisible({ timeout: 15000 });
      await expect(freshPage.locator('[data-testid="order-status-heading"]')).toContainText(/confirmed/i);
      await expect(freshPage.locator('text=Order Summary')).toBeVisible({ timeout: 15000 });

      // Verify NO customer mutation controls are rendered for link viewer
      // 1. No Cancel Order button
      const cancelButtons = freshPage.locator('button:has-text("Cancel Order")');
      expect(await cancelButtons.count()).toBe(0);

      // 2. No Need Help / Chat button
      const helpButtons = freshPage.locator('button:has-text("Need help with this order?")');
      expect(await helpButtons.count()).toBe(0);

      // 3. No dish rating prompt
      const ratingPrompt = freshPage.locator('[data-testid="dish-rating-prompt"]');
      expect(await ratingPrompt.count()).toBe(0);

      // Verify neither customer_session nor tracking token appears in any cookie in fresh context
      const freshCookies = await freshContext.cookies();
      const customerCookie = freshCookies.find((c) => c.name === 'customer_session');
      expect(customerCookie).toBeUndefined();
      expect(freshCookies.some((c) => c.value.includes(trackingToken))).toBe(false);

      // ------------------------------------------------------------------------
      // Step 5: Test invalid token response
      // ------------------------------------------------------------------------
      const invalidResponse = await freshPage.goto('/t/invalid-garbage-token');
      expect(invalidResponse?.status()).toBe(410);
    } finally {
      await freshContext.close();
    }
  });
});
