import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import { mintRiderToken } from '../src/tests/e2e/authTokens';
import { setCustomerSession } from '../src/tests/e2e/e2eSession';

// Independent verification: simulate a full rider delivery trip against the
// instrumented dev server (port 3010, outbound fetch tapped to FETCH_TAP_LOG)
// and measure every Google call per phase + DB outcomes.
//
// Phases:
//   P1 dashboard load (active delivery)   P2 customer tracker + GPS moves
//   P3 offers locked while delivering     P4 deliver (COD -> paid)
//   P5 offers unlock after delivery       P6 accept-guard copy (race path)

const TARGET = process.env.RIDER_TRIP_SIM_URL || 'http://localhost:3010';
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);
const FETCH_LOG = process.env.FETCH_TAP_LOG || 'C:\\Users\\iamku\\AppData\\Local\\Temp\\opencode\\server-fetch.log';

const RESTO_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT || 24.797471691999753);
const RESTO_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG || 85.0100327655486);

const GOOGLE_BILLABLE = /routes\.googleapis\.com|maps\.googleapis\.com\/maps\/api\/(directions|distancematrix)/i;
const GOOGLE_SDK = /maps\.googleapis\.com\/maps\/api\/js/i;

interface Call { t: number; url: string }

function parseServerLog(): Call[] {
  if (!fs.existsSync(FETCH_LOG)) return [];
  return fs
    .readFileSync(FETCH_LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const i = line.indexOf(' ');
      const j = line.indexOf(' ', i + 1);
      return { t: Number(line.slice(0, i)), url: line.slice(j + 1) };
    })
    .filter((c) => Number.isFinite(c.t));
}

const inWindow = (calls: Call[], from: number, to: number) => calls.filter((c) => c.t >= from && c.t <= to);

test.use({
  baseURL: TARGET,
  video: { mode: 'on', size: { width: 1280, height: 720 } },
});

test.describe.configure({ mode: 'serial' });

