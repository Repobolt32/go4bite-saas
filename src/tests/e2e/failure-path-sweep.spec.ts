import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { ensureE2EMenu } from './e2eMenuSeed';
import { mintAdminToken, adminSessionCookie } from './authTokens';

/**
 * Failure-path E2E sweep (mock-only, no fixes) â€” failure-path-test-plan.md.
 * Live browser + real Supabase. Each test encodes the SHOULD-BE contract.
 * PASS = traced clean (kept as regression cover).
 * FAIL = stop, report, user decides real bug vs bad mock.
 *
 * Covers: 1.3, 1.5, 1.6, 2.5a, 2.5b, 4.1, 4.3, 4.4, 7.1, 7.2.
 * (1.4 lives in failure-path-sweep-14.spec.ts: it needs a keyless server.)
 */

// This file mutates GLOBAL state (app_settings.delivery_enabled in 1.5/1.6,
// a menu price in 4.4). fullyParallel would run those toggles in one worker
// while sibling tests locate/verify/checkout in another — observed in the
// 2026-10-03 full run: 2.5a/2.5b/7.1/7.2 all died on "delivery is off" while
// 1.6 held the toggle (T-027 remnant 3). Keep the sweep sequential.
test.describe.configure({ mode: 'serial' });


const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const uniqPhone = (prefix: string) => `${prefix}${Date.now().toString().slice(-8)}`;

test.beforeAll(async () => {
  await ensureE2EMenu(supabase);
});

async function stubGeolocation(page: Page, latitude: number, longitude: number) {
  await page.evaluate(
    ([lat, lng]) => {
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
    },
    [latitude, longitude] as const,
  );
}

// ~1.1km north of the restaurant: in range, but outside the 50m proximity
// override that requires a verifiable address.
const RESTO_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT || 24.7975);
const RESTO_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG || 85.01);
const GEO_NEAR = { latitude: RESTO_LAT + 0.01, longitude: RESTO_LNG } as const;
// Patna Junction â€” ~90km road distance, far beyond the 10km default radius.
const GEO_FAR = { latitude: 25.6013, longitude: 85.1437 } as const;

async function seedCartCheckout(page: Page) {
  await page.goto('/');
  await page.waitForSelector('button[aria-label^="Add"]', { timeout: 30000 });
  await page.locator('button[aria-label^="Add"]').first().click();
  await page.waitForSelector('a[href="/checkout"]', { timeout: 15000 });
  await page.click('a[href="/checkout"]');
  await page.waitForURL('/checkout', { timeout: 15000 });
  await page.waitForSelector('#customer-name', { timeout: 15000 });
}

async function fillContact(page: Page, name: string, phone: string) {
  await page.fill('#customer-name', name);
  await page.fill('#customer-phone', phone);
  await page.getByTestId('delivery-location-row').click();
  await expect(page.getByTestId('add-address-sheet')).toBeVisible();
  await page.fill('#delivery-address', '456 Sweep Road, Test City');
}

async function detectLocation(page: Page) {
  await page.getByTestId('use-current-location-btn').click();
}

async function expectLocationVerified(page: Page) {
  await expect
    .poll(
      async () => {
        const el = page.getByTestId('location-status');
        const text = ((await el.textContent().catch(() => '')) || '').toLowerCase();
        if (text.includes("don't deliver")) return 'out-of-range';
        if (text.includes('fee will be confirmed')) return 'warning';
        if (text.includes('verified') || text.includes('in range')) return 'verified';
        return text.slice(0, 80);
      },
      { timeout: 30000, intervals: [500] },
    )
    .toBe('verified');
  await page.getByTestId('address-sheet-close').click();
  await expect(page.getByTestId('add-address-sheet')).toBeHidden();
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

async function cartCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    try {
      const raw = localStorage.getItem('resto_cart_v2');
      const items = raw ? JSON.parse(raw) : [];
      return Array.isArray(items) ? items.length : 0;
    } catch {
      return -1;
    }
  });
}

async function loginAdmin(context: BrowserContext) {
  const token = await mintAdminToken();
  await context.addCookies([
    adminSessionCookie(token),
  ]);
}

