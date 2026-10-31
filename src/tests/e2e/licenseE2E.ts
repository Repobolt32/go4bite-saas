import type { Page } from '@playwright/test';

/**
 * License E2E helpers. The license specs run against the dedicated dev
 * server on port 3002 (see playwright.config.ts) so only the drill row
 * `test-drill-resto` is ever flipped — the real row is never touched.
 */

export const DRILL_ID = 'test-drill-resto';
export const LICENSE_BASE_URL = 'http://localhost:3002';

export function daysFromToday(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

async function patchDrillRow(body: Record<string, unknown>): Promise<void> {
  const base = process.env.NEXT_PUBLIC_LICENSE_URL;
  const key = process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error('Missing NEXT_PUBLIC_LICENSE_URL or CENTRAL_SUPABASE_SERVICE_ROLE_KEY');

  const res = await fetch(`${base}/rest/v1/restaurants?restaurant_id=eq.${DRILL_ID}`, {
    method: 'PATCH',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`license seed failed ${res.status} ${await res.text()}`);
}

export async function seedLicense(row: { active: boolean; plan_expiry: string | null }): Promise<void> {
  await patchDrillRow(row);
}

export async function restoreLicense(): Promise<void> {
  await patchDrillRow({
    active: true,
    plan_expiry: daysFromToday(1),
    plan_id: 'starter',
    included_orders: 1,
    overage_rate: 2.5,
    price_locked: false,
  });
}

export async function loginAsOwner(page: Page): Promise<void> {
  await page.goto('/admin/login', { waitUntil: 'networkidle', timeout: 60000 });
  const input = page.locator('input[type="password"]');
  await input.waitFor({ state: 'visible', timeout: 15000 });
  await input.fill(process.env.ADMIN_PASSWORD ?? '');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/orders/, { timeout: 60000 });
}
