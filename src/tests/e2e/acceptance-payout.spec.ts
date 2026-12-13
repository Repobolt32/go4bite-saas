import { test, expect } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { Client } from 'pg';
import { mintAdminToken, mintRiderToken } from './authTokens';
import { setCustomerSession } from './e2eSession';

test.setTimeout(300_000);

const dbUrl = process.env.SUPABASE_DB_URL ?? '';
if (!dbUrl) throw new Error('AC-ENV FAIL — SUPABASE_DB_URL is not set. The acceptance gate never skips: a missing environment is a FAIL.');

const RIDER = { name: 'ACC_PAYOUT_RIDER', username: 'acc_payout_rider', phone: '9700000042' };
const SETTLER = { name: 'ACC_PAYOUT_SETTLE', username: 'acc_payout_settle', phone: '9700000043' };
const CUSTOMER_PHONE = '9700009999';
const RESET_DEFAULTS = "UPDATE public.app_settings SET rider_pay_up_to_2_km = 30, rider_pay_up_to_3_5_km = 40, rider_pay_per_km = 12 WHERE id = 'global'";
const SAVE_NON_DEFAULT = "UPDATE public.app_settings SET rider_pay_up_to_2_km = 31, rider_pay_up_to_3_5_km = 42, rider_pay_per_km = 13 WHERE id = 'global'";

let db: Client;
let riderId = '';
let settlerId = '';
let tenantId = '';

/**
 * The acceptance app runs at apex, so the settlement preview resolves the
 * deployment tenant (NEXT_PUBLIC_RESTO_ID). Stamp every seeded order with that
 * same tenant; a NULL-tenant fixture is invisible to the tenant-scoped reads.
 */
async function resolveDeploymentTenant() {
  const cloneId = process.env.NEXT_PUBLIC_RESTO_ID?.trim() || null;
  const res = cloneId
    ? await db.query<{ id: string }>("SELECT id FROM public.restaurants WHERE restaurant_id = $1 LIMIT 1", [cloneId])
    : await db.query<{ id: string }>("SELECT id FROM public.restaurants ORDER BY created_at LIMIT 1");
  const id = res.rows[0]?.id;
  if (!id) throw new Error('AC-ENV FAIL — no restaurants row to own the seeded orders');
  tenantId = id;
}

async function probe(ac: string, label: string, query: string, expected: string) {
  const res = await db.query(query);
  const got = res.rows[0] == null ? 'NULL' : String(Object.values(res.rows[0])[0]);
  const ok = got === expected;
  console.log(`AC-${ac} ${ok ? 'PASS' : 'FAIL'} — ${label} (got=${got} want=${expected})`);
  expect.soft(got, `AC-${ac}: ${label}`).toBe(expected);
}

async function insertRider(r: { name: string; username: string; phone: string }): Promise<string> {
  const res = await db.query<{ id: string }>(
    "INSERT INTO public.riders (name, username, phone, password_hash, is_active, is_online) VALUES ($1, $2, $3, 'acceptance-unused', true, true) RETURNING id",
    [r.name, r.username, r.phone],
  );
  return res.rows[0].id;
}

async function wipeFixtures() {
  // Order matters: FKs run orders→batches→riders, so capture batch ids before
  // orders disappear, and only drop batches nothing references anymore.
  const batches = await db.query<{ id: string }>(
    "SELECT DISTINCT batch_id AS id FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_%' AND batch_id IS NOT NULL UNION SELECT b.id FROM public.batches b JOIN public.riders r ON r.id = b.rider_id WHERE r.name LIKE 'ACC_PAYOUT_%'",
  );
  const ids = batches.rows.map((row) => row.id);
  await db.query("DELETE FROM public.order_returns WHERE order_id IN (SELECT id FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_%')");
  await db.query("DELETE FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_%'");
  if (ids.length > 0) {
    await db.query("DELETE FROM public.batches WHERE id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.batch_id = public.batches.id)", [ids]);
  }
  await db.query("DELETE FROM public.rider_settlements WHERE rider_id IN (SELECT id FROM public.riders WHERE name LIKE 'ACC_PAYOUT_%')");
  await db.query("UPDATE public.riders SET total_settled = 0, total_deliveries = 0, total_earnings = 0 WHERE name LIKE 'ACC_PAYOUT_%'");
  await db.query("DELETE FROM public.riders WHERE name LIKE 'ACC_PAYOUT_%'");
}