test.describe('failure-path sweep: customer location & cart', () => {
  test('1.3 far pin is rejected, coords cleared, COD blocked', async ({ page, context }) => {
    test.setTimeout(120000);
    await context.grantPermissions(['geolocation']);
    await seedCartCheckout(page);
    const phone = uniqPhone('93');
    await fillContact(page, 'Sweep 1.3', phone);
    await stubGeolocation(page, GEO_FAR.latitude, GEO_FAR.longitude);
    await detectLocation(page);
    await expect(page.getByTestId('location-status')).toContainText(/don't deliver in this area/i, {
      timeout: 30000,
    });
    await expect(page.locator('input[name="lat"]')).toHaveCount(0);
    await page.getByTestId('address-sheet-close').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();
    await expect(page.locator('button:has-text("Cash on Delivery")')).toBeDisabled();
  });

  test('1.5 restaurant offline mid-checkout rejects, cart preserved', async ({ page, context }) => {
    test.setTimeout(120000);
    const phone = uniqPhone('94');
    let prevEnabled: boolean | null = null;
    try {
      const { data: appSettings } = await supabase
        .from('app_settings')
        .select('delivery_enabled')
        .eq('id', 'global')
        .single();
      prevEnabled = appSettings?.delivery_enabled ?? true;
      await context.grantPermissions(['geolocation']);
      await seedCartCheckout(page);
      await fillContact(page, 'Sweep 1.5', phone);
      await stubGeolocation(page, GEO_NEAR.latitude, GEO_NEAR.longitude);
      await detectLocation(page);
      await expectLocationVerified(page);
      // Owner goes offline while the cart is full.
      await supabase.from('app_settings').update({ delivery_enabled: false }).eq('id', 'global');
      await page.locator('button:has-text("Cash on Delivery")').click();
      await expect(page.locator('div.bg-red-50', { hasText: /currently unavailable|disabled/i })).toBeVisible({ timeout: 30000 });
      expect(page.url()).toContain('/checkout');
      expect(await ordersByPhone(phone)).toHaveLength(0);
      expect(await cartCount(page)).toBeGreaterThan(0);
    } finally {
      await supabase.from('app_settings').update({ delivery_enabled: prevEnabled ?? true }).eq('id', 'global');
      await cleanupOrdersByPhone(phone);
    }
  });

  test('1.6 delivery disabled refuses location detection', async ({ page, context }) => {
    test.setTimeout(120000);
    const phone = uniqPhone('95');
    let prevEnabled: boolean | null = null;
    try {
      const { data: appSettings } = await supabase
        .from('app_settings')
        .select('delivery_enabled')
        .eq('id', 'global')
        .single();
      prevEnabled = appSettings?.delivery_enabled ?? true;
      await context.grantPermissions(['geolocation']);
      await seedCartCheckout(page);
      await fillContact(page, 'Sweep 1.6', phone);
      await stubGeolocation(page, GEO_NEAR.latitude, GEO_NEAR.longitude);
      await supabase.from('app_settings').update({ delivery_enabled: false }).eq('id', 'global');
      await detectLocation(page);
      await expect(page.getByTestId('location-status')).toContainText(/delivery is off/i, { timeout: 30000 });
      await expect(page.locator('input[name="lat"]')).toHaveCount(0);
    } finally {
      await supabase.from('app_settings').update({ delivery_enabled: prevEnabled ?? true }).eq('id', 'global');
      await cleanupOrdersByPhone(phone);
    }
  });

  test('2.5a rapid double-click on pay creates exactly one order', async ({ page, context }) => {
    test.setTimeout(150000);
    const phone = uniqPhone('96');
    try {
      await context.grantPermissions(['geolocation']);
      await seedCartCheckout(page);
      await fillContact(page, 'Sweep 2.5a', phone);
      await stubGeolocation(page, GEO_NEAR.latitude, GEO_NEAR.longitude);
      await detectLocation(page);
      await expectLocationVerified(page);
      const cod = page.locator('button:has-text("Cash on Delivery")');
      await expect(cod).toBeEnabled({ timeout: 30000 });
      await cod.dblclick();
      await page.waitForURL(/\/checkout\/success/, { timeout: 90000 });
      expect(await ordersByPhone(phone)).toHaveLength(1);
    } finally {
      await cleanupOrdersByPhone(phone);
    }
  });

  test('2.5b refresh mid-checkout then resubmit creates exactly one order', async ({ page, context }) => {
    test.setTimeout(120000);
    const phone = uniqPhone('97');
    try {
      await context.grantPermissions(['geolocation']);
      await seedCartCheckout(page);
      await fillContact(page, 'Sweep 2.5b', phone);
      await page.reload();
      await page.waitForSelector('#customer-name', { timeout: 15000 });
      // Cart (localStorage) must survive the refresh; nothing half-sent.
      expect(await cartCount(page)).toBeGreaterThan(0);
      expect(await ordersByPhone(phone)).toHaveLength(0);
      await fillContact(page, 'Sweep 2.5b', phone);
      await stubGeolocation(page, GEO_NEAR.latitude, GEO_NEAR.longitude);
      await detectLocation(page);
      await expectLocationVerified(page);
      await page.locator('button:has-text("Cash on Delivery")').click();
      await page.waitForURL(/\/checkout\/success/, { timeout: 60000 });
      expect(await ordersByPhone(phone)).toHaveLength(1);
    } finally {
      await cleanupOrdersByPhone(phone);
    }
  });
});

