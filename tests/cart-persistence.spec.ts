import { test, expect, type Page } from '@playwright/test';
import { createE2EClient, ensureE2EMenu } from '../src/tests/e2e/e2eMenuSeed';

const BASE_URL = 'http://localhost:3000';

test.beforeAll(async () => {
  await ensureE2EMenu(createE2EClient());
});

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function getMenuItems(page: Page): Promise<{ name: string; addLabel: string }[]> {
  const addButtons = page.locator('button[aria-label^="Add "]');
  const timeoutMs = 20000;
  const startTime = Date.now();
  let lastLabelsJson = '';
  let consecutiveMatches = 0;

  while (Date.now() - startTime < timeoutMs) {
    const count = await addButtons.count();
    if (count > 0) {
      const labels = await addButtons.evaluateAll((els) =>
        els.map((el) => el.getAttribute('aria-label') || '').filter(Boolean)
      );
      if (labels.length > 0) {
        const json = JSON.stringify(labels);
        if (json === lastLabelsJson) {
          consecutiveMatches++;
          if (consecutiveMatches >= 2) {
            return labels
              .map((label) => ({
                addLabel: label,
                name: label.replace(/^Add /, '').replace(/ to cart$/, ''),
              }))
              .filter((entry) => entry.name.length > 0);
          }
        } else {
          lastLabelsJson = json;
          consecutiveMatches = 1;
        }
      } else {
        lastLabelsJson = '';
        consecutiveMatches = 0;
      }
    } else {
      lastLabelsJson = '';
      consecutiveMatches = 0;
    }
    await page.waitForTimeout(100);
  }

  throw new Error(`getMenuItems timed out after ${timeoutMs}ms waiting for two consecutive identical non-zero reads`);
}


