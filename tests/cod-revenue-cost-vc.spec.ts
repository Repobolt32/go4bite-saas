import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken, mintRiderToken } from '../src/tests/e2e/authTokens';
import { setCustomerSession } from '../src/tests/e2e/e2eSession';

// Verification criteria for plan 2026-10-14-cod-revenue-and-google-cost-cuts.
// Real-browser + real-DB runs; each test maps 1:1 to a plan criterion.

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TAG = `vcq_${Date.now().toString().slice(-8)}`;
const RIDER_PHONE = `9966${TAG.slice(-6)}`;

let riderId = '';
let orderTracker = '';
let orderHold = '';
let orderReady = '';
let orderB = '';

const GOOGLE_EXPENSE = /routes\.googleapis\.com|maps\.googleapis\.com\/maps\/api\/directions\//;
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

async function signAdminToken(): Promise<string> {
  return mintAdminToken();
}

async function signRiderToken(): Promise<string> {
  return mintRiderToken({ id: riderId, name: `${TAG}_Rider`, phone: RIDER_PHONE });
}

async function seedOrder(
  suffix: string,
  status: string,
  opts: { unassigned?: boolean; started?: boolean } = {}
): Promise<string> {
  const { data, error } = await supabase.from('orders').insert({
    customer_name: `${TAG}_${suffix}`,
    customer_phone: '9000000000',
    delivery_address: 'VC Test Road',
    payment_method: 'cod',
    payment_status: 'pending',
    total_amount: 249,
    delivery_fee: 35,
    rider_earning: 40,
    lat: 24.7739,
    lng: 85.0037,
    items: [{ name: 'VC Paneer', price: 214, quantity: 1 }],
    rider_id: opts.unassigned ? null : riderId,
    rider_phone: opts.unassigned ? null : RIDER_PHONE,
    manual_dispatch: true,
    rider_started_at: opts.started ? new Date().toISOString() : null,
    order_status: status,
    rider_accepted_at: opts.unassigned ? null : new Date().toISOString(),
    // VC-5.2 proof gate: out_for_delivery implies the pickup code was verified.
    pickup_otp_verified_at: status === 'out_for_delivery' ? new Date().toISOString() : null,
  }).select('id').single();
  if (error || !data) throw new Error(`seed order failed: ${error?.message}`);
  console.log(`[SEED] ${suffix} id=${data.id} unassigned=${opts.unassigned} status=${status}`);
  return data.id;
}

test.beforeAll(async () => {
  const { data: rider, error } = await supabase.from('riders').insert({
    name: `${TAG}_Rider`,
    phone: RIDER_PHONE,
    username: `u_${TAG}`,
    password_hash: await bcrypt.hash('vc-test-pass', 10),
    is_active: true,
    is_online: true,
    current_location: { lat: 24.7975, lng: 85.01 },
    location_updated_at: new Date().toISOString(),
  }).select().single();
  if (error || !rider) throw new Error(`rider seed failed: ${error?.message}`);
  riderId = rider.id;

  orderTracker = await seedOrder('TRACK', 'out_for_delivery', { started: true });
  orderHold = await seedOrder('HOLD', 'preparing');
});

test.afterAll(async () => {
  for (const id of [orderTracker, orderHold, orderReady, orderB].filter(Boolean)) {
    await supabase.from('order_items').delete().eq('order_id', id);
    await supabase.from('orders').delete().eq('id', id);
  }
  if (riderId) {
    await supabase.from('rider_locations').delete().eq('rider_id', riderId);
    await supabase.from('riders').delete().eq('id', riderId);
  }
});

test.use({ video: { mode: 'on', size: { width: 1280, height: 720 } } });

