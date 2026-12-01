import { test, expect } from '@playwright/test';
import { LICENSE_BASE_URL, seedLicense, restoreLicense, daysFromToday } from './licenseE2E';

// Runs against the dedicated license server on 3002 (drill row).
test.use({ baseURL: LICENSE_BASE_URL });
test.describe.configure({ mode: 'serial' });

test.describe('checkout blocked when license is locked', () => {
  test.afterAll(async () => {
    await restoreLicense();
  });

  test('locked from the start → customer sees the call-the-restaurant lock, never a silent hang', async ({ page }) => {
    test.setTimeout(120000);
    await seedLicense({ active: false, plan_expiry: daysFromToday(-10) });

    // Home shows the banner variant (HomeClient): menu stays browsable with a
    // "not accepting orders" alert; the full page lock only replaces checkout.
    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    const banner = page
      .locator('[role="alert"]')
      .filter({ hasText: 'is not accepting online orders right now' });
    await expect(banner.getByText(/call us to place an order/i)).toBeVisible({ timeout: 30000 });
    await expect(banner.getByRole('link', { name: /Call \d/ })).toBeVisible();
  });

  test('locked → the /checkout route itself shows the lock instead of a silent hang', async ({ page }) => {
    test.setTimeout(120000);
    await seedLicense({ active: false, plan_expiry: daysFromToday(-10) });

    await page.goto('/checkout', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await expect(page.locator('h1', { hasText: 'temporarily unavailable' })).toBeVisible({ timeout: 30000 });
    await expect(page.getByText(/call us directly to place your order/i)).toBeVisible();
  });
});
