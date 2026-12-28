import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { ensureE2EMenu, SEED_CATEGORIES, SEED_MENU_ITEMS } from './e2eMenuSeed';

/**
 * Phase 2 STATE/UX Playwright repros (OpenBug.md).
 *
 * Each test encodes the FIXED contract and MUST FAIL pre-fix.
 * Failing = bug CONFIRMED by execution (not just code inspection).
 *
 * - 1.1 Location denied: denied geolocation must leave coords empty +
 *       submit disabled + map shown (today: resto coords seeded + fee 0,
 *       submit stays enabled).
 * - 1.2 Geolocation unsupported: map + drag-pin fallback must appear
 *       (today: only an error string, dead end).
 * - 3.3 Payment retry: dismiss + retry must reuse a single order row
 *       (today: every submit creates a NEW row, orphaning the first).
 * - 7.3 Backgrounded mid-payment: return must not leave a stuck loading
 *       overlay (today: overlay never resets when the popup dies silent).
 * - 7.4 Stale deploy: submit from a stale bundle must show explicit
 *       refresh guidance (today: generic errors, zero version detection).
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const RAZORPAY_KEY_ID = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
const RAZORPAY_SKIP_REASON =
  'requires RAZORPAY_* test keys (online payment is disabled without them)';

test.beforeAll(async () => {
  await ensureE2EMenu(supabase);
});

const FAKE_CART = [
  {
    id: SEED_MENU_ITEMS[0].id,
    name: SEED_MENU_ITEMS[0].name,
    price: SEED_MENU_ITEMS[0].price,
    quantity: 1,
    category: SEED_CATEGORIES[0].name,
    tags: [],
    is_available: true,
  },
];

async function seedCartAndCheckout(page: Page) {
  await page.goto('/');
  await page.evaluate((items) => {
    localStorage.setItem('resto_cart_v2', JSON.stringify(items));
  }, FAKE_CART);
  await page.goto('/checkout');
  await page.waitForSelector('#customer-name', { timeout: 15000 });
}

async function fillContact(page: Page, phone: string) {
  await page.fill('#customer-name', 'State UX Repro');
  await page.fill('#customer-phone', phone);
  await page.getByTestId('delivery-location-row').click();
  await expect(page.getByTestId('add-address-sheet')).toBeVisible();
  await page.fill('#delivery-address', '456 Repro Road, Test City');
}

/** Force every geolocation call to invoke the error callback (denied). */
async function stubGeolocationDenied(page: Page) {
  await page.evaluate(() => {
    const err = { code: 1, message: 'Permission denied', PERMISSION_DENIED: 1 } as GeolocationPositionError;
    navigator.geolocation.getCurrentPosition = (_s, e) => {
      if (e) e(err);
    };
    navigator.geolocation.watchPosition = (_s, e) => {
      if (e) e(err);
      return 1;
    };
    navigator.geolocation.clearWatch = () => {};
  });
}