test.describe('failure-path sweep: owner & tracking', () => {
  test('4.1 order placed while dashboard closed is visible on open', async ({ page, context }) => {
    test.setTimeout(150000);
    const phone = uniqPhone('98');
    try {
      await context.grantPermissions(['geolocation']);
      await seedCartCheckout(page);
      await fillContact(page, 'Sweep 4.1', phone);
      await stubGeolocation(page, GEO_NEAR.latitude, GEO_NEAR.longitude);
      await detectLocation(page);
      await expectLocationVerified(page);
      await page.locator('button:has-text("Cash on Delivery")').click();
      await page.waitForURL(/\/checkout\/success/, { timeout: 60000 });
      const url = new URL(page.url());
      const orderId = url.searchParams.get('order_id') || '';
      expect(orderId.length).toBeGreaterThan(0);
      const { data: order } = await supabase
        .from('orders')
        .select('friendly_id')
        .eq('id', orderId)
        .single();
      await loginAdmin(context);
      await page.goto('/admin/orders');
      await page.waitForSelector('text=Owner Dashboard', { timeout: 30000 });
      const label: string = (order as { friendly_id?: string } | null)?.friendly_id || orderId.slice(0, 8);
      await expect(page.locator(`text=${label}`).first()).toBeVisible({ timeout: 30000 });
    } finally {
      await cleanupOrdersByPhone(phone);
    }
  });

  test('4.3 tracking page follows owner status advances in order', async ({ page, context }) => {
    test.setTimeout(150000);
    const phone = uniqPhone('99');
    let orderId = '';
    try {
      await context.grantPermissions(['geolocation']);
      await seedCartCheckout(page);
      await fillContact(page, 'Sweep 4.3', phone);
      await stubGeolocation(page, GEO_NEAR.latitude, GEO_NEAR.longitude);
      await detectLocation(page);
      await expectLocationVerified(page);
      await page.locator('button:has-text("Cash on Delivery")').click();
      await page.waitForURL(/\/checkout\/success/, { timeout: 60000 });
      orderId = new URL(page.url()).searchParams.get('order_id') || '';
      expect(orderId.length).toBeGreaterThan(0);
      await page.goto(`/track/order/${orderId}`);
      await page.waitForSelector('[data-testid="order-status-heading"]', { timeout: 30000 });
      const heading = page.locator('[data-testid="order-status-heading"]');
      for (const status of ['preparing', 'ready']) {
        await supabase.from('orders').update({ order_status: status }).eq('id', orderId);
        await expect(heading).toContainText(status, { timeout: 30000 });
      }
      await expect(heading).not.toContainText(/delivered|cancelled/i);
    } finally {
      if (orderId) {
        await supabase.from('order_items').delete().eq('order_id', orderId);
        await supabase.from('orders').delete().eq('id', orderId);
      } else {
        await cleanupOrdersByPhone(phone);
      }
    }
  });

  test('4.4 menu price edit keeps placed-order total', async ({ page, context }) => {
    test.setTimeout(150000);
    const phone = uniqPhone('90');
    let orderId = '';
    let menuItemId: string | null = null;
    let prevPrice: number | null = null;
    try {
      await context.grantPermissions(['geolocation']);
      await seedCartCheckout(page);
      await fillContact(page, 'Sweep 4.4', phone);
      await stubGeolocation(page, GEO_NEAR.latitude, GEO_NEAR.longitude);
      await detectLocation(page);
      await expectLocationVerified(page);
      await page.locator('button:has-text("Cash on Delivery")').click();
      await page.waitForURL(/\/checkout\/success/, { timeout: 60000 });
      orderId = new URL(page.url()).searchParams.get('order_id') || '';
      expect(orderId.length).toBeGreaterThan(0);
      const { data: order } = await supabase
        .from('orders')
        .select('total_amount, items')
        .eq('id', orderId)
        .single();
      const placedTotal = (order as { total_amount?: number } | null)?.total_amount;
      const items = (order as { items?: { id?: string }[] } | null)?.items ?? [];
      menuItemId = items[0]?.id ?? null;
      expect(menuItemId).toBeTruthy();
      const { data: menuItem } = await supabase.from('menu_items').select('price').eq('id', menuItemId).single();
      prevPrice = (menuItem as { price?: number } | null)?.price ?? null;
      // Owner edits the price while the order is in flight.
      await supabase.from('menu_items').update({ price: (prevPrice ?? 100) + 50 }).eq('id', menuItemId);
      await page.goto(`/track/order/${orderId}`);
      await page.waitForSelector('[data-testid="order-status-heading"]', { timeout: 30000 });
      const { data: reread } = await supabase.from('orders').select('total_amount').eq('id', orderId).single();
      expect((reread as { total_amount?: number } | null)?.total_amount).toBe(placedTotal);
    } finally {
      if (menuItemId && prevPrice !== null) {
        await supabase.from('menu_items').update({ price: prevPrice }).eq('id', menuItemId);
      }
      if (orderId) {
        await supabase.from('order_items').delete().eq('order_id', orderId);
        await supabase.from('orders').delete().eq('id', orderId);
      } else {
        await cleanupOrdersByPhone(phone);
      }
    }
  });
});

