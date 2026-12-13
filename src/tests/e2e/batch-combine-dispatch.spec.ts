import { test, expect, type Page, type Browser } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken } from './authTokens';

// E2E for the owner one-tap combine path (combineAndDispatch → join_batch):
// a rider-held ready order A + an unassigned ready order B. Proves the
// recommendation chip, the atomic join, the two-stop dispatch, and that the
// rider then sees ONE grouped trip card. The post-hoc merge path
// (join_batch_held_pair) is covered separately in batch-posthoc-merge.spec.ts.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase: SupabaseClient = createClient(supabaseUrl, supabaseKey);

const TAG = `E2ECB${Date.now().toString().slice(-6)}`;
const RIDER_PASSWORD = 'test123';

const DIST_A = 3.07;
const DIST_B = 3.26;
const SOLO_A = 40;
const SOLO_B = 40;

let rider: { id: string; phone: string; name: string };
let orderAId = '';
let orderBId = '';
let batchId = '';

test.beforeAll(async () => {
  // Hermetic reruns: sweep a killed run's leftovers before seeding.
  const { data: staleOrders } = await supabase
    .from('orders')
    .select('id, batch_id')
    .ilike('customer_name', 'E2ECB%');
  const staleBatchIds = [...new Set((staleOrders || []).map((o) => o.batch_id).filter(Boolean))];
  if ((staleOrders || []).length > 0) {
    await supabase.from('order_items').delete().in('order_id', staleOrders!.map((o) => o.id));
    await supabase.from('orders').delete().ilike('customer_name', 'E2ECB%');
  }
  if (staleBatchIds.length > 0) await supabase.from('batches').delete().in('id', staleBatchIds);
  const { data: staleRiders } = await supabase.from('riders').select('id').ilike('name', 'E2ECB%');
  if ((staleRiders || []).length > 0) {
    await supabase.from('rider_settlements').delete().in('rider_id', staleRiders!.map((r) => r.id));
    await supabase.from('riders').delete().ilike('name', 'E2ECB%');
  }

  const phone = `9998${TAG.slice(-6)}`;
  const { data: riderRow, error: riderError } = await supabase
    .from('riders')
    .insert({
      name: `${TAG}_R`,
      phone,
      username: `${TAG}_r`.toLowerCase(),
      password_hash: await bcrypt.hash(RIDER_PASSWORD, 10),
      is_active: true,
      is_online: true,
      total_settled: 0,
    })
    .select('id, phone')
    .single();
  if (riderError || !riderRow) throw new Error(`seed rider: ${riderError?.message}`);
  rider = { id: riderRow.id as string, phone: riderRow.phone as string, name: `${TAG}_R` };

  const def = (key: string, riderId: string | null, lat: number, lng: number, distKm: number, earning: number) => ({
    customer_name: `${TAG}_${key}`,
    customer_phone: `9${TAG.slice(-9)}`,
    delivery_address: 'E2E Test Address, Test City',
    payment_method: 'cod',
    total_amount: 250,
    order_status: 'ready',
    rider_id: riderId,
    rider_earning: earning,
    distance_km: distKm,
    lat,
    lng,
    prep_deadline: '2099-01-01T00:00:00.000Z',
    friendly_id: `${TAG}-${key}`,
    items: [{ name: 'E2E Thali', quantity: 1, price: 250 }],
  });

  const { data: a, error: aError } = await supabase
    .from('orders')
    .insert(def('CA', rider.id, 24.807, 85.022, DIST_A, SOLO_A))
    .select('id')
    .single();
  if (aError || !a) throw new Error(`seed order A: ${aError?.message}`);
  orderAId = a.id as string;

  const { data: b, error: bError } = await supabase
    .from('orders')
    .insert(def('CB', null, 24.811, 85.026, DIST_B, SOLO_B))
    .select('id')
    .single();
  if (bError || !b) throw new Error(`seed order B: ${bError?.message}`);
  orderBId = b.id as string;
});

test.afterAll(async () => {
  if (orderAId) {
    await supabase.from('order_items').delete().in('order_id', [orderAId, orderBId]);
    await supabase.from('orders').delete().in('id', [orderAId, orderBId]);
  }
  if (batchId) await supabase.from('batches').delete().eq('id', batchId);
  if (rider) {
    await supabase.from('rider_settlements').delete().eq('rider_id', rider.id);
    await supabase.from('riders').delete().eq('id', rider.id);
  }
  const { count: ordersLeft } = await supabase
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .ilike('customer_name', 'E2ECB%');
  const { count: ridersLeft } = await supabase
    .from('riders')
    .select('id', { count: 'exact', head: true })
    .eq('id', rider?.id ?? '00000000-0000-0000-0000-000000000000');
  expect(ordersLeft || 0).toBe(0);
  expect(ridersLeft || 0).toBe(0);
});