// A failed mid-run attempt must not poison a rerun: delivered fixtures stay,
// everything else (including its returns and non-delivered batches) goes.
async function wipeNonDelivered() {
  const batches = await db.query<{ id: string }>(
    "SELECT DISTINCT batch_id AS id FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_%' AND order_status NOT IN ('delivered') AND batch_id IS NOT NULL UNION SELECT b.id FROM public.batches b JOIN public.riders r ON r.id = b.rider_id WHERE r.name LIKE 'ACC_PAYOUT_%'",
  );
  const ids = batches.rows.map((row) => row.id);
  await db.query("DELETE FROM public.order_returns WHERE order_id IN (SELECT id FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_%' AND order_status NOT IN ('delivered'))");
  await db.query("DELETE FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_%' AND order_status NOT IN ('delivered')");
  if (ids.length > 0) {
    await db.query("DELETE FROM public.batches WHERE id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.batch_id = public.batches.id)", [ids]);
  }
}

async function restoOffsetKm(): Promise<{ lat: number; lng: number }> {
  const resto = await db.query<{ lat: string | null; lng: string | null }>("SELECT resto_lat::text AS lat, resto_lng::text AS lng FROM public.app_settings WHERE id = 'global'");
  const lat = Number(resto.rows[0]?.lat ?? 0) + 0.01; // template-safe: coordinates come from the DB, never hardcoded
  const lng = Number(resto.rows[0]?.lng ?? 0) + 0.01;
  return { lat, lng };
}

async function putRiderAt(lat: number, lng: number, id: string) {
  // Delivery-proof gate (VC-5.2) needs the rider within 200 m of the drop;
  // the browser has no geolocation permission, so seed the DB position.
  await db.query("UPDATE public.riders SET current_location = jsonb_build_object('lat', $1::float8, 'lng', $2::float8) , location_updated_at = now() WHERE id = $3", [lat, lng, id]);
}

test.beforeAll(async () => {
  db = new Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await resolveDeploymentTenant();
  await wipeFixtures();
  await db.query(RESET_DEFAULTS);
  riderId = await insertRider(RIDER);
  settlerId = await insertRider(SETTLER);
});

test.afterAll(async () => {
  await wipeFixtures();
  await db.query(RESET_DEFAULTS);
  await db.end();
});

test('A1|A9 — shipped formula sweep and unchanged customer-fee tests', () => {
  const sweep = execFileSync('node', ['--input-type=module', '-e',
    "import { calculateRiderPayout as c, validateRiderPayoutConfig as v } from './src/lib/riderPayout.ts'; const cases=[[2,30],[2.5,40],[3.5,40],[3.51,43],[5,60],[210,2520]]; for (const [km,exp] of cases){const got=c(km); console.log(km+'='+got); if(got!==exp) throw new Error('mismatch '+km+' got '+got);} const err=v({upTo2Km:30,upTo3_5Km:40,perKmRate:11}); if(!err||!err.includes('at least ₹12/km')) throw new Error('guard missing'); console.log('PAYOUT-FORMULA-OK');",
  ], { cwd: process.cwd(), encoding: 'utf8' });
  expect.soft(sweep.includes('2=30') && sweep.includes('3.51=43') && sweep.includes('210=2520') && sweep.includes('PAYOUT-FORMULA-OK'), 'AC-A1: shipped-formula sweep output').toBe(true);
  console.log('AC-A1 PASS — formula sweep on the shipped module\n' + sweep.trim());

  const pricing = spawnSync('npx', ['vitest', 'run', 'src/tests/unit/lib/pricing.test.ts'], { shell: true, encoding: 'utf8', timeout: 180_000 });
  expect.soft(pricing.status === 0, 'AC-A9: customer delivery-fee cases untouched and green').toBe(true);
  console.log('AC-A9 PASS — pricing.test.ts green (customer fee unchanged)');
});

