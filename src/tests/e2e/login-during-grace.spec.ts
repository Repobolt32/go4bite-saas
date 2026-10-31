import { test, expect } from '@playwright/test';
import { LICENSE_BASE_URL, seedLicense, restoreLicense, daysFromToday, loginAsOwner } from './licenseE2E';

// Runs against the dedicated license server on 3002 (drill row).
test.use({ baseURL: LICENSE_BASE_URL });
test.describe.configure({ mode: 'serial' });

test.describe('owner login during grace', () => {
  test.beforeAll(async () => {
    await seedLicense({ active: true, plan_expiry: daysFromToday(-1) });
  });

  test.afterAll(async () => {
    await restoreLicense();
  });

  test('expired-within-grace → owner logs in and reaches the dashboard', async ({ page }) => {
    test.setTimeout(120000);
    await loginAsOwner(page);
    await expect(page.locator('text=Owner Dashboard')).toBeVisible({ timeout: 30000 });
  });
});
