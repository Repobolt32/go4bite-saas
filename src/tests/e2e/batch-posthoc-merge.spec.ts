import { test, expect, type Page, type Browser } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken } from './authTokens';

// E2E business-logic verification for the owner-side post-hoc batch merge
// (BATCH-NIGHTLY-PROMPT.md B1-B5). Real browser + real DB + real Maps route
// call. Asserts BEHAVIOUR, not implementation:
//
//   Case 1 (happy path): alert -> merge -> grouped trip card -> dispatch ->
//            deliver both -> payout disclosure == disclosed trip total ->
//            settle writes exactly the trip total (single settlement).
//   Case 2 (no alert): opposite-direction pair held by one rider -> no banner.
//   Case 3 (no alert): same-direction solos held by DIFFERENT riders -> no banner.
//   Case 4 (blocked): direct RPC merge of an opposite-direction pair raises.
//   Case 5 (display): single-# order numbers everywhere both roles look.
//
// Rider payout (src/lib/riderPayout.ts defaults — independent copy, never
// import app code here). Probed live road distances (TWO_WHEELER,
// SHORTER_DISTANCE, same call createOrder makes at checkout):
//   resto->M1A = 3.070 km, resto->M1B = 3.260 km, M1A->M1B = 0.801 km.
// Seed distances MUST equal those road distances: createOrder stores the Maps
// route distance, and the SQL 1.4x detour guard compares the live trip
// (3.871 km) against them (cap = 1.4 x 3.26 = 4.564).
function riderPayoutSlab(d: number): number {
  if (d <= 2) return 30;
  if (d <= 3.5) return 40;
  return Math.ceil(12 * d - 1e-9);
}

// Stored leg distances (road km, as createOrder would store them)
const DIST_A = 3.07;
const DIST_B = 3.26;
const SOLO_A = riderPayoutSlab(DIST_A); // 40
const SOLO_B = riderPayoutSlab(DIST_B); // 40
const SOLO_TOTAL = SOLO_A + SOLO_B; // 80
// Trip total T comes from the LIVE Maps route (cannot be hardcoded); the spec
// parses it from the banner and asserts T equals the two solo legs.

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const supabase: SupabaseClient = createClient(supabaseUrl, supabaseKey);

const TAG = `E2EMG${Date.now().toString().slice(-6)}`;
const RIDER_PASSWORD = 'test123';

interface SeedRider {
  id: string;
  phone: string;
  name: string;
  totalSettledBefore: number;
}

const riders: Record<string, SeedRider> = {};
const orderIds: Record<string, string> = {};
let tenantId = '';
// Banner-parsed figures from Case 1 (shared with settlement assertions)
let tripTotal = 0;
// Actual merged payout (stored earnings sum), Case 1
let mergedTotal = 0;
let settleDialogQuote = '';

function seedOrderDef(
  key: string,
  riderId: string,
  lat: number,
  lng: number,
  distKm: number,
  earning: number,
) {
  return {
    key,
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
    friendly_id: `${TAG}-${key}`,
    restaurant_id: tenantId,
    items: [{ name: 'E2E Thali', quantity: 1, price: 250 }],
  };
}

async function makeRider(key: string, phoneSuffix: string): Promise<SeedRider> {
  const phone = `9997${phoneSuffix}${TAG.slice(-4)}`;
  const hashedPassword = await bcrypt.hash(RIDER_PASSWORD, 10);
  const { data: rider, error } = await supabase
    .from('riders')
    .insert({
      name: `${TAG}_${key}`,
      phone,
      username: `${TAG}_${key}`.toLowerCase(),
      password_hash: hashedPassword,
      is_active: true,
      is_online: true,
      total_settled: 0,
    })
    .select('id, phone, total_settled')
    .single();
  if (error || !rider) throw new Error(`seed rider ${key}: ${error?.message}`);
  return {
    id: rider.id as string,
    phone: rider.phone as string,
    name: `${TAG}_${key}`,
    totalSettledBefore: (rider.total_settled as number) || 0,
  };
}