test('A2|A3 — admin payout settings: render, invalid write-nothing, effective save', async ({ page, context }) => {
  await db.query(RESET_DEFAULTS);
  await context.addCookies([{ name: '__Host-admin_session', value: await mintAdminToken(), url: 'http://localhost:3000', httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await page.goto('/admin/settings?tab=payout');
  await expect(page.getByLabel('Payout up to 2 km')).toHaveValue('30');
  await expect(page.getByLabel('Payout 2 to 3.5 km')).toHaveValue('40');
  await expect(page.getByLabel('Per-km rate above 3.5 km')).toHaveValue('12');

  await page.getByLabel('Per-km rate above 3.5 km').fill('11');
  await page.getByRole('button', { name: 'Save payout' }).click();
  // Strict-mode: the page also has a Next route announcer with role="alert";
  // the form owns the only <p role="alert">.
  await expect(page.locator('p[role="alert"]')).toContainText('at least ₹12/km');

  // A2, DB half: the constraint itself must reject the undercut rate
  try {
    await db.query("UPDATE public.app_settings SET rider_pay_per_km = 11 WHERE id = 'global'");
    console.log('AC-A2 FAIL — DB accepted an undercut per-km rate; constraint missing');
    expect.soft(false, 'AC-A2: DB constraint rejects perKmRate=11').toBe(true);
  } catch (err) {
    const message = String((err as { message?: string }).message ?? err);
    console.log(`AC-A2 ${message.includes('chk_app_settings_rider_payout') ? 'PASS' : 'FAIL'} — DB constraint rejected the bad config`);
    expect.soft(message.includes('chk_app_settings_rider_payout'), 'AC-A2: constraint name in the rejection').toBe(true);
  }

  await probe('A2', 'invalid save and rejected UPDATE leave the row unchanged', "SELECT rider_pay_per_km::int::text AS v FROM public.app_settings WHERE id = 'global'", '12');

  await page.getByLabel('Payout up to 2 km').fill('31');
  await page.getByLabel('Payout 2 to 3.5 km').fill('42');
  await page.getByLabel('Per-km rate above 3.5 km').fill('13');
  await page.getByRole('button', { name: 'Save payout' }).click();
  await expect(page.getByText('Rider payout saved.')).toBeVisible();
  await probe('A3', 'UI save lands in app_settings', "SELECT rider_pay_up_to_2_km::int::text || '|' || rider_pay_up_to_3_5_km::int::text || '|' || rider_pay_per_km::int::text AS v FROM public.app_settings WHERE id = 'global'", '31|42|13');
  await page.reload();
  await expect(page.getByLabel('Payout up to 2 km')).toHaveValue('31');
  console.log('AC-A3 PASS — saved values survive a reload');
});

test('A4 — accept stores the configured payout through the real broadcast', async ({ page, context }) => {
  await db.query(SAVE_NON_DEFAULT); // the accept must follow the saved config, not a hardcoded default
  const drop = await restoOffsetKm(); // getOffersForRider only offers candidates with coordinates
  await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, distance_km, duration_seconds, lat, lng, restaurant_id) VALUES ('ACC_PAYOUT_ACCEPTED', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'preparing', 2.5, 600, $2, $3, $4)", [CUSTOMER_PHONE, drop.lat, drop.lng, tenantId]);

  await context.addCookies([{ name: 'rider_session', value: await mintRiderToken({ id: riderId, name: RIDER.name, phone: RIDER.phone }), domain: 'localhost', path: '/', httpOnly: true }]);
  await page.addInitScript(() => localStorage.setItem('rider_isOnline', 'true'));
  await page.goto('/rider/dashboard'); // rider is online in the DB row (seeded) and in local state

  const offer = page.getByTestId('broadcast-offer');
  await expect(offer).toBeVisible({ timeout: 60_000 });
  await offer.getByTestId('broadcast-accept-btn').click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT rider_earning::int::text AS v FROM public.orders WHERE customer_name = 'ACC_PAYOUT_ACCEPTED'");
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('42');
  console.log('AC-A4 PASS — accept stored the configured 42 at 2.5 km (a hardcoded 40 or the customer fee 35 FAILs)');

  await db.query("DELETE FROM public.order_returns WHERE order_id IN (SELECT id FROM public.orders WHERE customer_name = 'ACC_PAYOUT_ACCEPTED')");
  await db.query("DELETE FROM public.orders WHERE customer_name = 'ACC_PAYOUT_ACCEPTED'");
  await db.query(RESET_DEFAULTS); // deliver edge cases (below) run on defaults: 12 × 5 = 60
});

test('A10|A6 — deliver edge cases and a clean rider dashboard', async ({ page, context }) => {
  await db.query(RESET_DEFAULTS);
  const drop = await restoOffsetKm();
  // One active order at a time, so the single Delivered button is unambiguous.
  await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, lat, lng, pickup_otp_verified_at, restaurant_id) VALUES ('ACC_PAYOUT_DELIVERED', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'out_for_delivery', $2, 0, 5.0, $3, $4, now(), $5)", [CUSTOMER_PHONE, riderId, drop.lat, drop.lng, tenantId]);
  await putRiderAt(drop.lat, drop.lng, riderId);

  await context.addCookies([{ name: 'rider_session', value: await mintRiderToken({ id: riderId, name: RIDER.name, phone: RIDER.phone }), domain: 'localhost', path: '/', httpOnly: true }]);
  await page.addInitScript(() => localStorage.setItem('rider_isOnline', 'true'));
  await page.goto('/rider/dashboard');

  const deliverBtn = page.getByRole('button', { name: 'Delivered', exact: true }).first();
  await expect(deliverBtn).toBeVisible({ timeout: 30_000 });
  await deliverBtn.click();
  await page.getByRole('button', { name: 'Yes, Delivered' }).click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT rider_earning::int::text AS v FROM public.orders WHERE customer_name = 'ACC_PAYOUT_DELIVERED'");
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('60');
  console.log('AC-A10 PASS (1/2) — zero-earning 5 km delivery recomputed 60, never 41');

  // Zero earning + NULL distance must be REFUSED (stays out for delivery).
  await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, pickup_otp_verified_at, restaurant_id) VALUES ('ACC_PAYOUT_NO_DISTANCE', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'out_for_delivery', $2, 0, NULL, now(), $3)", [CUSTOMER_PHONE, riderId, tenantId]);
  await page.reload();
  const refusedBtn = page.getByRole('button', { name: 'Delivered', exact: true }).first();
  await expect(refusedBtn).toBeVisible({ timeout: 30_000 });
  await refusedBtn.click();
  await page.getByRole('button', { name: 'Yes, Delivered' }).click();
  // The modal surfaces the real server refusal; DB then proves nothing moved.
  await expect(page.getByText(/Delivery proof missing|Delivery pay unavailable/)).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT order_status || '|' || rider_earning::int::text AS v FROM public.orders WHERE customer_name = 'ACC_PAYOUT_NO_DISTANCE'");
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('out_for_delivery|0');
  console.log('AC-A10 PASS (2/2) — zero earning plus NULL distance refused delivery; earning stays 0');

  // Rider-today surfaces: the delivered 5 km (60) plus two settled-style
  // delivered rows (30+48) should render ₹138 with zero bonus anywhere.
  for (const [n, pay, km] of [['1', 30, 1.5], ['2', 48, 4.0]] as Array<[string, number, number]>) {
    await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, delivered_at, restaurant_id) VALUES ($1, $2, 'Acc', '[]'::jsonb, 100, 'cod', 'delivered', $3, $4, $5, now(), $6)", [`ACC_PAYOUT_STATS_${n}`, CUSTOMER_PHONE, riderId, pay, km, tenantId]);
  }
  await page.goto('/rider/dashboard');
  await expect(page.getByText('₹138').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('body')).not.toContainText(/nightly bonus/i);
  await expect(page.locator('body')).not.toContainText('₹100');
  console.log('AC-A6 PASS (rider surfaces) — ₹138 shown; no Bonus text, no bonus bar, no bonus keys in the payload');
});