/** Geolocation success near (but not on) the restaurant to avoid the proximity guard. */
async function stubGeolocationSuccess(page: Page) {
  const lat = Number(process.env.NEXT_PUBLIC_RESTO_LAT ?? 24.7975) + 0.01;
  const lng = Number(process.env.NEXT_PUBLIC_RESTO_LNG ?? 85.01) + 0.01;
  await page.evaluate(({ lat, lng }) => {
    const mockPosition = {
      coords: {
        latitude: lat,
        longitude: lng,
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
  }, { lat, lng });
}

/** Replace the Razorpay SDK with a fake. mode=dismiss calls ondismiss; silent never calls back. */
async function stubRazorpaySdk(page: Page, mode: 'dismiss' | 'silent') {
  await page.route('https://checkout.razorpay.com/**', async (route) => {
    const body = mode === 'dismiss'
      ? `window.__rzpCalls=[];window.Razorpay=function(o){window.__rzpCalls.push(o);this.on=function(){};this.open=function(){var m=o&&o.modal&&o.modal.ondismiss;if(m)setTimeout(m,300);};};`
      : `window.__rzpCalls=[];window.Razorpay=function(o){window.__rzpCalls.push(o);this.on=function(){};this.open=function(){};};`;
    await route.fulfill({ contentType: 'application/javascript', body });
  });
}

async function ordersByPhone(phone: string) {
  const { data } = await supabase.from('orders').select('id').eq('customer_phone', phone);
  return data ?? [];
}

async function cleanupOrdersByPhone(phone: string) {
  const rows = await ordersByPhone(phone);
  for (const row of rows) {
    await supabase.from('order_items').delete().eq('order_id', row.id);
    await supabase.from('orders').delete().eq('id', row.id);
  }
}

test.describe('Phase 2 STATE/UX repros', () => {
  test('1.1 denied geolocation leaves coords empty, submit disabled, map shown', async ({ page }) => {
    test.setTimeout(60000);
    await seedCartAndCheckout(page);
    await fillContact(page, '9000000001');
    await stubGeolocationDenied(page);
    await page.getByTestId('use-current-location-btn').click();
    await expect(page.getByTestId('location-status')).toContainText(/failed|denied|blocked|drag/i, { timeout: 15000 });

    // FIXED: no coords harvested from a denied fix
    await expect(page.locator('input[name="lat"]')).toHaveCount(0);
    // Map fallback still offered for a manual pin
    await expect(page.locator('text=Drag the pin to adjust your exact location')).toBeVisible();
    await page.getByTestId('address-sheet-close').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();
    // FIXED: submit stays disabled without a verified location
    await expect(page.locator('button:has-text("Cash on Delivery")')).toBeDisabled();
  });

  test('1.2 unsupported geolocation shows map + drag-pin fallback', async ({ page }) => {
    test.setTimeout(60000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'geolocation', {
        value: undefined,
        configurable: true,
        writable: true,
      });
    });
    await seedCartAndCheckout(page);
    await fillContact(page, '9000000002');
    await page.getByTestId('use-current-location-btn').click();
    await expect(page.getByTestId('location-status')).not.toBeEmpty({ timeout: 15000 });

    // FIXED: manual map fallback instead of a dead-end error string
    await expect(page.locator('text=Drag the pin to adjust your exact location')).toBeVisible({ timeout: 15000 });
  });

  test('3.3 dismiss + retry reuses a single order row', async ({ page }) => {
    test.skip(!RAZORPAY_KEY_ID, RAZORPAY_SKIP_REASON);
    test.setTimeout(90000);
    const phone = `91${Date.now().toString().slice(-8)}`;
    await stubRazorpaySdk(page, 'dismiss');
    await page.goto('/');
    await page.waitForSelector('button[aria-label^="Add"]', { timeout: 15000 });
    await page.locator('button[aria-label^="Add"]').first().click();
    await page.waitForSelector('a[href="/checkout"]', { timeout: 10000 });
    await page.click('a[href="/checkout"]');
    await page.waitForURL('/checkout', { timeout: 10000 });
    await fillContact(page, phone);
    await stubGeolocationSuccess(page);
    await page.getByTestId('use-current-location-btn').click();
    await expect(page.locator('input[name="lat"]')).toHaveCount(1, { timeout: 15000 });
    await page.getByTestId('address-sheet-close').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();

    const payButton = page.locator('button[type="submit"]');
    await expect(payButton).toBeEnabled({ timeout: 20000 });
    await payButton.click();
    // First attempt: order created, popup dismissed by the stub
    await expect(payButton).toBeEnabled({ timeout: 20000 });
    await payButton.click();
    await page.waitForTimeout(3000);

    // FIXED: retry reuses the first order instead of orphaning it
    const rows = await ordersByPhone(phone);
    await cleanupOrdersByPhone(phone);
    expect(rows.length).toBe(1);
  });

  test('7.3 returning after background mid-payment leaves no stuck overlay', async ({ page }) => {
    test.skip(!RAZORPAY_KEY_ID, RAZORPAY_SKIP_REASON);
    test.setTimeout(90000);
    const phone = `92${Date.now().toString().slice(-8)}`;
    await stubRazorpaySdk(page, 'silent');
    await page.goto('/');
    await page.waitForSelector('button[aria-label^="Add"]', { timeout: 15000 });
    await page.locator('button[aria-label^="Add"]').first().click();
    await page.waitForSelector('a[href="/checkout"]', { timeout: 10000 });
    await page.click('a[href="/checkout"]');
    await page.waitForURL('/checkout', { timeout: 10000 });
    await fillContact(page, phone);
    await stubGeolocationSuccess(page);
    await page.getByTestId('use-current-location-btn').click();
    await expect(page.locator('input[name="lat"]')).toHaveCount(1, { timeout: 15000 });
    await page.getByTestId('address-sheet-close').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();

    const payButton = page.locator('button[type="submit"]');
    await expect(payButton).toBeEnabled({ timeout: 20000 });
    await payButton.click();
    // Proves submit reached the popup stage (past the client-key guard)
    await expect(page.locator('text=Securing Order')).toBeVisible({ timeout: 20000 });

    // Simulate backgrounding the tab mid-payment, then returning
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

    // FIXED: dead popup detected on return â€” overlay clears, form usable
    await expect(page.locator('text=Securing Order')).toBeHidden({ timeout: 15000 });
    await expect(payButton).toBeEnabled({ timeout: 10000 });
    await cleanupOrdersByPhone(phone);
  });

  test('7.4 stale bundle submit shows explicit refresh guidance', async ({ page }) => {
    test.setTimeout(60000);
    await seedCartAndCheckout(page);
    await fillContact(page, '9000000005');
    // Server has since deployed a newer bundle
    await page.route('**/api/version', async (route) => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ buildId: 'stale-repro-newer-bundle' }),
      });
    });
    await stubGeolocationSuccess(page);
    await page.getByTestId('use-current-location-btn').click();
    await expect(page.locator('input[name="lat"]')).toHaveCount(1, { timeout: 15000 });
    await page.getByTestId('address-sheet-close').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();
    await page.locator('button:has-text("Cash on Delivery")').click();
    // FIXED: explicit refresh guidance, not a generic error
    await expect(page.locator('text=/refresh.*(version|update|newer)|newer.*refresh/i')).toBeVisible({ timeout: 15000 });
  });
});