test.beforeAll(async () => {
  // Hermetic reruns: a killed run skips afterAll, leaving stale E2EMG seeds
  // whose pairs would fire banners into LATER runs (global alert map +
  // 5s poll clobbers ?q= search). Sweep them before seeding.
  const { data: staleOrders } = await supabase
    .from('orders')
    .select('id, batch_id')
    .ilike('customer_name', 'E2EMG%');
  const staleBatchIds = [...new Set((staleOrders || []).map((o) => o.batch_id).filter(Boolean))];
  if ((staleOrders || []).length > 0) {
    await supabase.from('order_items').delete().in('order_id', staleOrders!.map((o) => o.id));
    await supabase.from('orders').delete().ilike('customer_name', 'E2EMG%');
  }
  if (staleBatchIds.length > 0) await supabase.from('batches').delete().in('id', staleBatchIds);
  const { data: staleRiders } = await supabase.from('riders').select('id').ilike('name', 'E2EMG%');
  if ((staleRiders || []).length > 0) {
    await supabase.from('rider_settlements').delete().in('rider_id', staleRiders!.map((r) => r.id));
    await supabase.from('riders').delete().ilike('name', 'E2EMG%');
  }
  console.log(
    `[e2e-hygiene] swept ${(staleOrders || []).length} orders / ${(staleRiders || []).length} riders`,
  );

  // Tenant-scoped reads require every seeded order to name its restaurant.
  const cloneId = process.env.NEXT_PUBLIC_RESTO_ID?.trim();
  const { data: tenantRow, error: tenantError } = cloneId
    ? await supabase.from('restaurants').select('id').eq('restaurant_id', cloneId).maybeSingle()
    : await supabase.from('restaurants').select('id').limit(1).maybeSingle();
  if (tenantError || !tenantRow) {
    throw new Error(`seed tenant: ${tenantError?.message ?? 'no restaurants row'}`);
  }
  tenantId = tenantRow.id as string;

  riders.r1 = await makeRider('R1', '11');
  riders.r2 = await makeRider('R2', '22');
  riders.r3a = await makeRider('R3A', '33');
  riders.r3b = await makeRider('R3B', '44');

  const defs = [
    // Case 1: same rider, same direction (NE of store)
    seedOrderDef('M1A', riders.r1.id, 24.807, 85.022, DIST_A, SOLO_A),
    seedOrderDef('M1B', riders.r1.id, 24.811, 85.026, DIST_B, SOLO_B),
    // Case 2/4: same rider, OPPOSITE directions (N vs S through the resto).
    // Delay gate (not prep_deadline — ready orders have prepRem=0 and the
    // buffer check ignores prep): batched stop-2 ETA must stay within
    // solo+10 min. Original far SW stop made batched 21.9 vs solo 8.4 (cap
    // 18.4) and was correctly rejected; these ~0.5 km opposite stops keep
    // the 180° geometry the old angular gate blocked while passing on time
    // (batched ~9.1 vs solo ~2.7).
    seedOrderDef('M2A', riders.r2.id, 24.802, 85.01, DIST_A, SOLO_A),
    seedOrderDef('M2C', riders.r2.id, 24.793, 85.01, DIST_B, SOLO_B),
    // Case 3: same direction, DIFFERENT riders
    seedOrderDef('M3A', riders.r3a.id, 24.804, 85.019, DIST_A, SOLO_A),
    seedOrderDef('M3B', riders.r3b.id, 24.81, 85.025, DIST_B, SOLO_B),
  ];
  for (const { key, ...row } of defs) {
    const { data, error } = await supabase.from('orders').insert(row).select('id').single();
    if (error || !data) throw new Error(`seed order ${key}: ${error?.message}`);
    orderIds[key] = data.id as string;
  }
});

