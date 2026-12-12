import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { mintAdminToken } from './authTokens';

/**
 * Phase 6b security (manual_testing.md Part 2: C-SEC-01..05).
 * - Anonymous client cannot read privileged tables or call privileged RPCs.
 * - Bumping the admin token epoch revokes a previously minted admin session.
 * - Admin login brute force trips the 5/min rate limit.
 *
 * RUN THIS SPEC SOLO / LAST: bump_admin_session_version is GLOBAL — once it
 * runs, every admin token minted by any other spec (in the same window) is
 * dead until re-minted.
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseServiceKey);
const anon: SupabaseClient = createClient(supabaseUrl, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '');

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

test.describe.serial('e2e security / anon lockdown', () => {
  test('C-SEC-01 anon client denied on privileged tables', async () => {
    const tables = ['orders', 'payments', 'owner_credentials', 'riders'] as const;
    for (const table of tables) {
      const { data, error } = await anon.from(table).select('*').limit(5);
      expect(
        (data ?? []).length === 0 || error !== null,
        `anon read of ${table} must be denied (rows=${data?.length}, error=${error?.message ?? 'none'})`,
      ).toBe(true);
    }

    const creds = await anon.from('owner_credentials').select('password_hash').limit(1);
    expect(creds.data ?? []).toHaveLength(0);
  });

  test('C-SEC-02 anon client denied on privileged RPCs', async () => {
    const deliver = await anon.rpc('deliver_order', {
      p_restaurant_id: '00000000-0000-4000-8000-0000000000e2',
      p_order_id: '00000000-0000-4000-8000-0000000000e2',
      p_rider_id: '00000000-0000-4000-8000-0000000000e2',
    });
    expect(deliver.error).toBeTruthy();

    const settle = await anon.rpc('settle_rider_week', {
      p_restaurant_id: '00000000-0000-4000-8000-0000000000e2',
      p_rider_id: '00000000-0000-4000-8000-0000000000e2',
      p_week_start: '2026-11-16',
      p_week_end: '2026-11-22',
      p_total_deliveries: 1,
      p_total_earnings: 1,
      p_total_bonus: 0,
      p_total_amount: 1,
      p_notes: null,
    });
    expect(settle.error).toBeTruthy();
  });

  test('C-SEC-04 bumping admin token epoch revokes the minted session', async ({ page }) => {
    test.skip(!ADMIN_PASSWORD, 'requires ADMIN_PASSWORD');
    test.setTimeout(90000);

    const token = await mintAdminToken();
    await page.context().addCookies([
      { name: 'admin_session', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);
    await page.goto('/admin/orders');
    await page.waitForSelector('text=Owner Dashboard', { timeout: 30000 });

    const { error } = await supabase.rpc('bump_admin_session_version');
    expect(error, error?.message).toBeNull();

    await page.reload();
    await page.waitForURL(/\/admin\/(login|orders)/, { timeout: 30000 }).catch(() => {});
    await expect(page.locator('text=Owner Dashboard')).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/login/);
  });

  test('C-SEC-05 admin login brute force trips the rate limit', async ({ page }) => {
    test.skip(!ADMIN_PASSWORD, 'requires ADMIN_PASSWORD');
    test.setTimeout(120000);

    await page.goto('/admin/login');
    await page.waitForSelector('input[placeholder="••••••••"]', { timeout: 15000 });

    for (let i = 0; i < 6; i++) {
      await page.fill('input[placeholder="••••••••"]', 'definitely-wrong-password');
      await page.click('button:has-text("Unlock Dashboard")');
      const limited = page.getByText(/Too many login attempts/i);
      if (await limited.isVisible().catch(() => false)) break;
      await page.waitForTimeout(500);
    }

    await expect(page.getByText(/Too many login attempts/i)).toBeVisible({ timeout: 10000 });
  });
});
