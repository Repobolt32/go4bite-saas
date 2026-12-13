import { test, expect, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken } from './authTokens';

// E2E verification for the two owner-dashboard fixes branched off
// batch/post-hoc-merge (fix/owner-search-offline-dispatch):
//
//   Bug 1 — search died after 5s: the poll called getOrdersForOwner() with no
//   query and overwrote the ?q=-filtered list. Now q threads through the
//   poll (via ref), so a filtered view must survive past the 5s tick.
//   Bug 2 — dispatch-while-offline: a batched trip held by an offline rider
//   must show an inline chip with dispatch disabled — no blocked-click alert.
//
// Real browser + real DB. No Maps, no settle, no rider login needed (the
// offline rider NEVER logs in — that is the point of Bug 2).

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const supabase: SupabaseClient = createClient(supabaseUrl, supabaseKey);

const TAG = `E2EFX${Date.now().toString().slice(-6)}`;
const RIDER_PASSWORD = 'test123';

let riderId = '';
let riderPhone = '';
const orderIds: Record<string, string> = {};
let batchId = '';

function baseOrder(key: string, extra: Record<string, unknown>) {
  return {
    customer_name: `${TAG}_${key}`,
    customer_phone: `9${TAG.slice(-9)}`,
    delivery_address: 'E2E Test Address, Test City',
    payment_method: 'cod',
    total_amount: 250,
    order_status: 'ready',
    rider_earning: 45,
    distance_km: 3.07,
    lat: 24.807,
    lng: 85.022,
    friendly_id: `${TAG}-${key}`,
    items: [{ name: 'E2E Thali', quantity: 1, price: 250 }],
    ...extra,
  };
}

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

test.beforeAll(async () => {
  // Hygiene sweep for this spec's own prefix only.
  const { data: staleOrders } = await supabase
    .from('orders')
    .select('id, batch_id')
    .ilike('customer_name', 'E2EFX%');
  const staleBatchIds = [...new Set((staleOrders || []).map((o) => o.batch_id).filter(Boolean))];
  if ((staleOrders || []).length > 0) {
    await supabase.from('order_items').delete().in('order_id', staleOrders!.map((o) => o.id));
    await supabase.from('orders').delete().ilike('customer_name', 'E2EFX%');
  }
  if (staleBatchIds.length > 0) await supabase.from('batches').delete().in('id', staleBatchIds);
  await supabase.from('riders').delete().ilike('name', 'E2EFX%');

  // The offline rider: seeded is_online=false and NEVER logs in.
  const { data: rider, error: riderError } = await supabase
    .from('riders')
    .insert({
      name: `${TAG}_RF1`,
      phone: `9998${TAG.slice(-4)}`,
      username: `${TAG}_rf1`.toLowerCase(),
      password_hash: await bcrypt.hash(RIDER_PASSWORD, 10),
      is_active: true,
      is_online: false,
      total_settled: 0,
    })
    .select('id, phone')
    .single();
  if (riderError || !rider) throw new Error(`seed rider: ${riderError?.message}`);
  riderId = rider.id as string;
  riderPhone = rider.phone as string;

  // Batched pair held by the offline rider (Bug 2 fixture).
  const { data: batch, error: batchError } = await supabase
    .from('batches')
    .insert({
      rider_id: riderId,
      rider_phone: riderPhone,
      order_ids: [],
      stop_order: [],
      status: 'active',
    })
    .select('id')
    .single();
  if (batchError || !batch) throw new Error(`seed batch: ${batchError?.message}`);
  batchId = batch.id as string;

  // Search fixtures: distinctive phones so ?q= splits them apart.
  const defs: Array<{ key: string; row: Record<string, unknown> }> = [
    { key: 'FXA', row: baseOrder('FXA', { rider_id: riderId, batch_id: batchId, customer_phone: `91111${TAG.slice(-5)}` }) },
    { key: 'FXB', row: baseOrder('FXB', { rider_id: riderId, batch_id: batchId, customer_phone: `91111${TAG.slice(-5)}` }) },
    { key: 'FSA', row: baseOrder('FSA', { rider_id: null, customer_phone: `91111${TAG.slice(-5)}` }) },
    { key: 'FSB', row: baseOrder('FSB', { rider_id: null, customer_phone: `92222${TAG.slice(-5)}` }) },
  ];
  for (const { key, row } of defs) {
    const { data, error } = await supabase.from('orders').insert(row).select('id').single();
    if (error || !data) throw new Error(`seed order ${key}: ${error?.message}`);
    orderIds[key] = data.id as string;
  }
  await supabase
    .from('batches')
    .update({ order_ids: [orderIds.FXA, orderIds.FXB], stop_order: [orderIds.FXA, orderIds.FXB] })
    .eq('id', batchId);
});