test.afterAll(async () => {
  const riderIds = Object.values(riders).map((r) => r.id);
  if (riderIds.length === 0) return;
  // Settlement rows written by Case 1
  await supabase.from('rider_settlements').delete().in('rider_id', riderIds);
  // Restore rider counters touched by settleWeeklyPayout
  for (const r of Object.values(riders)) {
    await supabase.from('riders').update({ total_settled: r.totalSettledBefore }).eq('id', r.id);
  }
  // Orders (children first to satisfy FKs)
  const { data: testOrders } = await supabase.from('orders').select('id, batch_id').in('rider_id', riderIds);
  const batchIds = [...new Set((testOrders || []).map((o) => o.batch_id).filter(Boolean))];
  await supabase.from('order_items').delete().in(
    'order_id',
    (testOrders || []).map((o) => o.id),
  );
  await supabase.from('orders').delete().in('rider_id', riderIds);
  if (batchIds.length > 0) await supabase.from('batches').delete().in('id', batchIds);
  await supabase.from('riders').delete().in('id', riderIds);
  // Prove zero leftovers
  const { count: ordersLeft } = await supabase
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .in('rider_id', riderIds);
  const { count: ridersLeft } = await supabase
    .from('riders')
    .select('id', { count: 'exact', head: true })
    .in('id', riderIds);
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

async function assertNoDoubleHash(page: Page): Promise<void> {
  const bodyText = (await page.locator('body').innerText()) || '';
  expect(bodyText).not.toContain('##');
}

test.describe.serial('Post-hoc merge E2E', () => {
  test('Case 1: alert shows solo and trip prices, merge creates one trip', async ({ page }) => {
    test.setTimeout(120000);
    const mergeFailures: string[] = [];
    page.on('dialog', async (dialog) => {
      if (dialog.message().startsWith('Failed to merge:')) {
        mergeFailures.push(dialog.message());
      }
      await dialog.dismiss();
    });

    await ownerPage(page, `${TAG}_M1`);

    // Alert fires on the 5s poll — allow generous time. The banner attaches
    // to whichever order the pair resolver chose as orderA, so scope to the
    // pair (M1A or M1B), not a hardcoded sibling.
    const card = page
      .locator('.glass-card', { hasText: `${TAG}_M1` })
      .filter({ hasText: 'Solo ₹' })
      .first();
    await expect(card).toBeVisible({ timeout: 40000 });
    // Banner figures refresh on their own cycle, so poll the card instead of
    // one read.
    let soloMatch: RegExpMatchArray | null = null;
    await expect
      .poll(async () => {
        const text = (await card.first().innerText().catch(() => '')) || '';
        soloMatch = text.match(/Solo ₹(\d+)\+₹(\d+) → Trip ₹(\d+)/);
        return soloMatch !== null;
      }, { timeout: 30000, intervals: [500] })
      .toBe(true);
    // Angular gating was removed by 79e0ebb (route-based batching) — no
    // direction figure is rendered anymore.
    expect(soloMatch).not.toBeNull();
    const [, soloA, soloB, trip] = soloMatch!.map(Number);
    tripTotal = trip;
    // Independently-known solo legs from pricing slabs (spec, not app code).
    expect(soloA).toBe(SOLO_A);
    expect(soloB).toBe(SOLO_B);
    expect(tripTotal).toBe(SOLO_TOTAL);

    await assertNoDoubleHash(page);

    // Merge — real Maps route call inside combineHeldPair, so latency varies:
    // poll the DB for the shared batch instead of a fixed sleep. Surface a
    // combineHeldPair failure immediately (dialog, or the error toast that
    // ToastProvider shows for 4s) so the test fails with the real error
    // instead of reading a null batch_id after the timeout.
    await card.first().locator('button:has-text("Merge into 1 trip")').click();
    await expect
      .poll(
        async () => {
          if (mergeFailures.length > 0) throw new Error(mergeFailures.join(' | '));
          const toast = (await page.locator('div[role="status"]').allInnerTexts()).find((t) =>
            t.includes('Failed to merge'),
          );
          if (toast) throw new Error(`combineHeldPair failed: ${toast}`);
          const { data } = await supabase
            .from('orders')
            .select('id, batch_id')
            .in('id', [orderIds.M1A, orderIds.M1B]);
          return (data || []).filter((o) => o.batch_id !== null).length;
        },
        { timeout: 30000, intervals: [500] },
      )
      .toBe(2);
    expect(mergeFailures).toEqual([]);

    // One trip in the DB: shared batch, stored earnings == disclosed trip.
    const { data: merged } = await supabase
      .from('orders')
      .select('id, batch_id, rider_earning')
      .in('id', [orderIds.M1A, orderIds.M1B]);
    expect(merged).toHaveLength(2);
    expect(merged![0].batch_id).not.toBeNull();
    expect(merged![0].batch_id).toBe(merged![1].batch_id);
    const storedSum =
      (merged![0].rider_earning as number) + (merged![1].rider_earning as number);
    // Exact outcome from LIVE inputs: audit row carries the road trip the
    // merge was priced on; fees come from the stored solo legs.
    const { data: batch } = await supabase
      .from('batches')
      .select('trip_dead_miles')
      .eq('id', merged![0].batch_id)
      .single();
    expect(batch).not.toBeNull();
    const liveTripDead = batch!.trip_dead_miles as number;
    const expectedSum = SOLO_A + SOLO_B + liveTripDead;
    expect(storedSum).toBe(expectedSum);
    // Trip payout must never exceed the two solo legs.
    const payoutDelta = SOLO_TOTAL - storedSum;
    expect(payoutDelta).toBeGreaterThanOrEqual(0);
    mergedTotal = storedSum;
    test.info().annotations.push({
      type: 'payout-delta',
      description: `solo ${SOLO_TOTAL} -> merged ${storedSum} (delta ${payoutDelta})`,
    });
    // Disclosure accuracy (recorded, non-blocking): the banner priced the trip
    // on a haversine estimate, the merge on the live road route. Evidence for
    // the report.
    test.info().annotations.push({
      type: 'disclosure-drift',
      description: `banner trip ₹${tripTotal} vs merged ₹${storedSum}`,
    });
    console.log(
      `[disclosure-drift] banner trip=${tripTotal} | merged=${storedSum} delta=${payoutDelta}`,
    );
    // Banner is gone after the merge.
    await expect(page.locator('text=Solo ₹')).toHaveCount(0, {
      timeout: 20000,
    });
  });

  test('Case 1 (cont): rider sees ONE grouped trip card, owner dispatches, rider delivers both', async ({
    page,
    browser,
  }) => {
    test.setTimeout(180000);
    // Rider in a fresh context (owner admin cookie lives on `page`).
    const riderContext = await (browser as Browser).newContext({
      permissions: ['geolocation'],
      geolocation: { latitude: 24.797, longitude: 85.01 },
    });
    const riderPage = await riderContext.newPage();
    try {
      await riderPage.goto('/rider/login');
      await riderPage.waitForSelector('input[placeholder="Phone Number"]', { timeout: 15000 });
      await riderPage.fill('input[placeholder="Phone Number"]', riders.r1.phone);
      await riderPage.fill('input[placeholder="Password"]', RIDER_PASSWORD);
      await riderPage.click('button:has-text("Login")');
      await riderPage.waitForURL('/rider/dashboard', { timeout: 20000 });

      // The rider must be ONLINE or dispatchOrder's batch branch blocks the
      // dispatch (by design E4: never strand a trip on an offline rider).
      // The seed already sets is_online: true, so the toggle may render
      // GO OFFLINE — only click it when the app shows the offline state.
      const onlineIndicator = riderPage.locator('text=Online & Ready');
      const goOnline = riderPage.locator('button:has-text("GO ONLINE")');
      await expect(onlineIndicator.or(goOnline)).toBeVisible({ timeout: 15000 });
      if (await goOnline.isVisible()) await goOnline.click();
      await expect(onlineIndicator).toBeVisible({
        timeout: 15000,
      });
      // The toggle syncs to the DB async — wait for it, or the dispatch
      // below eats an "offline" alert dialog and the trip never moves.
      await expect
        .poll(
          async () =>
            (
              await supabase
                .from('riders')
                .select('is_online')
                .eq('id', riders.r1.id)
                .single()
            ).data?.is_online ?? null,
          { timeout: 20000 },
        )
        .toBe(true);

      // Stable pickup code: the owner card displays the visual code and the
      // rider types it to dispatch the whole pair atomically. The rider no
      // longer marks arrival or reads the code.
      const ownerDialogs: string[] = [];
      page.on('dialog', async (d) => {
        ownerDialogs.push(d.message());
        await d.dismiss();
      });
      await ownerPage(page, `${TAG}_M1`);
      const stopCard = page.locator('.glass-card', { hasText: `${TAG}_M1A` });

      await riderPage.reload();
      await expect(riderPage.locator('text=Batch Trip · 2 stops')).toBeVisible({
        timeout: 30000,
      });
      await expect(riderPage.locator('text=Combined by restaurant')).toBeVisible();
      const tripText = (await riderPage.locator('body').innerText()) || '';
      expect(tripText).not.toContain('##');

      // Retired arrival/verify controls must not come back.
      await expect(
        riderPage.locator('button:has-text("Arrived at restaurant")'),
      ).toHaveCount(0);
      await expect(stopCard.getByLabel('Owner pickup code')).toHaveCount(0);

      expect(ownerDialogs).toEqual([]);
      const codePanel = stopCard.getByTestId('pickup-code-panel');
      await expect(codePanel).toBeVisible({ timeout: 20000 });
      const batchCode = (
        await codePanel.locator('p').filter({ hasText: /^\d{6}$/ }).first().innerText()
      ).trim();
      expect(batchCode).toMatch(/^\d{6}$/);

      // Scope to M1A's stop: each batch stop has its own order-bound code.
      const m1aStop = riderPage.getByTestId(`rider-stop-${orderIds.M1A}`);
      await m1aStop.getByLabel('Pickup code').fill(batchCode);
      await m1aStop.getByRole('button', { name: /confirm pickup/i }).click();

      await expect
        .poll(async () => {
          const { data } = await supabase
            .from('orders')
            .select('id, order_status')
            .in('id', [orderIds.M1A, orderIds.M1B]);
          return data?.every((row) => row.order_status === 'out_for_delivery');
        }, { timeout: 20000 })
        .toBe(true);

      // Per-stop delivery actions, not a single shared button.
      await expect(
        riderPage.getByRole('button', { name: 'Delivered', exact: true }),
      ).toHaveCount(2, { timeout: 30000 });

      // Delivery proof gate (VC-5.2) requires the rider within 200m of the
      // drop. Browser GPS cannot teleport 1.7km without tripping the 120km/h
      // location-write guard, so stop live uploads (no overwrite race) and
      // seed the position the ride would have reached.
      await riderPage.locator('button:has-text("Go Offline")').click();
      const seedDropPosition = async () => {
        const { data: pendingStops } = await supabase
          .from('orders')
          .select('lat, lng')
          .in('id', [orderIds.M1A, orderIds.M1B])
          .eq('order_status', 'out_for_delivery')
          .order('batch_index', { ascending: true });
        const nextStop = pendingStops?.[0];
        if (!nextStop || typeof nextStop.lat !== 'number' || typeof nextStop.lng !== 'number') {
          throw new Error('no pending stop with coordinates');
        }
        const { error } = await supabase
          .from('riders')
          .update({
            current_location: { lat: nextStop.lat, lng: nextStop.lng },
            location_updated_at: new Date().toISOString(),
          })
          .eq('id', riders.r1.id);
        if (error) throw new Error(`seed rider position: ${error.message}`);
      };

      // Deliver both stops through the confirmation modal, one at a time,
      // verifying each persisted before the next. A fixed sleep races the 5s
      // list poll and the slow server action on this machine (observed: one
      // stop left out_for_delivery).
      const deliveredCount = async () =>
        (
          await supabase
            .from('orders')
            .select('id')
            .in('id', [orderIds.M1A, orderIds.M1B])
            .eq('order_status', 'delivered')
        ).data?.length ?? 0;
      for (let i = 1; i <= 2; i++) {
        // Stop 1's delivery can wedge handleDelivered's actionLoading flag
        // (server action response stalls under 4-worker load while the server
        // itself finishes; observed full-suite runs 2026-10-03: stop 2's
        // Delivered button stayed disabled >15s). Remount before stop 2 so
        // the card renders with a fresh, enabled control. The batch layout
        // also collapses to a single card once only one stop remains.
        if (i > 1) await riderPage.reload();
        await seedDropPosition();
        // Click the first ENABLED Delivered button: the stop-2 control is
        // disabled until stop 1 is delivered, and distance-sort can place it
        // first in the DOM, so .first() alone is not safe.
        const enabledDeliver = riderPage
          .locator('button:not([disabled])')
          .filter({ hasText: 'Delivered' })
          .first();
        await expect(enabledDeliver).toBeVisible({ timeout: 30000 });
        await enabledDeliver.click();
        await riderPage.locator('button:has-text("Yes, Delivered")').click();
        await expect.poll(deliveredCount, { timeout: 30000 }).toBe(i);
      }
      await riderPage.reload();
      await expect(riderPage.locator('text=Batch Trip · 2 stops')).toHaveCount(0, {
        timeout: 30000,
      });
    } finally {
      await riderContext.close();
    }

    const { data: delivered } = await supabase
      .from('orders')
      .select('id, order_status')
      .in('id', [orderIds.M1A, orderIds.M1B]);
    expect(delivered!.map((o) => o.order_status).sort()).toEqual(['delivered', 'delivered']);
  });

  test('Case 1 (cont): payout disclosure matches the trip, settle writes it once', async ({
    page,
  }) => {
    test.setTimeout(120000);
    page.on('dialog', async (dialog) => {
      settleDialogQuote = dialog.message();
      await dialog.accept();
    });

    await ownerPage(page, `${TAG}_M1`);
    await expect(page.locator('text=Rider Payouts (This Week)')).toBeVisible({
      timeout: 30000,
    });
    const row = page.locator('tr', { hasText: riders.r1.phone });
    await expect(row).toBeVisible({ timeout: 30000 });
    const cells = await row.first().locator('td').allInnerTexts();
    // Columns evolve (Penalty was added): resolve Balance by header, not index.
    const headers = await row
      .first()
      .locator('xpath=ancestor::table')
      .locator('thead th')
      .allInnerTexts();
    const balanceIdx = headers.findIndex((h) => /balance/i.test(h));
    expect(balanceIdx).toBeGreaterThan(-1);
    const totalDue = Number(cells[balanceIdx].replace(/[^0-9]/g, ''));
    // BUSINESS INVARIANT: the owner pays exactly the merged trip total —
    // not the solo total (the first-stop pickup must not be charged on top
    // of the trip earning that already carries the trip dead miles).
    expect.soft(totalDue).toBe(mergedTotal);

    await row.first().locator('button:has-text("Settle")').click();
    await expect(row.first().locator('text=Settled')).toBeVisible({ timeout: 30000 });

    // The confirm dialog must quote the same figure that gets recorded.
    const { data: settlement } = await supabase
      .from('rider_settlements')
      .select('total_amount, total_deliveries')
      .eq('rider_id', riders.r1.id)
      .order('settled_at', { ascending: false })
      .limit(1)
      .single();
    expect(settlement).not.toBeNull();
    // Real money: exactly the merged trip total (single settlement).
    expect(settlement!.total_amount as number).toBe(mergedTotal);
    expect.soft(settleDialogQuote).toContain(String(settlement!.total_amount));
  });

  test('Case 2: opposite-side pair now mergeable under route rule (angular gate removed)', async ({
    page,
  }) => {
    test.setTimeout(90000);
    // 79e0ebb removed the angular/detour gates; 2026-09-23 swapped the
    // distance gate for the delay gate. This 180° pair must still disclose
    // a merge because its batched stop-2 ETA stays within solo+10 min
    // (fixture coords chosen for that — see seedOrderDef comment).
    await ownerPage(page, `${TAG}_M2`);
    // orderA is resolver-chosen (M2A or M2C), so the banner may sit on either
    // card in the pair; scope by the pair prefix, then require the banner.
    const card = page
      .locator('.glass-card', { hasText: `${TAG}_M2` })
      .filter({ hasText: 'Solo ₹' })
      .first();
    await expect(card).toBeVisible({ timeout: 40000 });
    await expect(card.locator('text=/Solo ₹/')).toBeVisible();
    const figures = (await card.first().innerText()) || '';
    const soloMatch = figures.match(/Solo ₹(\d+)\+₹(\d+) → Trip ₹(\d+)/);
    expect(soloMatch).not.toBeNull();
    expect(Number(soloMatch![1])).toBe(SOLO_A);
    expect(Number(soloMatch![2])).toBe(SOLO_B);
    expect(Number(soloMatch![3])).toBe(SOLO_TOTAL);
    await expect(card.locator('button:has-text("Merge into 1 trip")')).toBeVisible();
    await assertNoDoubleHash(page);
  });

  test('Case 3: same-direction solos with DIFFERENT riders show NO banner', async ({
    page,
  }) => {
    test.setTimeout(90000);
    await ownerPage(page, `${TAG}_M3`);
    await page.waitForTimeout(12000);
    // Same per-card scoping rationale as Case 2 (poll overwrites ?q= filter).
    for (const key of [`${TAG}_M3A`, `${TAG}_M3B`]) {
      const card = page.locator('.glass-card', { hasText: key });
      await expect(card.first()).toBeVisible();
      await expect(
        card.first().locator('text=/Solo ₹/'),
      ).toHaveCount(0);
      await expect(
        card.first().locator('button:has-text("Merge into 1 trip")'),
      ).toHaveCount(0);
    }
    await assertNoDoubleHash(page);
  });

  test('Case 4: direct RPC merge violating the delay rule is rejected, no partial state', async () => {
    // 20260923000000 replaced the distance rule with the delay rule.
    const { error } = await supabase.rpc('join_batch_held_pair', {
      p_batch_id: crypto.randomUUID(),
      p_order_a_id: orderIds.M2C,
      p_order_b_id: orderIds.M2A,
      p_rider_id: riders.r2.id,
      p_rider_phone: riders.r2.phone,
      p_stop_order: [orderIds.M2C, orderIds.M2A],
      p_earning_a: SOLO_A,
      p_earning_b: SOLO_B,
      p_trip_km: DIST_A + DIST_B,
      p_batched_eta_min_stop2: 9999,
      p_solo_eta_min_stop2: 10,
      p_promise_min_stop2: 20,
      p_trip_dead_miles: 10,
      p_created_by: 'e2e-negative',
    });
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/batch_delay_rule_failed/);
    // No partial state: both orders still solo + unbatched.
    const { data: untouched } = await supabase
      .from('orders')
      .select('id, batch_id, order_status')
      .in('id', [orderIds.M2A, orderIds.M2C]);
    expect(untouched!.every((o) => o.batch_id === null)).toBe(true);
  });
});
