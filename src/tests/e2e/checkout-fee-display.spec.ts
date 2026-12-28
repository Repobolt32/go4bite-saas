import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { getDeploymentTenantId } from '@/lib/razorpayCredentials';
import { ensureE2EMenu, SEED_CATEGORIES, SEED_MENU_ITEMS } from './e2eMenuSeed';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const SEEDED_FEES = {
  delivery_fee_upto_2_km: '40',
  delivery_fee_upto_3_km: '50',
  delivery_fee_upto_5_km: '60',
  delivery_fee_after_5_base: '20',
  delivery_fee_after_5_per_km: '9',
};

const DEFAULT_FEES = {
  delivery_fee_upto_2_km: '30',
  delivery_fee_upto_3_km: '35',
  delivery_fee_upto_5_km: '45',
  delivery_fee_after_5_base: '15',
  delivery_fee_after_5_per_km: '7',
};

const ADDRESS_ID = 'e2e-fee-display-address';
const FAKE_CART = [
  {
    id: SEED_MENU_ITEMS[0].id,
    name: SEED_MENU_ITEMS[0].name,
    price: SEED_MENU_ITEMS[0].price,
    quantity: 1,
    category: SEED_CATEGORIES[0].name,
    tags: [],
    is_available: true,
  },
];

const SAVED_ADDRESS = {
  id: ADDRESS_ID,
  label: 'Home',
  address: '468 Fee Display Road, Test City',
  lat: 24.82,
  lng: 85.01,
  distanceKm: 2.5,
  savedAt: Date.now(),
};

async function seedCheckoutStorage(page: Page) {
  const tenantId = await getDeploymentTenantId();
  if (!tenantId) throw new Error('Configure NEXT_PUBLIC_RESTO_ID for checkout fee display tests');
  await page.goto('/');
  await page.evaluate(
    ({ items, address, tenantId }) => {
      localStorage.setItem('resto_cart_v2', JSON.stringify(items));
      localStorage.setItem(`resto_addresses_v1:${tenantId}`, JSON.stringify([address]));
    },
    { items: FAKE_CART, address: SAVED_ADDRESS, tenantId },
  );
  await page.goto('/checkout');
  await page.waitForSelector('#customer-name', { timeout: 15000 });
}

test.beforeAll(async () => {
  await ensureE2EMenu(supabase);
  const { error } = await supabase.from('app_settings').update(SEEDED_FEES).eq('id', 'global');
  if (error) throw new Error(`Failed to seed delivery fees: ${error.message}`);
});

test.afterAll(async () => {
  await supabase.from('app_settings').update(DEFAULT_FEES).eq('id', 'global');
});

test.describe('Checkout delivery fee display', () => {
  test('saved address card and Bill Details show the DB-configured 2.5 km fee', async ({ page }) => {
    test.setTimeout(90000);
    await seedCheckoutStorage(page);

    await expect(page.getByText(SEED_MENU_ITEMS[0].name).first()).toBeVisible({ timeout: 20000 });
    await page.getByTestId('delivery-location-row').click();
    await expect(page.getByTestId(`address-radio-${ADDRESS_ID}`)).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('₹50 base fee', { exact: true })).toBeVisible({ timeout: 15000 });
    await page.getByTestId('address-sheet-close').click();

    const feeRow = page
      .getByTestId('bill-details')
      .locator('div.flex.justify-between')
      .filter({ hasText: 'Delivery Fee' });
    await expect(feeRow).toHaveCount(1);
    await expect(feeRow).toContainText(/₹50(?:\.00)?/);
  });
});
