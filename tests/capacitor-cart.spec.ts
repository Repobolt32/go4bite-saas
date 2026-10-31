import { test, expect, type Page } from '@playwright/test';
import { createE2EClient, ensureE2EMenu } from '../src/tests/e2e/e2eMenuSeed';

const BASE_URL = 'http://localhost:3000';

test.beforeAll(async () => {
  await ensureE2EMenu(createE2EClient());
});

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


test.describe('Bug #3: Capacitor-Specific Cart Issues', () => {
  test('FloatingCart overlap: tapping dish card should not trigger checkout navigation', async ({ page }) => {
    // Simulate mobile viewport (Capacitor)
    await page.setViewportSize({ width: 390, height: 844 }); // iPhone 14

    await page.goto(BASE_URL);
    await page.evaluate(() => localStorage.removeItem('resto_cart_v2'));
    await page.waitForSelector('main', { timeout: 10000 });

    // Scroll down to make FloatingCart appear
    await page.evaluate(() => window.scrollTo(0, 300));
    await page.waitForTimeout(500);

    // Check if FloatingCart is visible
    const floatingCart = page.locator('a[href="/checkout"]').first();
    const isFloatingCartVisible = await floatingCart.isVisible().catch(() => false);
    console.log('FloatingCart visible:', isFloatingCartVisible);

    // Get FloatingCart position
    if (isFloatingCartVisible) {
      const box = await floatingCart.boundingBox();
      console.log('FloatingCart position:', box);

      // Check if any dish card overlaps with FloatingCart
      const dishCards = page.locator('.bento-card');
      const count = await dishCards.count();

      for (let i = 0; i < count; i++) {
        const cardBox = await dishCards.nth(i).boundingBox();
        if (cardBox && box) {
          const overlaps = !(
            cardBox.y + cardBox.height < box.y ||
            box.y + box.height < cardBox.y
          );
          if (overlaps) {
            console.error(`âŒ OVERLAP DETECTED: Dish card ${i} overlaps with FloatingCart`);
          }
        }
      }
    }

    // Add item to cart (first item from the clone's actual menu)
    const menuItems = await getMenuItems(page);
    expect(menuItems.length).toBeGreaterThan(0);

    const addBtn = page.getByRole('button', { name: menuItems[0].addLabel });
    await addBtn.scrollIntoViewIfNeeded();
    await addBtn.click();
    await page.waitForTimeout(300);

    // Verify item added
    const cart = await page.evaluate(() => {
      const data = localStorage.getItem('resto_cart_v2');
      return data ? JSON.parse(data) : [];
    });
    expect(cart.length).toBe(1);

    // Now tap the dish card area (not the button) - should NOT navigate
    const dishCard = page.locator('.bento-card').first();
    const cardBox = await dishCard.boundingBox();

    if (cardBox) {
      // Tap center of card (not on any button)
      await page.mouse.click(cardBox.x + cardBox.width / 2, cardBox.y + 50);
      await page.waitForTimeout(500);

      // Should still be on menu page
      const url = page.url();
      console.log('URL after tapping card:', url);
      expect(url).toBe(`${BASE_URL}/`);

      // Cart should still have items
      const cartAfterTap = await page.evaluate(() => {
        const data = localStorage.getItem('resto_cart_v2');
        return data ? JSON.parse(data) : [];
      });
      expect(cartAfterTap.length).toBe(1);
    }
  });

  test('multiple rapid navigations should not lose cart state', async ({ page }) => {
    test.setTimeout(120000);
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto(BASE_URL);
    await page.evaluate(() => localStorage.removeItem('resto_cart_v2'));
    await page.waitForSelector('main', { timeout: 10000 });

    // Add item (first item from the clone's actual menu)
    const menuItems = await getMenuItems(page);
    expect(menuItems.length).toBeGreaterThan(0);

    const addBtn = page.getByRole('button', { name: menuItems[0].addLabel });
    await addBtn.scrollIntoViewIfNeeded();
    await addBtn.click();
    await page.waitForTimeout(300);

    // Rapid navigation: menu â†’ checkout â†’ menu â†’ checkout â†’ menu
    for (let i = 0; i < 5; i++) {
      await page.goto(`${BASE_URL}/checkout`);
      await page.waitForTimeout(200);
      await page.goto(BASE_URL);
      await page.waitForTimeout(200);
    }

    // Final check at checkout
    await page.goto(`${BASE_URL}/checkout`);
    await page.waitForTimeout(1000);

    const cart = await page.evaluate(() => {
      const data = localStorage.getItem('resto_cart_v2');
      return data ? JSON.parse(data) : [];
    });

    console.log('Cart after rapid navigation:', cart.length, 'items');

    const emptyCart = page.getByText('Your cart is empty.');
    const isCartEmpty = await emptyCart.isVisible().catch(() => false);

    if (isCartEmpty) {
      console.error('âŒ BUG: Cart empty after rapid navigation');
      await page.screenshot({ path: 'tests/bug-evidence-rapid-nav.png' });
    }

    expect(cart.length).toBe(1);
    expect(isCartEmpty).toBe(false);
  });

  test('localStorage corruption check: verify cart data integrity', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto(BASE_URL);
    await page.evaluate(() => localStorage.removeItem('resto_cart_v2'));
    await page.waitForSelector('main', { timeout: 10000 });

    // The home tab only lists featured dishes; this test needs the full menu.
    await page
      .getByRole('navigation', { name: 'Customer navigation' })
      .getByRole('button', { name: 'Menu' })
      .click();
    await page.waitForSelector('#menu-section', { timeout: 10000 });

    // Add multiple items (from the clone's actual menu)
    const menuItems = await getMenuItems(page);
    test.skip(
      menuItems.length < 3,
      `requires >=3 available menu items; this DB exposes ${menuItems.length}. Seed a throwaway E2E project.`
    );
    expect(menuItems.length).toBeGreaterThanOrEqual(3);

    for (const item of menuItems.slice(0, 3)) {
      const btn = page.getByRole('button', { name: item.addLabel });
      await btn.scrollIntoViewIfNeeded();
      await btn.click();
      await page.waitForTimeout(200);
    }

    // Check localStorage integrity
    const cartData = await page.evaluate(() => {
      const raw = localStorage.getItem('resto_cart_v2');
      return {
        raw,
        parsed: raw ? JSON.parse(raw) : null,
        isValid: (() => {
          try {
            const data = JSON.parse(raw || '[]');
            return Array.isArray(data) && data.every(item => 
              item.id && item.name && item.price && typeof item.quantity === 'number'
            );
          } catch {
            return false;
          }
        })()
      };
    });

    console.log('Cart data integrity:', cartData.isValid);
    console.log('Cart items:', cartData.parsed?.length);

    if (!cartData.isValid) {
      console.error('âŒ CORRUPTED CART DATA:', cartData.raw);
      await page.screenshot({ path: 'tests/bug-evidence-corruption.png' });
    }

    expect(cartData.isValid).toBe(true);
    expect(cartData.parsed?.length).toBe(3);
  });
});