test.describe('COD revenue + Google cost cuts — verification criteria', () => {
  test.describe.configure({ mode: 'serial' });

  test('VC-T1 — tracker draws live map with ZERO billable Google requests (Task 2)', async ({ page }) => {
    const googleCalls: string[] = [];
    page.on('request', (req) => {
      if (GOOGLE_EXPENSE.test(req.url())) googleCalls.push(req.url());
    });

    await setCustomerSession(page, '9000000000', [orderTracker]);
    await page.goto(`/track/order/${orderTracker}`);
    await page.waitForSelector('[data-testid="live-rider-map"]', { timeout: 30000 });

    for (const [lat, lng] of [[24.79, 85.01], [24.796, 85.012]] as const) {
      await supabase.from('riders').update({
        current_location: { lat, lng },
        location_updated_at: new Date().toISOString(),
      }).eq('id', riderId);
      await supabase.from('rider_locations').insert({ rider_id: riderId, location: { lat, lng } });
      await page.waitForTimeout(12000);
    }

    expect(googleCalls, `billable calls leaked: ${googleCalls.join(', ')}`).toEqual([]);
  });

  test('VC-R1 — rider-UI deliver flips COD payment_status to paid (Task 1)', async ({ page }) => {
    // Delivery requires proof of presence: put the rider at the drop address
    // (the tracker test above moved them back toward the restaurant).
    await supabase.from('riders').update({
      current_location: { lat: 24.7739, lng: 85.0037 },
      location_updated_at: new Date().toISOString(),
    }).eq('id', riderId);
    const riderToken = await signRiderToken();
    await page.context().addCookies([
      { name: 'rider_session', value: riderToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);

    await page.goto('/rider/dashboard');
    await page.waitForSelector('button:has-text("Delivered")', { timeout: 20000 });
    await page.locator('button:has-text("Delivered")').first().click();
    await (await page.waitForSelector('button:has-text("Yes, Delivered")', { timeout: 10000 })).click();

    await expect.poll(async () => {
      const { data } = await supabase
        .from('orders')
        .select('order_status, payment_status')
        .eq('id', orderTracker)
        .single();
      return data?.order_status === 'delivered' ? data?.payment_status : null;
    }, { timeout: 30000, intervals: [1000] }).toBe('paid');

    const { data: riderRow } = await supabase
      .from('riders')
      .select('total_deliveries, total_earnings')
      .eq('id', riderId)
      .single();
    expect(riderRow?.total_deliveries).toBeGreaterThan(0);
  });

  test('VC-R2 — admin reports page shows non-zero revenue for today (Task 1)', async ({ page }) => {
    const adminToken = await signAdminToken();
    await page.context().addCookies([
      { name: 'admin_session', value: adminToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);

    await page.goto('/admin/reports');
    await page.waitForSelector('table', { timeout: 20000 });

    const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    const rowLabel = `${WD[nowIst.getUTCDay()]}, ${nowIst.getUTCDate()} ${MO[nowIst.getUTCMonth()]}`;

    const todayRow = page.locator('tr', { hasText: rowLabel }).first();
    await expect(todayRow).toBeVisible({ timeout: 30000 });
    await expect(todayRow).toContainText(/₹[1-9]/, { timeout: 15000 });
  });

  test('VC-A1 — broadcast accept while holding an order: zero Google calls, no misleading copy (Tasks 4+7)', async ({ page }) => {
    page.on('console', (msg) => console.log('[BROWSER_LOG]', msg.type(), msg.text()));
    const riderToken = await signRiderToken();
    await page.context().addCookies([
      { name: 'rider_session', value: riderToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);

    const googleCalls: string[] = [];
    page.on('request', (req) => {
      if (GOOGLE_EXPENSE.test(req.url())) googleCalls.push(req.url());
    });
    const dialogs: string[] = [];
    page.on('dialog', async (d) => { dialogs.push(d.message()); await d.accept(); });
    // Clear any rogue unassigned orders from prior test artifacts so orderB is guaranteed first offer
    await supabase
      .from('orders')
      .update({ order_status: 'cancelled' })
      .in('order_status', ['preparing', 'ready'])
      .is('rider_id', null);

    orderB = await seedOrder('B', 'preparing', { unassigned: true });
    // Realtime flip: confirmed → preparing re-triggers broadcast (cod-happy-path cadence).
    await supabase.from('orders').update({ order_status: 'confirmed' }).eq('id', orderB);
    await page.waitForTimeout(600);
    await supabase.from('orders').update({ order_status: 'preparing' }).eq('id', orderB);

    await page.goto('/rider/dashboard');
    await page.evaluate(() => localStorage.setItem('rider_isOnline', 'true'));
    await page.reload();
    await page.waitForSelector('[data-testid="broadcast-accept-btn"]', { timeout: 60000 });
    // Capture the toast reason before expect.poll eats the 4s toast lifetime
    let toastText = 'NO TOAST CAPTURED';
    await page.locator('[data-testid="broadcast-accept-btn"]').click();
    try {
      const toast = page.locator('[role="status"]');
      toastText = (await toast.first().textContent({ timeout: 3000 })) || toastText;
    } catch { /* no toast rendered */ }
    console.log('[VC-A1] toast reason:', toastText);

    await expect.poll(async () => {
      const { data } = await supabase.from('orders').select('rider_id').eq('id', orderB).single();
      return data?.rider_id;
    }, { timeout: 30000 }).toBe(riderId);

    expect(toastText, `accept rejected: ${toastText}`).not.toContain('Failed to accept');

    expect(dialogs.filter((msg) => msg.includes('too far to batch'))).toEqual([]);
    expect(googleCalls, `billable calls leaked: ${googleCalls.join(', ')}`).toEqual([]);
  });

  test('VC-G1 — owner dashboard with rider-held pair: zero matrix calls (Task 3)', async ({ page }) => {
    const adminToken = await signAdminToken();
    await page.context().addCookies([
      { name: 'admin_session', value: adminToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);

    const googleCalls: string[] = [];
    page.on('request', (req) => {
      if (GOOGLE_EXPENSE.test(req.url())) googleCalls.push(req.url());
    });

    if (orderB) await supabase.from('orders').update({ order_status: 'cancelled' }).eq('id', orderB);
    orderReady = await seedOrder('READY', 'ready', { unassigned: true });
    // Guard the pair premise: orderHold preparing + orderReady ready, both rider-held, unbatched.
    for (const [id, status] of [[orderHold, 'preparing'], [orderReady, 'ready']] as const) {
      await supabase.from('orders').update({ order_status: status, batch_id: null, rider_id: riderId, rider_phone: RIDER_PHONE }).eq('id', id);
    }

    await page.goto('/admin/orders');
    await page.waitForSelector('text=Owner Dashboard', { timeout: 20000 });
    await page.waitForTimeout(20000);

    expect(googleCalls, `matrix/routes leaked: ${googleCalls.join(', ')}`).toEqual([]);
  });
});