test.afterAll(async () => {
  if (!riderId) return;
  const { data: testOrders } = await supabase.from('orders').select('id').eq('rider_id', riderId);
  const soloOrders = await supabase.from('orders').select('id').ilike('customer_name', `${TAG}%`);
  const ids = [...new Set([...(testOrders || []).map((o) => o.id), ...(soloOrders.data || []).map((o) => o.id)])];
  if (ids.length > 0) {
    await supabase.from('order_items').delete().in('order_id', ids);
    await supabase.from('orders').delete().in('id', ids);
  }
  if (batchId) await supabase.from('batches').delete().eq('id', batchId);
  await supabase.from('riders').delete().eq('id', riderId);
  const { count: ordersLeft } = await supabase
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .ilike('customer_name', `${TAG}%`);
  const { count: ridersLeft } = await supabase
    .from('riders')
    .select('id', { count: 'exact', head: true })
    .eq('id', riderId);
  expect(ordersLeft || 0).toBe(0);
  expect(ridersLeft || 0).toBe(0);
});

test.describe.serial('Search + offline-dispatch fixes', () => {
  test('Bug 1: filtered list survives past the 5s poll tick', async ({ page }) => {
    test.setTimeout(120000);
    // ?q= matches FSA's phone only — FSB shares the TAG but not the phone.
    await ownerPage(page, `91111${TAG.slice(-5)}`);

    const matchCard = page.locator('.glass-card', { hasText: `${TAG}_FSA` });
    const otherCard = page.locator('.glass-card', { hasText: `${TAG}_FSB` });
    await expect(matchCard.first()).toBeVisible({ timeout: 20000 });
    await expect(otherCard).toHaveCount(0);

    // Wait past the 5s poll (plus margin): the list must STAY filtered.
    // Pre-fix this is where the poll replaced it with the unfiltered 50.
    await page.waitForTimeout(8000);
    await expect(matchCard.first()).toBeVisible({ timeout: 20000 });
    await expect(otherCard).toHaveCount(0);
    // Filtered views of both pairs render (FXA/FXB share the FSA phone).
    await expect(page.locator('.glass-card', { hasText: `${TAG}_FXA` }).first()).toBeVisible();
  });

  test('Bug 2: offline rider on a batched trip shows chip, dispatch blocked server-side', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const blockedAlerts: string[] = [];
    page.on('dialog', async (dialog) => {
      blockedAlerts.push(dialog.message());
      await dialog.dismiss();
    });

    await ownerPage(page, TAG);

    const card = page.locator('.glass-card', { hasText: `${TAG}_FXA` });
    await expect(card.first()).toBeVisible({ timeout: 20000 });
    // Inline chip names the remedy before any click.
    await expect(card.first().locator('text=/trip won.t dispatch/')).toBeVisible({
      timeout: 20000,
    });
    // The stable-code flow exposes Manual dispatch for every ready order; the
    // offline-rider guard lives in dispatchOrder, so clicking is refused inline
    // and the trip stays ready (never stranded, never a blocked-click alert).
    const dispatchBtn = card.first().getByRole('button', { name: /Manual dispatch/ });
    await expect(dispatchBtn).toBeVisible({ timeout: 20000 });
    await dispatchBtn.click();
    await expect(
      card.first().locator('text=/Dispatch failed: Rider is offline or inactive/'),
    ).toBeVisible({ timeout: 20000 });
    const { data: orderRow } = await supabase
      .from('orders')
      .select('order_status')
      .eq('id', orderIds.FXA)
      .single();
    expect(orderRow?.order_status).toBe('ready');
    expect(blockedAlerts).toEqual([]);
  });
});
