import { test, expect } from '@playwright/test';
import { createE2EClient, ensureE2EMenu } from '../src/tests/e2e/e2eMenuSeed';
import { getDeploymentTenantId } from '../src/lib/razorpayCredentials';

const BASE_URL = 'http://localhost:3000';

let tenantId: string;

test.beforeAll(async () => {
  await ensureE2EMenu(createE2EClient());
  const deploymentTenantId = await getDeploymentTenantId();
  if (!deploymentTenantId) throw new Error('Configure NEXT_PUBLIC_RESTO_ID for checkout address book tests');
  tenantId = deploymentTenantId;
});

test.describe('Checkout Address Book Bugs Verification (Real-World Criteria)', () => {
  test.beforeEach(async ({ page }) => {
    // Navigate to root, ensure cart has an item, and clear address book before each test
    await page.goto(BASE_URL);
    await page.evaluate((tenantId) => {
      localStorage.removeItem(`resto_addresses_v1:${tenantId}`);
      localStorage.removeItem(`resto_customer_v1:${tenantId}`);
      localStorage.setItem(
        'resto_cart_v2',
        JSON.stringify([
          {
            id: 'e2e10000-0000-4000-8000-000000000001',
            name: 'E2E Paneer Tikka',
            price: 180,
            quantity: 1,
          },
        ])
      );
    }, tenantId);
  });

  // V1: Saved-address book stays consistent with storage (covers #1, #5)
  // Saving the same physical pin twice with two different labels yields exactly ONE card,
  // and survives full reload.
  test('V1: saving twice at the same pin updates label and renders exactly one card surviving reload', async ({ page }) => {
    await page.evaluate((tenantId) => {
      localStorage.setItem(
        `resto_customer_v1:${tenantId}`,
        JSON.stringify({
          name: 'Ankit Sharma',
          phone: '9876543210',
          address: 'Flat 402, Lotus Court',
          lat: 28.5355,
          lng: 77.391,
          savedAt: Date.now(),
        })
      );
    }, tenantId);

    await page.goto(`${BASE_URL}/checkout`);
    await page.waitForSelector('form');

    await page.getByTestId('delivery-location-row').click();
    await expect(page.getByTestId('add-address-sheet')).toBeVisible();

    // 1. Save with label "Home"
    const nicknameInput = page.getByLabel(/Save this pin as/i);
    await expect(nicknameInput).toBeVisible();
    await nicknameInput.fill('Home');
    const saveBtn = page.getByTestId('save-address-row');
    await saveBtn.click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();

    // Reopen sheet to verify 1 card appears
    await page.getByTestId('delivery-location-row').click();
    await expect(page.getByTestId('add-address-sheet')).toBeVisible();
    const cards = page.locator('[data-testid^="address-radio-"]');
    await expect(cards).toHaveCount(1);
    const cardLabel = page.locator('label[for^="address-radio-"]');
    await expect(cardLabel).toHaveText('Home');

    // 2. Save the same pin with label "Gym"
    await nicknameInput.fill('Gym');
    await saveBtn.click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();

    // Verify still exactly 1 card in UI, label changed to "Gym"
    await page.getByTestId('delivery-location-row').click();
    await expect(cards).toHaveCount(1);
    await expect(cardLabel).toHaveText('Gym');

    // Verify the tenant’s saved address book has exactly 1 entry
    const storedAddresses = await page.evaluate((tenantId) => {
      return JSON.parse(localStorage.getItem(`resto_addresses_v1:${tenantId}`) || '[]');
    }, tenantId);
    expect(storedAddresses).toHaveLength(1);
    expect(storedAddresses[0].label).toBe('Gym');

    // 3. Reload page and verify state survives
    await page.reload();
    await page.waitForSelector('form');
    await page.getByTestId('delivery-location-row').click();
    await expect(page.locator('[data-testid^="address-radio-"]')).toHaveCount(1);
    await expect(page.locator('label[for^="address-radio-"]')).toHaveText('Gym');
  });

  // V2: No dead-end save (covers #5)
  // Confirmed pin but empty address: no save affordance offered.
  // Once typed, affordance appears.
  test('V2: save affordance is hidden when address text is empty and appears once typed', async ({ page }) => {
    await page.evaluate((tenantId) => {
      localStorage.setItem(
        `resto_customer_v1:${tenantId}`,
        JSON.stringify({
          name: 'Ankit Sharma',
          phone: '9876543210',
          address: '',
          lat: 28.5355,
          lng: 77.391,
          savedAt: Date.now(),
        })
      );
    }, tenantId);

    await page.goto(`${BASE_URL}/checkout`);
    await page.waitForSelector('form');

    await page.getByTestId('delivery-location-row').click();
    await expect(page.getByTestId('add-address-sheet')).toBeVisible();

    // Address textarea is empty -> Save callout must NOT be rendered
    const saveRow = page.getByTestId('save-address-row');
    await expect(saveRow).toHaveCount(0);
    await expect(page.getByText('Could not save this address.')).not.toBeVisible();

    // Type address in textarea
    const addressInput = page.locator('textarea[name="address"]');
    await addressInput.fill('Flat 501, Skyline Apartments');

    // Save callout should now appear
    await expect(page.getByTestId('save-address-row')).toBeVisible();

    // Pick Home chip or fill nickname & click save
    const homeChip = page.getByRole('button', { name: /home/i });
    if (await homeChip.isVisible()) {
      await homeChip.click();
    } else {
      await page.getByLabel(/Save this pin as/i).fill('Home');
    }
    await page.getByTestId('save-address-row').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();

    // Card is saved cleanly, no error
    await expect(page.getByText('Could not save this address.')).not.toBeVisible();
    await page.getByTestId('delivery-location-row').click();
    await expect(page.locator('[data-testid^="address-radio-"]')).toHaveCount(1);
  });

  // V3: No conflicting delivery price on one screen (covers #2)
  // Saved address card badge explicitly indicates base fee.
  test('V3: address card badge explicitly labels base fee to avoid conflict with offers', async ({ page }) => {
    await page.evaluate((tenantId) => {
      localStorage.setItem(
        `resto_addresses_v1:${tenantId}`,
        JSON.stringify([
          {
            id: 'addr-cyber',
            label: 'Office',
            address: 'Building 10, DLF Cyber City',
            lat: 28.495,
            lng: 77.089,
            distanceKm: 5.5,
            savedAt: Date.now(),
          },
        ])
      );
    }, tenantId);

    await page.goto(`${BASE_URL}/checkout`);
    await page.waitForSelector('form');

    await page.getByTestId('delivery-location-row').click();
    // Card should render "base fee" explicitly
    const feeBadge = page.locator('text=/₹\\d+ base fee/');
    await expect(feeBadge).toBeVisible();
  });

  // V4: Address cards are operable without a mouse (covers #3)
  // Tab to card, select with Enter or Space, visible focus indicator, proper label association
  test('V4: address cards are keyboard operable with proper label htmlFor association', async ({ page }) => {
    await page.evaluate((tenantId) => {
      localStorage.setItem(
        `resto_addresses_v1:${tenantId}`,
        JSON.stringify([
          {
            id: 'addr-k1',
            label: 'Home',
            address: 'House 12, Park Lane',
            lat: 28.5355,
            lng: 77.391,
            distanceKm: 3.2,
            savedAt: 1,
          },
          {
            id: 'addr-k2',
            label: 'Studio',
            address: 'Suite 404, Art District',
            lat: 28.54,
            lng: 77.395,
            distanceKm: 4.0,
            savedAt: 2,
          },
        ])
      );
    }, tenantId);

    await page.goto(`${BASE_URL}/checkout`);
    await page.waitForSelector('form');

    await page.getByTestId('delivery-location-row').click();
    const radio1 = page.getByTestId('address-radio-addr-k1');
    const radio2 = page.getByTestId('address-radio-addr-k2');
    await expect(radio1).toBeVisible();
    await expect(radio2).toBeVisible();

    // Verify label htmlFor links to radio id
    const label1 = page.locator('label[for="address-radio-addr-k1"]');
    await expect(label1).toHaveText('Home');

    // Focus radio and select via keyboard Space (selecting closes the sheet)
    await radio1.focus();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();
    await expect(page.getByTestId('delivery-location-row')).toContainText('Delivery at Home');

    await page.getByTestId('delivery-location-row').click();
    await expect(radio1).toBeChecked();
    await expect(page.getByText('Selected', { exact: true })).toBeVisible();

    // Navigate to radio2 and select via keyboard Enter
    await radio2.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();
    await expect(page.getByTestId('delivery-location-row')).toContainText('Delivery at Studio');

    await page.getByTestId('delivery-location-row').click();
    await expect(radio2).toBeChecked();
    await expect(radio1).not.toBeChecked();
  });

  // V6: Cross-cutting resilience: corrupt storage does not crash checkout
  test('V6: corrupt localStorage addresses entry does not crash checkout page', async ({ page }) => {
    await page.evaluate((tenantId) => {
      localStorage.setItem(`resto_addresses_v1:${tenantId}`, '{"malformed": true, broken');
    }, tenantId);

    await page.goto(`${BASE_URL}/checkout`);
    await page.waitForSelector('form');

    // Form loads safely, inputs are interactable
    await expect(page.locator('input[name="name"]')).toBeVisible();
    await page.getByTestId('delivery-location-row').click();
    await expect(page.locator('textarea[name="address"]')).toBeVisible();
  });
});
