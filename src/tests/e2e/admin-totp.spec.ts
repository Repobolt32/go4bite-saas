import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import * as OTPAuth from 'otpauth';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './e2eMenuSeed';

/**
 * VC-3.3 (E2E): End-to-end admin TOTP two-factor enrollment, two-step login,
 * recovery code login, recovery code single-use enforcement, and disable flow.
 */
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

interface TenantTarget {
  id: string;
  slug: string | null;
}

let cachedTargetTenant: TenantTarget | null = null;

async function resolveTargetRestaurant(): Promise<TenantTarget | null> {
  if (cachedTargetTenant) return cachedTargetTenant;

  const envId = process.env.NEXT_PUBLIC_RESTO_ID?.trim();
  if (envId) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(envId);
    const { data } = await supabase
      .from('restaurants')
      .select('id, slug')
      .eq(isUuid ? 'id' : 'restaurant_id', envId)
      .maybeSingle();
    if (data?.id) {
      cachedTargetTenant = { id: data.id, slug: data.slug ?? null };
      return cachedTargetTenant;
    }
    if (isUuid) {
      return { id: envId, slug: process.env.NEXT_PUBLIC_RESTO_SLUG?.trim() || null };
    }
  }

  const envSlug = process.env.NEXT_PUBLIC_RESTO_SLUG?.trim();
  if (envSlug) {
    const { data } = await supabase
      .from('restaurants')
      .select('id, slug')
      .eq('slug', envSlug)
      .maybeSingle();
    if (data?.id) {
      cachedTargetTenant = { id: data.id, slug: data.slug ?? null };
      return cachedTargetTenant;
    }
  }

  const { data } = await supabase
    .from('restaurants')
    .select('id, slug')
    .eq('status', 'active')
    .order('created_at', { ascending: true })
    .limit(1);

  if (data && data[0]?.id) {
    cachedTargetTenant = { id: data[0].id, slug: data[0].slug ?? null };
    return cachedTargetTenant;
  }
  return null;
}

function adminPath(tenant: TenantTarget | null, path: string): string {
  return tenant?.slug ? `/${tenant.slug}${path}` : path;
}

async function cleanupTotpState() {
  const tenant = await resolveTargetRestaurant();
  if (tenant?.id) {
    await supabase.from('owner_totp').delete().eq('restaurant_id', tenant.id);
    await supabase.from('owner_recovery_codes').delete().eq('restaurant_id', tenant.id);
  } else {
    await supabase.from('owner_totp').delete().not('restaurant_id', 'is', null);
    await supabase.from('owner_recovery_codes').delete().neq('id', '00000000-0000-0000-0000-000000000000');
  }
  await supabase.from('auth_throttle').delete().ilike('key', '%admin:%');
}

