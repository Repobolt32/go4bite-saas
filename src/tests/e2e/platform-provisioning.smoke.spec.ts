import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import {
  E2E_PLATFORM_EMAIL,
  E2E_PLATFORM_PASSWORD,
} from './e2eMenuSeed';

/**
 * S4-11 — platform login-and-provision smoke.
 *
 * The operator signs in on the reserved /platform surface (its own audience,
 * cookie, and epoch), provisions a tenant + owner login atomically, and the
 * provisioned owner then signs in at the tenant's slug-prefixed admin page.
 * Rows are tenant-tagged and removed in afterAll.
 */
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const admin = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const TAG = `e2e${Date.now().toString(36)}`;
const SLUG = `zz-e2e-${TAG}`;
const OWNER_EMAIL = `owner-${TAG}@example.test`;
const OWNER_PASSWORD = 'E2E-Provisioned-Owner-2026!';

test.describe('Platform login and provisioning (smoke)', () => {
  test.afterAll(async () => {
    if (!supabaseUrl || !serviceKey) return;
    const { data } = await admin
      .from('restaurants')
      .select('id')
      .eq('slug', SLUG)
      .maybeSingle();
    if (data?.id) await admin.from('restaurants').delete().eq('id', data.id);
    await admin.from('accounts').delete().eq('email', OWNER_EMAIL.toLowerCase());
  });

  test('operator signs in, provisions a restaurant, and the owner signs in there', async ({
    page,
  }) => {
    test.setTimeout(120000);

    // 1. Platform operator login (separate audience/cookie from tenant admin).
    await page.goto('/platform/login');
    await page.waitForSelector('#platform-email', { timeout: 15000 });
    await page.fill('#platform-email', E2E_PLATFORM_EMAIL);
    await page.fill('#platform-password', E2E_PLATFORM_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL('**/platform', { timeout: 20000 });

    // 2. Provision a tenant and its owner login in one operation.
    await page.waitForSelector('#provision-slug', { timeout: 15000 });
    await page.fill('#provision-slug', SLUG);
    await page.fill('#provision-name', 'E2E Provisioned Restaurant');
    await page.fill('#provision-owner-email', OWNER_EMAIL);
    await page.fill('#provision-owner-password', OWNER_PASSWORD);
    await page.getByRole('button', { name: 'Provision restaurant' }).click();

    const status = page.getByRole('status');
    await expect(status).toContainText(`/${SLUG}`, { timeout: 30000 });
    await expect(status).toContainText(`/${SLUG}/admin/login`);

    // DB payload: the restaurant and the owner membership exist.
    const { data: restaurant } = await admin
      .from('restaurants')
      .select('id, slug')
      .eq('slug', SLUG)
      .maybeSingle();
    expect(restaurant?.slug).toBe(SLUG);

    const { data: member } = await admin
      .from('restaurant_members')
      .select('role, status, accounts!inner(email)')
      .eq('restaurant_id', restaurant!.id)
      .eq('accounts.email', OWNER_EMAIL.toLowerCase())
      .maybeSingle();
    expect(member).toMatchObject({ role: 'owner', status: 'active' });

    // 3. The provisioned owner logs in at the tenant's admin surface.
    await page.context().clearCookies();
    await page.goto(`/${SLUG}/admin/login`);
    await page.waitForSelector('#admin-email', { timeout: 15000 });
    await page.fill('#admin-email', OWNER_EMAIL);
    await page.fill('#admin-password', OWNER_PASSWORD);
    await page.getByRole('button', { name: /Unlock Dashboard/ }).click();
    await page.waitForURL(`**/${SLUG}/admin/orders`, { timeout: 20000 });
    await expect(page.getByRole('heading', { name: 'Owner Dashboard' })).toBeVisible({
      timeout: 15000,
    });
  });
});
