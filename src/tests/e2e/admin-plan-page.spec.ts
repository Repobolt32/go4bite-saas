import { test, expect } from '@playwright/test';
import { LICENSE_BASE_URL, restoreLicense, loginAsOwner } from './licenseE2E';

// Runs against the dedicated license server on 3002 (drill row).
test.use({ baseURL: LICENSE_BASE_URL });
test.describe.configure({ mode: 'serial' });

test.describe('admin plan page statement', () => {
  test.beforeAll(async () => {
    await restoreLicense();
  });

  test('owner sees plan, usage and ₹ statement after real login', async ({ page }) => {
    test.setTimeout(120000);

    await loginAsOwner(page);

    await page.goto('/admin/plan', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await expect(page.getByTestId('plan-usage-panel')).toBeVisible({ timeout: 30000 });

    const planCard = page.getByTestId('plan-card');
    await expect(planCard).toContainText('Starter');
    await expect(planCard).toContainText('₹999 / month');
    await expect(planCard).toContainText('1 orders included');

    const usageCard = page.getByTestId('usage-card');
    await expect(usageCard).toContainText('orders this month');
    await expect(usageCard).toContainText(/Day \d+ of \d+/);

    const statement = page.getByTestId('statement-card');
    await expect(statement).toContainText('Plan — ₹999');
    await expect(statement).toContainText('× ₹2.50');
    await expect(statement).toContainText('Total due — ₹');
  });
});