test.describe('failure-path sweep: connectivity', () => {
  test('7.1 slow-3G walk shows loading, no double submit', async ({ page, context }) => {
    test.setTimeout(180000);
    const phone = uniqPhone('91');
    // Warm up (compile pages) before throttling.
    await seedCartCheckout(page);
    try {
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        downloadThroughput: 50 * 1024,
        uploadThroughput: 50 * 1024,
        latency: 400,
      });
      await context.grantPermissions(['geolocation']);
      await page.goto('/checkout');
      await page.waitForSelector('#customer-name', { timeout: 90000 });
      await fillContact(page, 'Sweep 7.1', phone);
      await stubGeolocation(page, GEO_NEAR.latitude, GEO_NEAR.longitude);
      await detectLocation(page);
      await expectLocationVerified(page);
      const cod = page.locator('button:has-text("Cash on Delivery")');
      await expect(cod).toBeEnabled({ timeout: 90000 });
      await cod.click();
      await expect(page.locator('text=Securing Order')).toBeVisible({ timeout: 90000 });
      await page.waitForURL(/\/checkout\/success/, { timeout: 120000 });
      expect(await ordersByPhone(phone)).toHaveLength(1);
    } finally {
      const cdp = await context.newCDPSession(page).catch(() => null);
      await cdp?.send('Network.emulateNetworkConditions', {
        offline: false,
        downloadThroughput: -1,
        uploadThroughput: -1,
        latency: 0,
      }).catch(() => undefined);
      await cleanupOrdersByPhone(phone);
    }
  });

  test('7.2 offline checkout creates no ghost order, recovers online', async ({ page, context }) => {
    test.setTimeout(150000);
    const phone = uniqPhone('92');
    try {
      await context.grantPermissions(['geolocation']);
      await seedCartCheckout(page);
      await fillContact(page, 'Sweep 7.2', phone);
      await stubGeolocation(page, GEO_NEAR.latitude, GEO_NEAR.longitude);
      await detectLocation(page);
      await expectLocationVerified(page);
      await context.setOffline(true);
      expect(await cartCount(page)).toBeGreaterThan(0);
      await page.locator('button:has-text("Cash on Delivery")').click();
      await page.waitForTimeout(5000);
      // No ghost success while offline: still on checkout, zero rows.
      expect(page.url()).toContain('/checkout');
      expect(page.url()).not.toContain('/checkout/success');
      expect(await cartCount(page)).toBeGreaterThan(0);
      await context.setOffline(false);
      const cod = page.locator('button:has-text("Cash on Delivery")');
      await expect(cod).toBeEnabled({ timeout: 60000 });
      await cod.click();
      await page.waitForURL(/\/checkout\/success/, { timeout: 90000 });
      expect(await ordersByPhone(phone)).toHaveLength(1);
    } finally {
      await context.setOffline(false).catch(() => undefined);
      await cleanupOrdersByPhone(phone);
    }
  });
});
