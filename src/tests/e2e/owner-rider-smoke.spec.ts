import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';

// Live-browser smoke for owner + rider flows. Real UI logins, no orders
// created or mutated. The rider test uses a throwaway rider (created in
// beforeAll, deleted in afterAll) because the seeded live-DB password
// hashes do not match the documented `test123` (UI correctly rejects
// them with "Invalid phone or password").
// Batch combine / grouped trip card / batch-cancel run against the live
// join_batch migrations (20260911000000 + join_batch_held_pair), which are
// applied to the target DB. This spec stays a no-mutation smoke (surfaces
// load, solo state renders); merge-to-settlement coverage lives in
// batch-posthoc-merge.spec.ts.

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const RIDER_TIMESTAMP = Date.now().toString().slice(-6);
const SMOKE_RIDER_PHONE = `9999${RIDER_TIMESTAMP}`;
const SMOKE_RIDER_PASSWORD = 'test123';
let smokeRiderId: string | null = null;

test.beforeAll(async () => {
  const hashedPassword = await bcrypt.hash(SMOKE_RIDER_PASSWORD, 10);
  const { data: rider, error } = await supabase
    .from('riders')
    .insert({
      name: `Smoke_Rider_${RIDER_TIMESTAMP}`,
      phone: SMOKE_RIDER_PHONE,
      username: `smoke_${RIDER_TIMESTAMP}`,
      password_hash: hashedPassword,
      is_active: true,
      is_online: false,
    })
    .select()
    .single();
  if (error || !rider) throw new Error(`Failed to create smoke rider: ${error?.message}`);
  smokeRiderId = rider.id;
});

test.afterAll(async () => {
  if (smokeRiderId) {
    await supabase.from('riders').delete().eq('id', smokeRiderId);
    smokeRiderId = null;
  }
});

test.describe('Owner flow (live browser)', () => {
  test('admin can log in and owner dashboard loads', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto('/admin/login');
    await page.waitForSelector('input[placeholder="••••••••"]', { timeout: 15000 });
    await page.fill('input[placeholder="••••••••"]', ADMIN_PASSWORD);
    await page.click('button:has-text("Unlock Dashboard")');
    await page.waitForURL('/admin/orders', { timeout: 20000 });
    await page.waitForSelector('text=Owner Dashboard', { timeout: 15000 });
    await expect(page.locator('text=Owner Dashboard')).toBeVisible();
  });

  test('cancelled-orders surface loads', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto('/admin/login');
    await page.waitForSelector('input[placeholder="••••••••"]', { timeout: 15000 });
    await page.fill('input[placeholder="••••••••"]', ADMIN_PASSWORD);
    await page.click('button:has-text("Unlock Dashboard")');
    await page.waitForURL('/admin/orders', { timeout: 20000 });
    const response = await page.goto('/admin/cancelled-orders');
    expect(response?.status()).toBe(200);
  });
});

test.describe('Rider flow (live browser)', () => {
  test('seeded rider can log in and terminal loads with solo cards', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto('/rider/login');
    await page.waitForSelector('input[placeholder="Phone Number"]', { timeout: 15000 });
    await page.fill('input[placeholder="Phone Number"]', SMOKE_RIDER_PHONE);
    await page.fill('input[placeholder="Password"]', SMOKE_RIDER_PASSWORD);
    await page.click('button:has-text("Login")');
    await page.waitForURL('/rider/dashboard', { timeout: 20000 });
    await page.waitForSelector('text=Terminal', { timeout: 15000 });
    await expect(page.locator('text=Terminal')).toBeVisible();
    // No batch seeds in this smoke run, so the grouped trip card must NOT
    // render; solo state shows independent cards.
    await expect(page.locator('text=Batch Trip · 2 stops')).not.toBeVisible();
  });
});