test('RIDER TRIP SIM — measured Google calls + COD payout + offer lock/unlock', async ({ browser }) => {
  test.skip(
    !process.env.RIDER_TRIP_SIM_URL,
    'requires RIDER_TRIP_SIM_URL pointing at an instrumented server with FETCH_TAP_LOG'
  );
  test.setTimeout(360_000);

  const tag = `trip_${Date.now().toString().slice(-8)}`;
  const phone = `9966${tag.slice(-6)}`;
  const riderName = `${tag}_Rider`;
  const tripName = `${tag}_TRIP`;
  const offerName = `${tag}_OFFER`;
  const raceName = `${tag}_RACE`;

  let riderId = '';
  let tripId = '';
  let offerId = '';
  const raceId = '';
  const phases: Record<string, number> = {};
  const mark = (name: string) => {
    phases[name] = Date.now();
    console.log(`[PHASE] ${name} @ ${phases[name]}`);
  };

  const tripStart = Date.now();

  try {
    const { data: rider, error: riderErr } = await supabase
      .from('riders')
      .insert({
        name: riderName,
        phone,
        username: `u_${tag}`,
        password_hash: await bcrypt.hash('trip-pass-123', 10),
        is_active: true,
        is_online: true,
        current_location: { lat: RESTO_LAT + 0.01, lng: RESTO_LNG + 0.01 },
        // Old fix time: the velocity guard compares against the last accepted write.
        location_updated_at: new Date(Date.now() - 5 * 60_000).toISOString(),
      })
      .select()
      .single();
    if (riderErr || !rider) throw new Error(`rider seed failed: ${riderErr?.message}`);
    riderId = rider.id;

    const seedOrder = async (name: string, status: string, assigned: boolean) => {
      const { data, error } = await supabase
        .from('orders')
        .insert({
          customer_name: name,
          customer_phone: '9000000000',
          delivery_address: 'Trip Sim Road 42',
          payment_method: 'cod',
          payment_status: 'pending',
          total_amount: 500,
          delivery_fee: 40,
          rider_earning: 55,
          distance_km: 3,
          lat: RESTO_LAT + 0.02,
          lng: RESTO_LNG + 0.02,
          items: [{ name: 'Trip Thali', price: 420, quantity: 1 }],
          rider_id: assigned ? riderId : null,
          rider_phone: assigned ? phone : null,
          manual_dispatch: true,
          rider_started_at: assigned && status === 'out_for_delivery' ? new Date().toISOString() : null,
          pickup_otp_verified_at: assigned && status === 'out_for_delivery' ? new Date().toISOString() : null,
          rider_accepted_at: assigned ? new Date().toISOString() : null,
          order_status: status,
        })
        .select('id')
        .single();
      if (error || !data) throw new Error(`order seed failed (${name}): ${error?.message}`);
      return data.id as string;
    };

    tripId = await seedOrder(tripName, 'out_for_delivery', true);
    offerId = await seedOrder(offerName, 'preparing', false);

    const riderToken = await mintRiderToken({ id: riderId, name: riderName, phone });

    const riderCtx = await browser.newContext({
      baseURL: TARGET,
      geolocation: { latitude: RESTO_LAT + 0.011, longitude: RESTO_LNG + 0.011 },
      permissions: ['geolocation'],
    });
    await riderCtx.addCookies([{ name: 'rider_session', value: riderToken, url: TARGET }]);
    await riderCtx.addInitScript(() => {
      window.localStorage.setItem('rider_isOnline', 'true');
    });

    const riderPage = await riderCtx.newPage();
    const riderCalls: Call[] = [];
    riderPage.on('request', (req) => riderCalls.push({ t: Date.now(), url: req.url() }));

    // ── P1: dashboard with active delivery ────────────────────────────────
    await riderPage.goto('/rider/dashboard');
    await expect(riderPage.getByText(tripName, { exact: true })).toBeVisible({ timeout: 45_000 });
    await riderPage.waitForTimeout(2500);
    await riderPage.screenshot({ path: 'test-results/trip-P1-dashboard.png' });
    mark('P1_DASHBOARD');

    // ── P2: customer tracker + simulated GPS moves ────────────────────────
    const trackerCtx = await browser.newContext({ baseURL: TARGET });
    const trackerPage = await trackerCtx.newPage();
    const trackerCalls: Call[] = [];
    trackerPage.on('request', (req) => trackerCalls.push({ t: Date.now(), url: req.url() }));

    await setCustomerSession(trackerPage, '9000000000', [tripId], TARGET);
    await trackerPage.goto(`/track/order/${tripId}`);
    await expect(trackerPage.getByTestId('live-rider-map')).toBeVisible({ timeout: 45_000 });

    const move = async (dLat: number, dLng: number) => {
      const res = await fetch(`${TARGET}/api/rider/location`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${riderToken}`,
        },
        body: JSON.stringify({ lat: RESTO_LAT + dLat, lng: RESTO_LNG + dLng }),
      });
      if (!res.ok) {
        throw new Error(`rider-trip-sim: location POST failed with ${res.status}`);
      }
    };
    // Each hop is ~300 m; 15 s keeps the implied speed under the 120 km/h guard.
    await trackerPage.waitForTimeout(15_000);
    await move(0.012, 0.012);
    await trackerPage.waitForTimeout(12_000);
    await trackerPage.waitForTimeout(15_000);
    await move(0.014, 0.013);
    await trackerPage.waitForTimeout(12_000);
    await trackerPage.screenshot({ path: 'test-results/trip-P2-tracker.png' });
    mark('P2_TRACKER');

    // ── P3: offers must be locked while on an active delivery ─────────────
    await riderPage.waitForTimeout(3000);
    const cardWhileDelivering = await riderPage
      .getByTestId('broadcast-accept-btn')
      .isVisible()
      .catch(() => false);
    await riderPage.screenshot({ path: 'test-results/trip-P3-locked.png' });
    console.log(`[MEASURE] P3 offer card visible while delivering: ${cardWhileDelivering}`);
    expect(cardWhileDelivering, 'offers must stay locked while an out_for_delivery order is active').toBe(false);
    await mark('P3_LOCKED');

    // ── P4: rider marks delivered -> COD flips to paid ────────────────────
    const statsBefore = await supabase
      .from('riders')
      .select('total_deliveries, total_earnings')
      .eq('id', riderId)
      .single();

    await trackerPage.waitForTimeout(30_000);
    await move(0.019, 0.019);
    await trackerPage.waitForTimeout(2000);

    await riderPage.getByRole('button', { name: 'Delivered', exact: true }).click();
    await expect(riderPage.getByRole('button', { name: 'Yes, Delivered' })).toBeVisible({ timeout: 10_000 });
    await riderPage.screenshot({ path: 'test-results/trip-P4-confirm-modal.png' });
    await riderPage.getByRole('button', { name: 'Yes, Delivered' }).click();

    await expect
      .poll(async () => {
        const { data } = await supabase
          .from('orders')
          .select('order_status, payment_status')
          .eq('id', tripId)
          .single();
        return data?.order_status;
      }, { timeout: 30_000, message: 'trip order should reach delivered' })
      .toBe('delivered');

    const { data: tripAfter } = await supabase
      .from('orders')
      .select('order_status, payment_status, delivered_at')
      .eq('id', tripId)
      .single();
    console.log(`[MEASURE] P4 trip order after deliver: ${JSON.stringify(tripAfter)}`);
    const statsAfter = await supabase
      .from('riders')
      .select('total_deliveries, total_earnings')
      .eq('id', riderId)
      .single();
    console.log(
      `[MEASURE] P4 rider stats before=${JSON.stringify(statsBefore.data)} after=${JSON.stringify(statsAfter.data)}`
    );
    expect(tripAfter?.payment_status).toBe('paid');
    expect(tripAfter?.delivered_at).toBeTruthy();
    mark('P4_DELIVERED');

    // ── P5: offers unlock right after delivery ────────────────────────────
    await riderPage.reload();
    await expect(riderPage.getByTestId('broadcast-accept-btn')).toBeVisible({ timeout: 45_000 });
    await riderPage.screenshot({ path: 'test-results/trip-P5-offer-unlocked.png' });
    mark('P5_UNLOCKED');

    // ── P6: race — dispatcher assigns a delivery, stale card still clicked ─
    const { error: raceErr } = await supabase
      .from('orders')
      .insert({
        customer_name: raceName,
        customer_phone: '9000000000',
        delivery_address: 'Trip Sim Road 43',
        payment_method: 'cod',
        payment_status: 'pending',
        total_amount: 300,
        delivery_fee: 30,
        rider_earning: 45,
        distance_km: 2,
        lat: RESTO_LAT + 0.03,
        lng: RESTO_LNG + 0.03,
        items: [{ name: 'Race Roll', price: 270, quantity: 1 }],
        rider_id: riderId,
        rider_phone: phone,
        manual_dispatch: true,
        rider_started_at: new Date().toISOString(),
        rider_accepted_at: new Date().toISOString(),
        order_status: 'out_for_delivery',
      })
      .select('id')
      .single();
    if (raceErr) throw new Error(`race order seed failed: ${raceErr.message}`);

    await riderPage.getByTestId('broadcast-accept-btn').click();
    await expect(
      riderPage.getByText(/Finish your current delivery first/)
    ).toBeVisible({ timeout: 10_000 });
    await riderPage.screenshot({ path: 'test-results/trip-P6-guard-toast.png' });
    const { data: offerAfterAccept } = await supabase
      .from('orders')
      .select('rider_id, order_status')
      .eq('id', offerId)
      .single();
    console.log(`[MEASURE] P6 offer after blocked accept: ${JSON.stringify(offerAfterAccept)}`);
    expect(offerAfterAccept?.rider_id).toBeNull();
    mark('P6_GUARD');

    const tripEnd = Date.now();

    // ── Call accounting ───────────────────────────────────────────────────
    const serverWindow = inWindow(parseServerLog(), tripStart, tripEnd);
    const serverGoogle = serverWindow.filter((c) => /googleapis\.com/i.test(c.url));
    console.log(`[MEASURE] server outbound calls total in trip window=${serverWindow.length}`);
    for (const c of serverWindow.filter((c) => /supabase/i.test(c.url)).slice(0, 3)) {
      console.log(`[MEASURE]   server-sample: ${c.url.slice(0, 100)}`);
    }
    expect(serverWindow.length, 'fetch-tap must have captured server outbound calls (otherwise measurement is vacuous)').toBeGreaterThan(0);
    const serverBillable = serverGoogle.filter((c) => GOOGLE_BILLABLE.test(c.url));
    const riderBillable = riderCalls.filter((c) => GOOGLE_BILLABLE.test(c.url));
    const trackerBillable = trackerCalls.filter((c) => GOOGLE_BILLABLE.test(c.url));
    const trackerSdk = trackerCalls.filter((c) => GOOGLE_SDK.test(c.url));

    console.log('[MEASURE] ===== TRIP CALL ACCOUNTING =====');
    console.log(`[MEASURE] server(outbound) google urls total=${serverGoogle.length} billable-route=${serverBillable.length}`);
    for (const c of serverGoogle.slice(0, 10)) console.log(`[MEASURE]   server: ${c.url.slice(0, 140)}`);
    console.log(`[MEASURE] rider-dashboard billable-route requests=${riderBillable.length} (all google=${riderCalls.filter((c) => /googleapis\.com/i.test(c.url)).length})`);
    console.log(`[MEASURE] tracker billable-route requests=${trackerBillable.length} sdk-loads=${trackerSdk.length}`);
    for (const c of trackerBillable.slice(0, 10)) console.log(`[MEASURE]   tracker-billable: ${c.url.slice(0, 140)}`);
    console.log(`[MEASURE] phases=${JSON.stringify(phases)}`);

    expect(serverBillable.length, 'server-side billable Google route calls during trip').toBe(0);
    expect(riderBillable.length, 'rider dashboard billable Google route calls').toBe(0);
    expect(trackerBillable.length, 'customer tracker billable Google route calls').toBe(0);

    await trackerCtx.close();
    await riderCtx.close();
  } finally {
    for (const id of [tripId, offerId, raceId].filter(Boolean)) {
      await supabase.from('order_items').delete().eq('order_id', id);
      await supabase.from('orders').delete().eq('id', id);
    }
    if (riderId) {
      await supabase.from('rider_offer_rejections').delete().eq('rider_id', riderId);
      await supabase.from('rider_locations').delete().eq('rider_id', riderId);
      await supabase.from('riders').delete().eq('id', riderId);
    }
  }
});