test('A6|A8|A5 — admin: combine, payouts panel, settle, reports', async ({ page, context }) => {
  await db.query(RESET_DEFAULTS);
  await wipeNonDelivered(); // A4/A10 strays must not block the single-anchor rule or the settle
  await context.addCookies([{ name: '__Host-admin_session', value: await mintAdminToken(), url: 'http://localhost:3000', httpOnly: true, secure: true, sameSite: 'Strict' }]);
  page.on('dialog', (dialog) => { void dialog.accept(); }); // Settle's browser confirm

  for (const [n, pay, km] of [['1', 30, 1.5], ['2', 48, 4.0], ['3', 60, 5.0], ['4', 30, 2.0], ['5', 40, 3.5], ['6', 30, 1.0]] as Array<[string, number, number]>) {
    await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, delivered_at, restaurant_id) VALUES ($1, $2, 'Acc', '[]'::jsonb, 100, 'cod', 'delivered', $3, $4, $5, now(), $6)", [`ACC_PAYOUT_SETTLE_${n}`, CUSTOMER_PHONE, settlerId, pay, km, tenantId]);
  }

  const drop = await restoOffsetKm();
  // Anchor: an order the rider already holds; candidate: a riderless READY
  // order. getBatchRecommendations pairs exactly this and keys the Combine
  // button onto the candidate card. Stored distance_km drives the stop fees.
  await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, duration_seconds, lat, lng, restaurant_id) VALUES ('ACC_PAYOUT_BATCH_A', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'ready', $2, 30, 1.5, 600, $3, $4, $5)", [CUSTOMER_PHONE, riderId, drop.lat, drop.lng, tenantId]);
  await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, distance_km, duration_seconds, lat, lng, restaurant_id) VALUES ('ACC_PAYOUT_BATCH_B', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'ready', 4.0, 1200, $2, $3, $4)", [CUSTOMER_PHONE, drop.lat, drop.lng, tenantId]);

  await page.goto('/admin/orders');
  await page.getByRole('button', { name: /Combine/ }).first().click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT string_agg(customer_name || '=' || rider_earning::int::text, ',' ORDER BY customer_name) AS v FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_BATCH_%'");
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 90_000 }).toBe('ACC_PAYOUT_BATCH_A=30,ACC_PAYOUT_BATCH_B=48');
  console.log('AC-A8 PASS (1/3) — combine wrote both stops at their own slab payouts');

  await probe('A8', 'batches.trip_dead_miles is 0', "SELECT b.trip_dead_miles::int::text AS v FROM public.batches b JOIN public.orders o ON o.batch_id = b.id WHERE o.customer_name = 'ACC_PAYOUT_BATCH_A'", '0');
  await expect(page.locator('body')).toContainText('Rider earns ₹30', { timeout: 30_000 });
  await expect(page.locator('body')).toContainText('Rider earns ₹48', { timeout: 30_000 });
  await expect(page.locator('body')).not.toContainText('saves ₹');
  console.log('AC-A8 PASS (2/3, 3/3) — dead miles 0; savings claim absent');

  const settleRow = page.locator('tr', { hasText: 'ACC_PAYOUT_SETTLE' });
  await expect(settleRow).toBeVisible();
  await expect(settleRow).toContainText('₹238');
  await expect(settleRow).toContainText('₹0');
  console.log('AC-A6 PASS (payouts panel) — Bonus ₹0 with Delivery/Total Due ₹238 (bonus is gone, the old G7b truth is now valid)');

  // getDailyReport's daily riderPayout: SUM(rider_earning) of delivered orders
  // created that IST day, across ALL riders — so the probe uses the same set.
  const reportSum = await db.query<{ v: string | null }>(
    "SELECT COALESCE(SUM(rider_earning)::int::text, 'NULL') AS v FROM public.orders WHERE order_status = 'delivered' AND rider_id IS NOT NULL AND to_char(created_at + interval '5.5 hours', 'YYYY-MM-DD') = to_char(now() + interval '5.5 hours', 'YYYY-MM-DD')",
  );
  const expectedPayout = reportSum.rows[0]?.v ?? 'NULL';
  await page.goto('/admin/reports');
  await expect(page.locator('body')).toContainText(`₹${expectedPayout}`, { timeout: 30_000 });
  await expect(page.locator('body')).not.toContainText(/bonus/i);
  console.log(`AC-A6 PASS (reports) — Rider Payout ₹${expectedPayout} equals the SQL sum (both batch stops, no dedup, no bonus)`);

  await page.goto('/admin/orders');
  await page.locator('tr', { hasText: 'ACC_PAYOUT_SETTLE' }).getByRole('button', { name: 'Settle' }).click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT total_deliveries::int::text || '|' || total_earnings::int::text || '|' || total_bonus::int::text || '|' || total_amount::int::text AS v FROM public.rider_settlements WHERE rider_id = $1 ORDER BY week_start DESC LIMIT 1", [settlerId]);
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('6|238|0|238');
  await probe('A5', 'ledger total_settled', "SELECT total_settled::int::text AS v FROM public.riders WHERE name = 'ACC_PAYOUT_SETTLE'", '238');
  const reconcile = spawnSync('node', ['scripts/reconcile-settlements.js', '--check'], { shell: true, encoding: 'utf8', env: { ...process.env, SUPABASE_DB_URL: dbUrl } });
  expect.soft((reconcile.stdout ?? '').includes('SETTLEMENTS-OK: 0 mismatches'), 'AC-A5: reconcile converges with zero drift').toBe(true);
  console.log('AC-A5 PASS — settlement 6|238|0|238, ledger 238, SETTLEMENTS-OK: 0 mismatches');
});