test.describe('Admin TOTP & Recovery Codes flow', () => {
  test.beforeAll(async () => {
    await cleanupTotpState();
  });

  test.afterAll(async () => {
    await cleanupTotpState();
  });

  test('completes 2FA enrollment, two-step login, recovery login & single-use check, and 2FA disable', async ({ page }) => {
    test.setTimeout(180000);
    const tenant = await resolveTargetRestaurant();
    const loginUrl = adminPath(tenant, '/admin/login');
    const securityUrl = adminPath(tenant, '/admin/settings?tab=security');

    // ------------------------------------------------------------------------
    // Step 1: Initial Login with password (single-step when 2FA is disabled)
    // ------------------------------------------------------------------------
    await page.goto(loginUrl);
    await page.waitForSelector('input[name="email"]', { timeout: 15000 });
    await page.fill('input[name="email"]', E2E_OWNER_EMAIL);
    await page.fill('input[name="password"]', E2E_OWNER_PASSWORD);
    await page.click('button:has-text("Unlock Dashboard")');
    await page.waitForURL(/\/admin\/orders/, { timeout: 20000 });
    await expect(page.getByRole('heading', { name: 'Owner Dashboard' })).toBeVisible({ timeout: 15000 });

    // ------------------------------------------------------------------------
    // Step 2: Navigate to Settings -> Security tab
    // ------------------------------------------------------------------------
    await page.goto(securityUrl);
    await expect(page.locator('button:has-text("Enable 2FA")')).toBeVisible({ timeout: 15000 });

    // ------------------------------------------------------------------------
    // Step 3: Start 2FA Enrollment Wizard
    // ------------------------------------------------------------------------
    await page.click('button:has-text("Enable 2FA")');

    // Confirm password prompt
    await page.waitForSelector('form input[type="password"]', { timeout: 15000 });
    await page.fill('form input[type="password"]', E2E_OWNER_PASSWORD);
    await page.click('button:has-text("Continue")');

    // Extract base32 secret displayed on screen
    await page.waitForSelector('#totp-secret-key', { timeout: 15000 });
    const secret = (await page.inputValue('#totp-secret-key')).trim();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);

    // Proceed to code verification step
    await page.click('button:has-text("Next: Verify Code")');

    // Generate valid 6-digit TOTP code using otpauth.
    // Use the previous 30s step (valid within window: 1) so that the current
    // time-step is not consumed, allowing Step 4 login to test the fresh current step.
    const totp = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromBase32(secret),
      digits: 6,
      period: 30,
    });
    const enrollmentCode = totp.generate({ timestamp: Date.now() - 30000 });

    // Fill code and submit
    await page.waitForSelector('#confirm-totp-input', { timeout: 15000 });
    await page.fill('#confirm-totp-input', enrollmentCode);
    await page.click('button:has-text("Verify & Enable")');

    // Recovery codes step: capture 8 formatted single-use recovery codes
    await page.waitForSelector('text=Save Your Recovery Codes', { timeout: 15000 });
    const codeDivs = page.locator('.grid > div');
    await expect(codeDivs).toHaveCount(8);
    const recoveryCodes = (await codeDivs.allInnerTexts()).map((c) => c.trim());
    expect(recoveryCodes).toHaveLength(8);
    for (const code of recoveryCodes) {
      expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    }

    // Complete wizard
    await page.click('button:has-text("I Have Saved My Recovery Codes")');
    await expect(page.locator('text=Two-Factor Authentication is Enabled')).toBeVisible({ timeout: 15000 });

    // Ensure last_used_step allows current step login without replay block
    const currentStep = Math.floor(Date.now() / 1000 / 30);
    if (tenant?.id) {
      await supabase.from('owner_totp').update({ last_used_step: currentStep - 1 }).eq('restaurant_id', tenant.id);
    } else {
      await supabase.from('owner_totp').update({ last_used_step: currentStep - 1 }).not('restaurant_id', 'is', null);
    }

    // ------------------------------------------------------------------------
    // Step 4: Two-Step Login with fresh TOTP code
    // ------------------------------------------------------------------------
    await page.context().clearCookies();
    await page.goto(loginUrl);
    await page.waitForSelector('input[name="email"]', { timeout: 15000 });
    await page.fill('input[name="email"]', E2E_OWNER_EMAIL);
    await page.fill('input[name="password"]', E2E_OWNER_PASSWORD);
    await page.click('button:has-text("Unlock Dashboard")');

    // Verify 2FA challenge screen is displayed
    await expect(page.locator('input[name="totp"]')).toBeVisible({ timeout: 15000 });

    // Generate fresh TOTP code and enter
    const loginTotpCode = totp.generate();
    await page.fill('input[name="totp"]', loginTotpCode);
    await page.click('button:has-text("Verify & Enter")');
    await page.waitForURL(/\/admin\/orders/, { timeout: 20000 });
    await expect(page.getByRole('heading', { name: 'Owner Dashboard' })).toBeVisible({ timeout: 15000 });

    // ------------------------------------------------------------------------
    // Step 5: Login with Recovery Code
    // ------------------------------------------------------------------------
    await page.context().clearCookies();
    await page.goto(loginUrl);
    await page.waitForSelector('input[name="email"]', { timeout: 15000 });
    await page.fill('input[name="email"]', E2E_OWNER_EMAIL);
    await page.fill('input[name="password"]', E2E_OWNER_PASSWORD);
    await page.click('button:has-text("Unlock Dashboard")');

    await expect(page.locator('input[name="totp"]')).toBeVisible({ timeout: 15000 });
    await page.click('button:has-text("Use a recovery code instead")');
    await expect(page.locator('input[name="recoveryCode"]')).toBeVisible({ timeout: 15000 });

    await page.fill('input[name="recoveryCode"]', recoveryCodes[0]);
    await page.click('button:has-text("Verify Recovery Code")');
    await page.waitForURL(/\/admin\/orders/, { timeout: 20000 });
    await expect(page.getByRole('heading', { name: 'Owner Dashboard' })).toBeVisible({ timeout: 15000 });

    // ------------------------------------------------------------------------
    // Step 6: Verify Recovery Code Single-Use (replay recoveryCodes[0])
    // ------------------------------------------------------------------------
    await page.context().clearCookies();
    await page.goto(loginUrl);
    await page.waitForSelector('input[name="email"]', { timeout: 15000 });
    await page.fill('input[name="email"]', E2E_OWNER_EMAIL);
    await page.fill('input[name="password"]', E2E_OWNER_PASSWORD);
    await page.click('button:has-text("Unlock Dashboard")');

    await expect(page.locator('input[name="totp"]')).toBeVisible({ timeout: 15000 });
    await page.click('button:has-text("Use a recovery code instead")');
    await expect(page.locator('input[name="recoveryCode"]')).toBeVisible({ timeout: 15000 });

    await page.fill('input[name="recoveryCode"]', recoveryCodes[0]);
    await page.click('button:has-text("Verify Recovery Code")');

    // Error must be displayed and URL must remain on login
    await expect(page.locator('[role="alert"]')).toBeVisible({ timeout: 15000 });
    expect(page.url()).not.toContain('/admin/orders');

    // ------------------------------------------------------------------------
    // Step 7: Disable 2FA
    // ------------------------------------------------------------------------
    // Log in using second recovery code (recoveryCodes[1])
    await page.context().clearCookies();
    await page.goto(loginUrl);
    await page.waitForSelector('input[name="email"]', { timeout: 15000 });
    await page.fill('input[name="email"]', E2E_OWNER_EMAIL);
    await page.fill('input[name="password"]', E2E_OWNER_PASSWORD);
    await page.click('button:has-text("Unlock Dashboard")');

    await expect(page.locator('input[name="totp"]')).toBeVisible({ timeout: 15000 });
    await page.click('button:has-text("Use a recovery code instead")');
    await expect(page.locator('input[name="recoveryCode"]')).toBeVisible({ timeout: 15000 });
    await page.fill('input[name="recoveryCode"]', recoveryCodes[1]);
    await page.click('button:has-text("Verify Recovery Code")');
    await page.waitForURL(/\/admin\/orders/, { timeout: 20000 });

    // Navigate to security settings
    await page.goto(securityUrl);
    await expect(page.locator('text=Two-Factor Authentication is Enabled')).toBeVisible({ timeout: 15000 });

    // Click Disable 2FA button to reveal disable form
    await page.click('button:has-text("Disable 2FA")');

    // Fill disable form with password and unused recovery code (recoveryCodes[2])
    const disableForm = page.locator('form:has-text("Disable Two-Factor")');
    await expect(disableForm).toBeVisible({ timeout: 15000 });
    await disableForm.locator('input[type="password"]').fill(E2E_OWNER_PASSWORD);
    await disableForm.locator('input[placeholder*="123456"]').fill(recoveryCodes[2]);
    await disableForm.locator('button[type="submit"]:has-text("Disable 2FA")').click();

    // Expect status to become disabled
    await expect(page.locator('button:has-text("Enable 2FA")')).toBeVisible({ timeout: 15000 });

    // Clear throttle records in DB to prevent durable throttle lock
    await supabase.from('auth_throttle').delete().ilike('key', '%admin:%');

    // Verify single-step login without 2FA.
    // Use expect.poll to handle the 60s in-memory rate-limiter window cooling down
    // after the rapid sequence of 5 previous logins.
    await page.context().clearCookies();
    await page.goto(loginUrl);
    await page.waitForSelector('input[name="email"]', { timeout: 15000 });

    await expect.poll(
      async () => {
        const passwordInput = page.locator('input[name="password"]');
        if (await passwordInput.isVisible()) {
          await page.fill('input[name="email"]', E2E_OWNER_EMAIL);
          await passwordInput.fill(E2E_OWNER_PASSWORD);
          await page.click('button:has-text("Unlock Dashboard")');
        }
        return page.url().includes('/admin/orders');
      },
      { message: 'Waiting for single-step login redirect to /admin/orders', timeout: 70000, intervals: [3000, 5000] }
    ).toBe(true);

    await expect(page.getByRole('heading', { name: 'Owner Dashboard' })).toBeVisible({ timeout: 15000 });
  });
});