async function ownerPage(page: Page, q: string): Promise<void> {
  const adminToken = await mintAdminToken();
  await page.context().addCookies([
    {
      name: '__Host-admin_session',
      value: adminToken,
      url: 'http://localhost:3000',
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
    },
  ]);
  const response = await page.goto(`/admin/orders?q=${q}`);
  expect(response?.status()).toBe(200);
  await expect(page.locator('text=Owner Dashboard')).toBeVisible({ timeout: 20000 });
}

test('owner combines unassigned B onto held A, dispatches both stops, rider sees one trip', async ({
  page,
  browser,
}) => {
  test.setTimeout(180000);
  const combineFailures: string[] = [];
  page.on('dialog', async (dialog) => {
    if (dialog.message().startsWith('Failed to combine:')) {
      combineFailures.push(dialog.message());
    }
    await dialog.dismiss();
  });

  await ownerPage(page, `${TAG}_CB`);

  // Recommendation chip lands on the unassigned B card on the 5s poll.
  const cardB = page.locator('.glass-card', { hasText: `${TAG}_CB` }).first();
  const combineButton = cardB.locator('button:has-text("Combine with")');
  await expect(cardB.locator('text=RECOMMEND: Batch onto')).toBeVisible({ timeout: 40000 });
  await expect(combineButton).toContainText(rider.name, { timeout: 20000 });
  await expect(cardB.locator('text=1 rider · 1 trip · 2 stops')).toBeVisible();

  await combineButton.click();

  // Live Maps route inside combineAndDispatch: poll the DB for the shared batch.
  await expect
    .poll(
      async () => {
        if (combineFailures.length > 0) throw new Error(combineFailures.join(' | '));
        const toast = (await page.locator('div[role="status"]').allInnerTexts()).find((t) =>
          t.includes('Failed to combine'),
        );
        if (toast) throw new Error(`combineAndDispatch failed: ${toast}`);
        const { data } = await supabase
          .from('orders')
          .select('id, batch_id')
          .in('id', [orderAId, orderBId]);
        return (data || []).filter((o) => o.batch_id !== null).length;
      },
      { timeout: 30000, intervals: [500] },
    )
    .toBe(2);
  expect(combineFailures).toEqual([]);

  // One atomic trip in the DB: shared batch, stop order, B now rider-held.
  const { data: merged } = await supabase
    .from('orders')
    .select('id, batch_id, batch_index, rider_id, rider_earning')
    .in('id', [orderAId, orderBId]);
  expect(merged).toHaveLength(2);
  const byId = new Map((merged || []).map((o) => [o.id as string, o]));
  batchId = byId.get(orderAId)!.batch_id as string;
  expect(batchId).not.toBeNull();
  expect(byId.get(orderBId)!.batch_id).toBe(batchId);
  expect(byId.get(orderAId)!.batch_index).toBe(1);
  expect(byId.get(orderBId)!.batch_index).toBe(2);
  expect(byId.get(orderBId)!.rider_id).toBe(rider.id);
  expect(Number(byId.get(orderAId)!.rider_earning)).toBe(SOLO_A);
  expect(Number(byId.get(orderBId)!.rider_earning)).toBe(SOLO_B);

  const { data: batch } = await supabase
    .from('batches')
    .select('id, rider_id')
    .eq('id', batchId)
    .single();
  expect(batch).not.toBeNull();
  expect(batch!.rider_id).toBe(rider.id);

  // The just-combined card tells the owner dispatch moves BOTH stops.
  const combinedCard = page.locator('.glass-card', { hasText: `${TAG}_CB` }).first();
  await expect(combinedCard.locator('text=Combined with')).toBeVisible({ timeout: 20000 });
  await expect(combinedCard.locator('text=Stop 2 of 2 — tap Dispatch')).toBeVisible();

  // Manual dispatch on either stop dispatches the whole pair atomically.
  await combinedCard.getByRole('button', { name: /manual dispatch/i }).click();
  await expect
    .poll(
      async () => {
        const { data } = await supabase
          .from('orders')
          .select('id, order_status')
          .in('id', [orderAId, orderBId]);
        return (data || []).filter((o) => o.order_status === 'out_for_delivery').length;
      },
      { timeout: 30000, intervals: [500] },
    )
    .toBe(2);

  // Rider sees ONE grouped trip card (not two independent cards).
  const riderContext = await (browser as Browser).newContext();
  const riderPage = await riderContext.newPage();
  try {
    await riderPage.goto('/rider/login');
    await riderPage.waitForSelector('input[placeholder="Phone Number"]', { timeout: 15000 });
    await riderPage.fill('input[placeholder="Phone Number"]', rider.phone);
    await riderPage.fill('input[placeholder="Password"]', RIDER_PASSWORD);
    await riderPage.click('button:has-text("Login")');
    await riderPage.waitForURL('/rider/dashboard', { timeout: 20000 });

    await expect(riderPage.locator('text=Batch Trip · 2 stops')).toBeVisible({ timeout: 30000 });
    await expect(riderPage.locator('text=Combined by restaurant')).toBeVisible();
    const bodyText = (await riderPage.locator('body').innerText()) || '';
    expect(bodyText).not.toContain('##');
  } finally {
    await riderContext.close();
  }
});
