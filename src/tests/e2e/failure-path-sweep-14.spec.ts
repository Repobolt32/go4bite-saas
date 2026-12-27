import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';

/**
 * 1.4 distance service unavailable — runs against a keyless dev server
 * (GOOGLE_MAPS_API_KEY empty on :3001), so getGoogleMapsRouteData is null.
 * SHOULD-BE: client warns but accepts coords; SERVER rejects the submit —
 * never an order with fee 0.
 */

test.use({ baseURL: 'http://localhost:3001' });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const uniqPhone = (prefix: string) => `${prefix}${Date.now().toString().slice(-8)}`;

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

async function ordersByPhone(phone: string) {
  const { data } = await supabase.from('orders').select('id').eq('customer_phone', phone);
  return data ?? [];
}

test.describe('1.4 distance service unavailable (keyless server)', () => {
  test('submit is rejected server-side, never accepted with fee 0', async ({ page, context }) => {
    test.setTimeout(150000);
    const phone = uniqPhone('93');
    try {
      await context.grantPermissions(['geolocation']);
      await page.goto('/');
      await page.waitForSelector('button[aria-label^="Add"]', { timeout: 60000 });
      await page.locator('button[aria-label^="Add"]').first().click();
      await page.waitForSelector('a[href="/checkout"]', { timeout: 15000 });
      await page.click('a[href="/checkout"]');
      // The keyless server compiles this route on first hit; dev-cold
      // compilation of / alone has been observed at 26-40s on this box.
      await page.waitForURL('/checkout', { timeout: 60000 });
      await page.waitForSelector('#customer-name', { timeout: 15000 });
      await page.fill('#customer-name', 'Sweep 1.4');
      await page.fill('#customer-phone', phone);
      await page.getByTestId('delivery-location-row').click();
      await expect(page.getByTestId('add-address-sheet')).toBeVisible();
      await page.fill('#delivery-address', '456 Sweep Road, Test City');
      // ~5km north of the restaurant: inside the 10km delivery radius but
      // far outside the 0.0002° proximity override, so the server really
      // calls Google (keyless → null route). Pinning the resto coords
      // themselves trips the override and never exercises the outage path.
      await stubGeolocation(page, 24.8425, 85.01);
      await page.getByTestId('use-current-location-btn').click();
      // Client soft-warns but accepts the pin (never a dead end).
      await expect(page.getByTestId('location-status')).toContainText(/Location Verified \(In Range\)/i, {
        timeout: 30000,
      });
      await expect(page.locator('input[name="lat"]')).toHaveCount(1);
      await page.getByTestId('address-sheet-close').click();
      await expect(page.getByTestId('add-address-sheet')).toBeHidden();
      // Server is the gate: rejects instead of writing a zero-fee order.
      await page.locator('button:has-text("Cash on Delivery")').click();
      await expect(page.locator('text=/unable to calculate delivery route/i')).toBeVisible({ timeout: 60000 });
      expect(page.url()).toContain('/checkout');
      expect(page.url()).not.toContain('/checkout/success');
      expect(await ordersByPhone(phone)).toHaveLength(0);
    } finally {
      const rows = await ordersByPhone(phone);
      for (const row of rows) {
        await supabase.from('order_items').delete().eq('order_id', row.id);
        await supabase.from('orders').delete().eq('id', row.id);
      }
    }
  });
});
