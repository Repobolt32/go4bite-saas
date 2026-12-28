import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { ensureE2EMenu, SEED_MENU_ITEMS, SEED_CATEGORIES } from './e2eMenuSeed';

// Verifies the Razorpay checkout CSP fix end-to-end:
// 1. checkout.js is no longer blocked by CSP and loads (200)
// 2. The Pay button unlocks once the SDK signals readiness (isRazorpayReady gate)
// 3. The payment modal iframe opens without CSP violations
// 4. The checkout SDK is no longer injected on rider routes (scope leak removed)

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TEST_PHONE = `9555${Date.now().toString().slice(-7)}`;
const RAZORPAY_KEY_ID = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
const RAZORPAY_SKIP_REASON =
  'requires RAZORPAY_* test keys (NEXT_PUBLIC_RAZORPAY_KEY_ID, RAZORPAY_KEY_ID/SECRET)';
const RESTO_LAT = 24.79;
const RESTO_LNG = 85.01;

let cartItem: {
  id: string;
  name: string;
  price: number;
  category: string;
  tags: string[];
  is_available: boolean;
  quantity: number;
};

async function collectCspViolations(page: import('@playwright/test').Page): Promise<string[]> {
  const violations: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /Content Security Policy|violates/i.test(msg.text())) {
      violations.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    if (/Content Security Policy|violates/i.test(err.message)) violations.push(err.message);
  });
  return violations;
}

async function seedCartAndLocation(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript((item) => {
    localStorage.setItem('resto_cart_v2', JSON.stringify([item]));
  }, cartItem);
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: RESTO_LAT, longitude: RESTO_LNG });
}

test.beforeAll(async () => {
  await ensureE2EMenu(supabase);

  cartItem = {
    id: SEED_MENU_ITEMS[0].id,
    name: SEED_MENU_ITEMS[0].name,
    price: SEED_MENU_ITEMS[0].price,
    category: SEED_CATEGORIES[0].name,
    tags: [],
    is_available: true,
    quantity: 2,
  };
});

test.afterAll(async () => {
  // Best-effort cleanup of any order rows created by the modal test
  const { data: orders } = await supabase
    .from('orders')
    .select('id')
    .eq('customer_phone', TEST_PHONE);

  for (const order of orders ?? []) {
    await supabase.from('order_items').delete().eq('order_id', order.id);
    await supabase.from('orders').delete().eq('id', order.id);
  }
});

test.describe('Razorpay checkout CSP fix', () => {
  // Fills the required fields and runs the click-triggered location detection
  // so formData.lat/lng populate and the Pay button's location gate releases.
  // The hidden input[name="lat"] renders only when lat/lng are set, regardless
  // of whether the flow ends in "Location Verified" or the fee-warning path.
  async function unlockLocationGate(page: import('@playwright/test').Page): Promise<void> {
    // Required identity fields: without these the submit click dies in
    // native form validation and the modal never opens (TEST_PHONE doubles
    // as the lookup key for the post-payment order assertion).
    await page.fill('#customer-name', 'E2E Test User');
    await page.fill('#customer-phone', TEST_PHONE);
    await page.getByTestId('delivery-location-row').click();
    await expect(page.getByTestId('add-address-sheet')).toBeVisible();
    await page.fill('#delivery-address', 'E2E Test Flat, Test Street, Near Landmark');
    await page.getByTestId('use-current-location-btn').click();
    await page.waitForSelector('input[name="lat"]', { state: 'attached', timeout: 30000 });
    await page.getByTestId('address-sheet-close').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();
  }

  test('checkout SDK loads and Pay button unlocks once ready', async ({ page }) => {
    test.skip(!RAZORPAY_KEY_ID, RAZORPAY_SKIP_REASON);
    const violations = await collectCspViolations(page);

    const sdkResponse = page.waitForResponse(
      (res) => res.url().includes('checkout.razorpay.com/v1/checkout.js'),
      { timeout: 45000 }
    );

    await seedCartAndLocation(page);
    await page.goto('/checkout');

    // If CSP still blocked the SDK this wait would time out
    const res = await sdkResponse;
    expect(res.status()).toBe(200);

    // Release the lat/lng gate (click-triggered detection)
    await unlockLocationGate(page);

    // isRazorpayReady gate: button only enabled after SDK onLoad fires
    const payButton = page.locator('button[type="submit"]');
    await expect(payButton).toBeEnabled({ timeout: 20000 });

    expect(violations).toEqual([]);
  });

  test('payment modal opens without CSP violations', async ({ page }) => {
    test.skip(!RAZORPAY_KEY_ID, RAZORPAY_SKIP_REASON);
    test.setTimeout(150000);
    const violations = await collectCspViolations(page);

    const sdkResponse = page.waitForResponse(
      (res) => res.url().includes('checkout.razorpay.com/v1/checkout.js'),
      { timeout: 45000 }
    );

    await seedCartAndLocation(page);
    await page.goto('/checkout');
    await sdkResponse;

    await unlockLocationGate(page);

    const payButton = page.locator('button[type="submit"]');
    await expect(payButton).toBeEnabled({ timeout: 20000 });
    await payButton.click();

    // Seed cart price can drift from the server's DB price — consent to the
    // price-change modal if checkout raises it, or the iframe never opens
    // (same pattern as cod-happy-path).
    const priceConfirm = page.locator('[data-testid="price-confirm"]');
    await priceConfirm.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (await priceConfirm.isVisible().catch(() => false)) await priceConfirm.click();

    // The fix's end goal: Razorpay modal iframe actually renders
    const modal = page.locator('iframe[src*="razorpay"]');
    await expect(modal).toBeVisible({ timeout: 60000 });

    expect(violations).toEqual([]);
  });

  test('rider routes no longer receive the checkout SDK', async ({ page }) => {
    let sdkRequested = false;
    page.on('request', (req) => {
      if (req.url().includes('checkout.razorpay.com')) sdkRequested = true;
    });

    await page.goto('/rider/login');
    await page.waitForTimeout(4000);

    expect(sdkRequested).toBe(false);
  });
});