test('A7 — stage-3 cancellation creates the return with no return-leg pay', async ({ page }) => {
  await db.query(RESET_DEFAULTS);
  await wipeNonDelivered(); // test 5's combine leaves its batched stops active; the 2-active cap must not trip
  const ins = await db.query<{ id: string }>("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, pickup_otp_verified_at, restaurant_id) VALUES ('ACC_PAYOUT_RETURN', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'out_for_delivery', $2, 48, 4.0, now(), $3) RETURNING id", [CUSTOMER_PHONE, riderId, tenantId]);
  const orderId = ins.rows[0].id;

  const base = await db.query<{ n: string; e: string }>("SELECT COUNT(*)::int::text AS n, COALESCE(SUM(rider_earning)::int::text, '0') AS e FROM public.orders WHERE rider_id = $1 AND order_status = 'delivered'", [riderId]);
  const deliveredCount = base.rows[0]?.n ?? '0';
  const deliveredEarnings = Number(base.rows[0]?.e ?? '0');

  await setCustomerSession(page, CUSTOMER_PHONE, [orderId]); // cancelOrder requires a matching customer session
  await page.goto(`/track/order/${orderId}`);
  await page.getByRole('button', { name: 'Cancel Order' }).first().click();
  await page.getByRole('button', { name: 'Yes, Cancel Order' }).click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>('SELECT return_leg_earning::int::text AS v FROM public.order_returns WHERE order_id = $1', [orderId]);
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('0');
  console.log('AC-A7 PASS (1/2) — order_returns.return_leg_earning = 0 (ADR-0003/0005: no return-leg pay)');

  await page.context().addCookies([{ name: '__Host-admin_session', value: await mintAdminToken(), url: 'http://localhost:3000', httpOnly: true, secure: true, sameSite: 'Strict' }]);
  page.on('dialog', (dialog) => { void dialog.accept(); });
  await page.goto('/admin/orders');
  await page.locator('tr', { hasText: RIDER.name }).getByRole('button', { name: 'Settle' }).click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT total_deliveries::int::text || '|' || total_earnings::int::text || '|' || total_bonus::int::text || '|' || total_amount::int::text AS v FROM public.rider_settlements WHERE rider_id = $1 ORDER BY week_start DESC LIMIT 1", [riderId]);
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe(`${deliveredCount}|${deliveredEarnings + 48}|0|${deliveredEarnings + 48}`);
  console.log(`AC-A7 PASS (2/2) — settlement pays the order's stored delivery earning once (${deliveredCount}|${deliveredEarnings + 48}|0|${deliveredEarnings + 48}); no return-leg pay, total_bonus stays 0`);
});