test.describe('Bug #3: Cart Persistence Across Multiple Orders', () => {
  test('cart should persist after 5 order cycles (add â†’ checkout â†’ back â†’ repeat)', async ({ page }) => {
    test.setTimeout(120000);
    // Clear cart state before starting
    await page.goto(BASE_URL);
    await page.evaluate(() => localStorage.removeItem('resto_cart_v2'));

    let menuItems: { name: string; addLabel: string }[] = [];

    // Simulate 5 order cycles
    for (let cycle = 0; cycle < 5; cycle++) {
      console.log(`=== Order Cycle ${cycle + 1} ===`);

      // Go to menu
      await page.goto(BASE_URL);
      await page.waitForSelector('main', { timeout: 10000 });

      // Collect the clone's actual menu instead of hardcoded dish names
      if (menuItems.length === 0) {
        menuItems = await getMenuItems(page);
        expect(menuItems.length).toBeGreaterThan(0);
      }

      // Add item to cart (supports both initial "Add ... to cart" and stepper "Add one more ...")
      const item = menuItems[cycle % menuItems.length];
      const addBtn = page.getByRole('button', {
        name: new RegExp(`^Add (${escapeRegex(item.name)} to cart|one more ${escapeRegex(item.name)})$`),
      });

      // Center the button in viewport to avoid fixed bottom overlays (FloatingCart / CustomerBottomNav)
      await addBtn.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
      await expect(addBtn).toBeVisible({ timeout: 15000 });
      await expect(addBtn).toBeEnabled({ timeout: 15000 });
      await addBtn.click();

      // Verify item was added (button should change to quantity controls)
      await page.waitForTimeout(500);

      // Check localStorage
      const cartAfterAdd = await page.evaluate(() => {
        const cart = localStorage.getItem('resto_cart_v2');
        return cart ? JSON.parse(cart) : [];
      });
      console.log(`Cart after adding ${item.name}:`, cartAfterAdd.length, 'items');
      expect(cartAfterAdd.length).toBeGreaterThanOrEqual(1);

      // Navigate to checkout
      await page.goto(`${BASE_URL}/checkout`);
      await page.waitForTimeout(1000);

      // Check if cart is empty at checkout (THE BUG)
      const cartAtCheckout = await page.evaluate(() => {
        const cart = localStorage.getItem('resto_cart_v2');
        return cart ? JSON.parse(cart) : [];
      });

      console.log(`Cart at checkout (cycle ${cycle + 1}):`, cartAtCheckout.length, 'items');

      // THE BUG: Cart shows empty at checkout after multiple cycles
      if (cartAtCheckout.length === 0) {
        console.error(`âŒ BUG REPRODUCED at cycle ${cycle + 1}: Cart is empty at checkout!`);
      }

      // Verify checkout shows items (not "Your cart is empty")
      const emptyCartMessage = page.getByText('Your cart is empty.');
      const isCartEmpty = await emptyCartMessage.isVisible().catch(() => false);

      if (isCartEmpty) {
        console.error(`âŒ BUG CONFIRMED: "Your cart is empty" shown at checkout`);

        // Take screenshot for evidence
        await page.screenshot({ path: `tests/bug-evidence-cycle-${cycle + 1}.png` });
      }

      expect(cartAtCheckout.length).toBeGreaterThanOrEqual(1);
      expect(isCartEmpty).toBe(false);

      // Go back to menu for next cycle
      await page.goto(BASE_URL);
      await page.waitForTimeout(500);
    }
  });

  test('rapid add/remove operations should not corrupt cart', async ({ page }) => {
    test.setTimeout(120000);
    await page.goto(BASE_URL);
    await page.evaluate(() => localStorage.removeItem('resto_cart_v2'));

    const menuItems = await getMenuItems(page);
    expect(menuItems.length).toBeGreaterThan(0);

    // Rapidly add and remove items
    for (let i = 0; i < 10; i++) {
      const addBtn = page.getByRole('button', {
        name: new RegExp(`^Add (${escapeRegex(menuItems[0].name)} to cart|one more ${escapeRegex(menuItems[0].name)})$`),
      });
      await addBtn.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
      await addBtn.click();
      await page.waitForTimeout(100);

      const removeBtn = page.locator('button[aria-label^="Remove one "]').first();
      if (await removeBtn.isVisible().catch(() => false)) {
        await removeBtn.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
        await removeBtn.click();
        await page.waitForTimeout(100);
      }
    }

    // Check final state
    const cart = await page.evaluate(() => {
      const data = localStorage.getItem('resto_cart_v2');
      return data ? JSON.parse(data) : [];
    });

    console.log('Cart after rapid operations:', cart.length, 'items');
    // Should be 0 items (all removed) but not corrupted
    expect(Array.isArray(cart)).toBe(true);
  });

  test('navigation race condition: add item then immediately navigate', async ({ page }) => {
    await page.goto(BASE_URL);
    await page.evaluate(() => localStorage.removeItem('resto_cart_v2'));

    const menuItems = await getMenuItems(page);
    expect(menuItems.length).toBeGreaterThan(0);

    // Add item and immediately navigate (potential race condition)
    const addBtn = page.getByRole('button', { name: menuItems[0].addLabel });
    await addBtn.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    await addBtn.click();

    // Navigate immediately without waiting
    await Promise.all([
      page.waitForNavigation(),
      page.goto(`${BASE_URL}/checkout`)
    ]);

    await page.waitForTimeout(1000);

    // Check if cart persisted
    const cart = await page.evaluate(() => {
      const data = localStorage.getItem('resto_cart_v2');
      return data ? JSON.parse(data) : [];
    });

    console.log('Cart after race condition:', cart.length, 'items');

    const emptyCart = page.getByText('Your cart is empty.');
    const isCartEmpty = await emptyCart.isVisible().catch(() => false);

    if (isCartEmpty) {
      console.error('âŒ RACE CONDITION BUG: Cart empty after rapid navigation');
      await page.screenshot({ path: 'tests/bug-evidence-race-condition.png' });
    }

    expect(cart.length).toBeGreaterThanOrEqual(1);
  });
});
