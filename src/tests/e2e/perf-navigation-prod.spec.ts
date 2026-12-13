import { test, expect } from '@playwright/test';
import { mintAdminToken } from './authTokens';

test.describe('Performance: Navigation, Caching & Script Gating (Prod)', () => {
  test('T3.3: Google Maps script is NOT loaded when checkout map is not opened', async ({ page }) => {
    const mapsRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('maps.googleapis.com')) {
        mapsRequests.push(req.url());
      }
    });

    await page.addInitScript(() => {
      localStorage.setItem(
        'resto_cart_v2',
        JSON.stringify([
          {
            id: 'perf-test-item',
            name: 'Cold Coffee',
            price: 120,
            quantity: 1,
            category: 'Beverages',
            tags: [],
            is_available: true,
          },
        ])
      );
    });

    await page.goto('/checkout', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('form, [data-testid="checkout-form"]').first()).toBeVisible({ timeout: 15000 });
    expect(mapsRequests.length).toBe(0);
  });

  test('T1.4: Route skeletons display aria-busy during slow network navigation', async ({ page }) => {
    // Intercept /track: abort the prefetch so no cached route data exists, and delay the actual nav RSC
    await page.route('**/track**', async (route) => {
      const headers = route.request().headers();
      const isPrefetch = headers['next-router-prefetch'] === '1' || route.request().url().includes('prefetch');

      if (isPrefetch) {
        // Drop background prefetch to ensure we test on-demand navigation
        await route.abort();
      } else {
        // Slow down real navigation by 800ms
        await new Promise((resolve) => setTimeout(resolve, 800));
        await route.continue();
      }
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const trackLink = page.locator('a[href="/track"]').first();
    await expect(trackLink).toBeVisible({ timeout: 10000 });
    await trackLink.click();

    // Verify skeleton with aria-busy="true" is visible while RSC is in flight
    await expect(page.locator('[aria-busy="true"]')).toBeVisible({ timeout: 2000 });

    // Verify skeleton disappears and destination content is visible after RSC resolves
    await expect(page.locator('[aria-busy="true"]')).toBeHidden({ timeout: 10000 });
    await expect(page).toHaveURL(/\/track/);
  });

  test('T1.2: Fast repeat navigation serves from router cache (zero new RSC requests)', async ({ page }) => {
    const rscRequests: Record<string, number> = {};
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.searchParams.has('_rsc') || req.headers()['rsc'] === '1') {
        const path = url.pathname;
        rscRequests[path] = (rscRequests[path] || 0) + 1;
      }
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const trackLink = page.locator('a[href="/track"]').first();
    await expect(trackLink).toBeVisible({ timeout: 10000 });
    await trackLink.click();
    await expect(page).toHaveURL(/\/track/);

    const homeRscBeforeReturn = rscRequests['/'] || 0;
    const homeLink = page.locator('a[href="/"]').first();
    await expect(homeLink).toBeVisible({ timeout: 10000 });
    await homeLink.click();
    await expect(page).toHaveURL(/\/$/);

    const homeRscAfterReturn = rscRequests['/'] || 0;
    expect(homeRscAfterReturn - homeRscBeforeReturn).toBe(0);
  });

  test('T1.1: Content swap occurs immediately (<150ms) after RSC payload delivery', async ({ page, context }) => {
    const token = await mintAdminToken();
    await context.addCookies([
      {
        name: '__Host-admin_session',
        value: token,
        url: 'http://localhost:3000',
        httpOnly: true,
        secure: true,
        sameSite: 'Strict',
      },
    ]);

    await page.goto('/admin/orders', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('a[href="/admin/menu"]').first()).toBeVisible({ timeout: 15000 });

    let rscDeliveredAt = 0;
    await page.route((url) => url.pathname.includes('/admin/menu'), async (route) => {
      rscDeliveredAt = Date.now();
      await route.continue();
    });

    const menuLink = page.locator('a[href="/admin/menu"]').first();
    await menuLink.click();

    await page.locator('text=Menu Management').or(page.locator('text=Add Dish')).first().waitFor({ state: 'visible', timeout: 15000 });

    if (rscDeliveredAt > 0) {
      const paintDelay = Date.now() - rscDeliveredAt;
      expect(paintDelay).toBeLessThan(150);
    }
  });
});
