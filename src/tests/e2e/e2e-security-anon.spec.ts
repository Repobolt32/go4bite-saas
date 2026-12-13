import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { mintAdminToken, setAdminSession } from './authTokens';
import {
  E2E_OWNER_EMAIL,
  E2E_OWNER_PASSWORD,
  e2eAdminPath,
} from './e2eMenuSeed';

/**
 * Phase 6b security (manual_testing.md Part 2: C-SEC-01..05).
 * - Anonymous client cannot read privileged tables or call privileged RPCs.
 * - Bumping the account/membership epoch revokes a previously minted admin
 *   session (S4-02: the legacy global admin epoch no longer gates the SaaS
 *   admin surface).
 * - Admin login brute force trips the 5/min rate limit.
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseServiceKey);
const anon: SupabaseClient = createClient(supabaseUrl, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '');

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

  test('C-SEC-04 bumping the membership epoch revokes the minted session', async ({ page }) => {
    test.skip(!E2E_OWNER_PASSWORD, 'requires the seeded E2E owner');
    test.setTimeout(90000);

    // S4-02: the token carries the membership epoch (`tv`). A logout or an
    // account-wide revocation bumps it, and the next request re-reads it.
    const { data: account } = await supabase
      .from('accounts')
      .select('id')
      .eq('email', E2E_OWNER_EMAIL)
      .maybeSingle();
    expect(account?.id).toBeTruthy();
    const { data: member, error: memberError } = await supabase
      .from('restaurant_members')
      .select('restaurant_id, token_version')
      .eq('account_id', account!.id)
      .eq('status', 'active')
      .maybeSingle();
    expect(memberError).toBeNull();
    expect(member?.restaurant_id).toBeTruthy();

    const token = await mintAdminToken();
    await setAdminSession(page.context(), token);
    await page.goto(e2eAdminPath('/admin/orders'));
    await page.waitForSelector('text=Owner Dashboard', { timeout: 30000 });

    const { error } = await supabase
      .from('restaurant_members')
      .update({ token_version: (member!.token_version as number) + 1 })
      .eq('restaurant_id', member!.restaurant_id)
      .eq('account_id', account!.id);
    expect(error, error?.message).toBeNull();

    await page.reload();
    await expect(page).toHaveURL(new RegExp(`${e2eAdminPath('/admin/login')}$`), {
      timeout: 30000,
    });
    await expect(page.locator('text=Owner Dashboard')).toHaveCount(0);
  });

  test('C-SEC-05 admin login brute force trips the rate limit', async ({ page }) => {
    test.skip(!E2E_OWNER_PASSWORD, 'requires the seeded E2E owner');
    test.setTimeout(120000);

    await page.goto(e2eAdminPath('/admin/login'));
    await page.waitForSelector('input[name="email"]', { timeout: 15000 });
    await page.fill('input[name="email"]', E2E_OWNER_EMAIL);

    for (let i = 0; i < 6; i++) {
      await page.fill('input[name="password"]', 'definitely-wrong-password');
      await page.click('button:has-text("Unlock Dashboard")');
      const limited = page.getByText(/Too many login attempts/i);
      if (await limited.isVisible().catch(() => false)) break;
      await page.waitForTimeout(500);
    }

    await expect(page.getByText(/Too many login attempts/i)).toBeVisible({ timeout: 10000 });
  });
});
