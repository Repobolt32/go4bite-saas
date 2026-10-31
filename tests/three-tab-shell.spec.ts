import { test, expect, type Page } from '@playwright/test';

const bottomNav = (page: Page) => page.getByRole('navigation', { name: 'Customer navigation' });
const tab = (page: Page, name: 'Home' | 'Menu' | 'Cart') =>
  bottomNav(page).getByRole('button', { name: new RegExp(name, 'i') });
const addButtons = (page: Page) =>
  page.locator('button[aria-label^="Add "][aria-label$=" to cart"]');

test.describe('three-tab shell — behavioral acceptance', () => {
  test('B2: Home is the default feed with no dark hero', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('main')).toBeVisible();
    await expect(tab(page, 'Home')).toHaveAttribute('aria-current', 'page');
    await expect(addButtons(page).first()).toBeVisible();
    await expect(page.locator('.bento-card').first()).toBeVisible();
    await expect(page.locator('a[href="/checkout"]')).toHaveCount(0);
  });

  test('B3: Menu tab renders category controls and the grid', async ({ page }) => {
    await page.goto('/');
    await tab(page, 'Menu').click();
    await expect(page.getByRole('main').locator('.bento-card').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'All', exact: true }).first()).toBeVisible();
  });

  test('B4: badge, cart tab, remove, empty state, and checkout handoff', async ({ page }) => {
    await page.goto('/');

    const add = addButtons(page).first();
    await add.waitFor();
    await add.click();
    await expect(tab(page, 'Cart')).toContainText('1');
    await expect(page.locator('a[href="/checkout"]')).toBeVisible();

    await tab(page, 'Cart').click();
    await expect(page.getByRole('main').getByRole('heading', { name: 'Your Cart' })).toBeVisible();
    await expect(page.getByRole('main').locator('.bento-card')).toHaveCount(0);

    await page.getByRole('button', { name: /^Remove .+ from cart$/ }).click();
    await expect(page.getByText('Your cart is empty.')).toBeVisible();

    await page.getByRole('button', { name: 'Browse Menu' }).click();
    await expect(tab(page, 'Menu')).toHaveAttribute('aria-current', 'page');

    await addButtons(page).first().click();
    await page.locator('a[href="/checkout"]').click();
    await page.waitForURL('**/checkout');
    await expect(page.getByText('Your cart is empty.')).toHaveCount(0);

    await page.reload();
    await expect(page.getByText('Your cart is empty.')).toHaveCount(0);
  });

  test('B5: desktop keeps the category rail inside the shell', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.goto('/');
    await tab(page, 'Menu').click();
    await expect(page.getByRole('navigation', { name: 'Category navigation' })).toBeVisible();
  });
});
