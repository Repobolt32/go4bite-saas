import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { mintAdminToken } from './authTokens';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
let supabase: ReturnType<typeof createClient>;

const FEE_COLUMNS = [
  'delivery_fee_upto_2_km',
  'delivery_fee_upto_3_km',
  'delivery_fee_upto_5_km',
  'delivery_fee_after_5_base',
  'delivery_fee_after_5_per_km',
] as const;

const SAVE_NON_DEFAULT = {
  delivery_fee_upto_2_km: '40',
  delivery_fee_upto_3_km: '50',
  delivery_fee_upto_5_km: '60',
  delivery_fee_after_5_base: '20',
  delivery_fee_after_5_per_km: '9',
};

let priorFees: Record<string, string | number | null> | null = null;
let priorHours: { open_time: string | null; close_time: string | null } | null = null;

async function writeFees(values: Record<string, string | number | null>) {
  const { error } = await supabase.from('app_settings').update(values).eq('id', 'global');
  if (error) throw new Error(`Failed to write app_settings fees: ${error.message}`);
}

test.beforeAll(async () => {
  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      'E2E env missing — NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY/SUPABASE_SERVICE_ROLE_KEY are required for the delivery settings acceptance spec.',
    );
  }
  supabase = createClient(supabaseUrl, supabaseKey);

  const { data: feeRow, error: feeErr } = await supabase
    .from('app_settings')
    .select(FEE_COLUMNS.join(', '))
    .eq('id', 'global')
    .single();
  if (feeErr || !feeRow) throw new Error(`Failed to snapshot app_settings fees: ${feeErr?.message ?? 'no row'}`);
  priorFees = Object.fromEntries(FEE_COLUMNS.map((col) => [col, feeRow[col] ?? null]));

  const { data: hoursRow, error: hoursErr } = await supabase
    .from('restaurant_settings')
    .select('open_time, close_time')
    .eq('id', 1)
    .single();
  if (hoursErr || !hoursRow) throw new Error(`Failed to snapshot restaurant hours: ${hoursErr?.message ?? 'no row'}`);
  priorHours = { open_time: hoursRow.open_time ?? null, close_time: hoursRow.close_time ?? null };

  await writeFees(SAVE_NON_DEFAULT);
});

test.afterAll(async () => {
  try {
    if (priorFees) await writeFees(priorFees);
  } finally {
    if (supabase && priorHours) {
      const { error } = await supabase.from('restaurant_settings').update(priorHours).eq('id', 1);
      if (error) throw new Error(`Failed to restore restaurant hours: ${error.message}`);
    }
  }
});

test('delivery settings: invalid cadence is rejected, valid save persists, DB reflects it', async ({ page, context }) => {
  test.setTimeout(180_000);

  await context.addCookies([
    { name: '__Host-admin_session', value: await mintAdminToken(), url: 'http://localhost:3000', httpOnly: true, secure: true, sameSite: 'Strict' },
  ]);

  await page.goto('/admin/settings?tab=delivery');
  await expect(page.getByRole('button', { name: /save delivery settings/i })).toBeVisible();
  await expect(page.getByLabel('Delivery fee up to 3 km')).toHaveValue('50', { timeout: 90_000 });

  await page.getByLabel('Delivery fee up to 2 km').fill('90');
  await page.getByRole('button', { name: /save delivery settings/i }).click();
  await expect(page.locator('p[role="alert"]')).toContainText(/monotonic|non-decreasing|Fee slabs/i);
  await expect
    .poll(async () => {
      const { data } = await supabase
        .from('app_settings')
        .select('delivery_fee_upto_2_km')
        .eq('id', 'global')
        .single();
      return Number(data?.delivery_fee_upto_2_km);
    })
    .toBe(40);

  await page.getByLabel('Delivery fee up to 2 km').fill('40');
  await page.getByRole('button', { name: /save delivery settings/i }).click();
  await expect(page.getByText('Delivery settings saved.')).toBeVisible({ timeout: 60_000 });

  const { data, error } = await supabase
    .from('app_settings')
    .select(FEE_COLUMNS.join(', '))
    .eq('id', 'global')
    .single();
  if (error) throw new Error(`Failed to read app_settings fees: ${error.message}`);
  expect({
    delivery_fee_upto_2_km: Number(data?.delivery_fee_upto_2_km),
    delivery_fee_upto_3_km: Number(data?.delivery_fee_upto_3_km),
    delivery_fee_upto_5_km: Number(data?.delivery_fee_upto_5_km),
    delivery_fee_after_5_base: Number(data?.delivery_fee_after_5_base),
    delivery_fee_after_5_per_km: Number(data?.delivery_fee_after_5_per_km),
  }).toEqual({
    delivery_fee_upto_2_km: 40,
    delivery_fee_upto_3_km: 50,
    delivery_fee_upto_5_km: 60,
    delivery_fee_after_5_base: 20,
    delivery_fee_after_5_per_km: 9,
  });
});
