import { getDeploymentTenantId } from '@/lib/razorpayCredentials';
import { test, expect, type Browser } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken } from './authTokens';
import { setCustomerSession } from './e2eSession';
import * as dotenv from 'dotenv';
dotenv.config();

// Automated form of the W2-W5 manual verification steps from
// docs/superpowers/plans/2026-09-22-w2-w3-customer-fixes.md and
// docs/superpowers/plans/2026-09-22-w4-w5-rider-owner-ux.md
// (pre-SaaS plans, not present in this fork).
// Real browser + real DB + real server actions. W1 (merge, no FK error) is
// covered end-to-end by batch-posthoc-merge.spec.ts.
//
//   W2: home page shows the active-order banner off the customer cache phone.
//   W3: Rapido OFD order shows the Rapido card, no map / no rider-unavailable
//       after 30s; a non-Rapido OFD order keeps map + Call Rider.
//   W4: rider holding 2 unbatched OFD orders gets ONE "Double Delivery" card;
//       Navigate href is a 2-stop Google Maps route (first accepted = waypoint).
//   W5: owner OFD card with rider_earning shows the green chip; the payouts
//       link scrolls to the payouts panel.

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase: SupabaseClient = createClient(supabaseUrl, supabaseKey);

const TAG = `E2EMV${Date.now().toString().slice(-6)}`;
const RIDER_PASSWORD = 'test123';

const PHONE_BANNER = `9${TAG.slice(-8)}1`;
const PHONE_RAPIDO = `9${TAG.slice(-8)}2`;
const PHONE_NORMAL = `9${TAG.slice(-8)}3`;

const EARNING_PAIR = 53;
const CHIP_EARNING = 45;

// W4 pair coords (D1 accepted first → waypoint, D2 destination)
const D1_LAT = 24.807;
const D1_LNG = 85.022;
const D2_LAT = 24.811;
const D2_LNG = 85.026;

interface SeedRider {
  id: string;
  phone: string;
  name: string;
}

const riders: Record<string, SeedRider> = {};
const orderIds: Record<string, string> = {};

function orderRow(overrides: Record<string, unknown>) {
  const row: Record<string, unknown> = {
    customer_name: `${TAG}_ORD`,
    customer_phone: PHONE_NORMAL,
    delivery_address: 'E2E Test Address, Test City',
    payment_method: 'cod',
    total_amount: 250,
    order_status: 'ready',
    items: [{ name: 'E2E Thali', quantity: 1, price: 250 }],
    ...overrides,
  };
  // VC-5.2 invariant: out_for_delivery requires recorded pickup proof.
  if (row.order_status === 'out_for_delivery' && row.pickup_otp_verified_at == null) {
    row.pickup_otp_verified_at = new Date().toISOString();
  }
  return row;
}

async function makeRider(key: string, phoneSuffix: string): Promise<SeedRider> {
  const phone = `9998${phoneSuffix}${TAG.slice(-4)}`;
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
      current_location: { lat: 24.795, lng: 85.01 },
    })
    .select('id, phone')
    .single();
  if (error || !rider) throw new Error(`seed rider ${key}: ${error?.message}`);
  return { id: rider.id as string, phone: rider.phone as string, name: `${TAG}_${key}` };
}

async function seedOrder(key: string, overrides: Record<string, unknown>): Promise<string> {
  const { data, error } = await supabase
    .from('orders')
    .insert(orderRow({ friendly_id: `${TAG}-${key}`, ...overrides }))
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed order ${key}: ${error?.message}`);
  orderIds[key] = data.id as string;
  return data.id as string;
}

test.beforeAll(async () => {
  // Hermetic reruns: sweep stale seeds from a killed previous run (all runs'
  // tags share the E2EMV prefix). Run with a single worker so no live sibling
  // spec can be swept.
  const { data: staleOrders } = await supabase
    .from('orders')
    .select('id')
    .ilike('customer_name', 'E2EMV%');
  if ((staleOrders || []).length > 0) {
    await supabase.from('order_items').delete().in('order_id', staleOrders!.map((o) => o.id));
    await supabase.from('orders').delete().in('id', staleOrders!.map((o) => o.id));
  }
  const { data: staleRiders } = await supabase
    .from('riders')
    .select('id')
    .ilike('name', 'E2EMV%');
  if ((staleRiders || []).length > 0) {
    await supabase.from('rider_settlements').delete().in('rider_id', staleRiders!.map((r) => r.id));
    await supabase.from('riders').delete().in('id', staleRiders!.map((r) => r.id));
  }

  riders.rapido = await makeRider('RAPIDO', '11');
  riders.pair = await makeRider('PAIR', '22');

  // W2: active order for the banner phone
  await seedOrder('BANNER', {
    customer_name: `${TAG}_BANNER`,
    customer_phone: PHONE_BANNER,
    order_status: 'confirmed',
  });

  // W3: Rapido OFD order (no in-app rider)
  await seedOrder('RAPIDO', {
    customer_name: `${TAG}_RAPIDO`,
    customer_phone: PHONE_RAPIDO,
    order_status: 'out_for_delivery',
    rapido_booked_at: new Date().toISOString(),
    rider_id: null,
    lat: 24.807,
    lng: 85.022,
    distance_km: 3.07,
    delivery_fee: 35,
  });

  // W3 regression: non-Rapido OFD order with a live rider location
  await seedOrder('NORMAL', {
    customer_name: `${TAG}_NORMAL`,
    customer_phone: PHONE_NORMAL,
    order_status: 'out_for_delivery',
    rider_id: riders.rapido.id,
    rider_phone: riders.rapido.phone,
    lat: 24.806,
    lng: 85.021,
    distance_km: 3.07,
    delivery_fee: 35,
  });

  // W4: two accepted, unbatched OFD orders held by one rider
  await seedOrder('D1', {
    customer_name: `${TAG}_D1`,
    customer_phone: PHONE_NORMAL,
    order_status: 'out_for_delivery',
    rider_id: riders.pair.id,
    rider_earning: EARNING_PAIR,
    lat: D1_LAT,
    lng: D1_LNG,
    distance_km: 3.07,
    rider_accepted_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
  });
  await seedOrder('D2', {
    customer_name: `${TAG}_D2`,
    customer_phone: PHONE_NORMAL,
    order_status: 'out_for_delivery',
    rider_id: riders.pair.id,
    rider_earning: EARNING_PAIR,
    lat: D2_LAT,
    lng: D2_LNG,
    distance_km: 3.26,
    rider_accepted_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  });

  // W5: OFD order with a rider earning (owner green chip)
  await seedOrder('CHIP', {
    customer_name: `${TAG}_CHIP`,
    customer_phone: PHONE_NORMAL,
    order_status: 'out_for_delivery',
    rider_id: riders.rapido.id,
    rider_earning: CHIP_EARNING,
    lat: 24.806,
    lng: 85.021,
    distance_km: 3.0,
  });
});

test.afterAll(async () => {
  const riderIds = Object.values(riders).map((r) => r.id);
  const plantedOrders = Object.values(orderIds);
  if (plantedOrders.length > 0) {
    await supabase.from('order_items').delete().in('order_id', plantedOrders);
    await supabase.from('orders').delete().in('id', plantedOrders);
  }
  if (riderIds.length > 0) {
    await supabase.from('rider_settlements').delete().in('rider_id', riderIds);
    await supabase.from('riders').delete().in('id', riderIds);
  }
  const { count: ordersLeft } = await supabase
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .in('id', plantedOrders);
  expect(ordersLeft || 0).toBe(0);
});

test.describe.serial('W2-W5 manual verification', () => {
  test('W2: home banner appears off the customer cache after checkout', async ({ page }) => {
    await setCustomerSession(page, PHONE_BANNER, [orderIds.BANNER]);
    const tenantId = await getDeploymentTenantId();
    if (!tenantId) throw new Error('Configure NEXT_PUBLIC_RESTO_ID for the home banner test');
    await page.addInitScript(({ phone, tenantId }) => {
      window.localStorage.setItem(
        `resto_customer_v1:${tenantId}`,
        JSON.stringify({
          name: 'E2E Checkout',
          phone,
          address: 'E2E Test Address, Test City',
          lat: null,
          lng: null,
          savedAt: 1700000000000,
        })
      );
    }, { phone: PHONE_BANNER, tenantId });

    await page.goto('/');
    const banner = page.locator('text=Order in Progress');
    await expect(banner).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(`#${TAG}-BANNER`)).toBeVisible();
    await page.screenshot({ path: 'artifacts/w-verification/w2-banner.png' });

    // Header band is pointer-events-none (children opt back in), so the
    // banner Track button must be clickable at the top of the page.
    await page.locator(`a[href="/track/order/${orderIds.BANNER}"]`).click();
    // First hit compiles the dynamic route in dev; 5s is not enough cold.
    await expect(page).toHaveURL(new RegExp(`/track/order/${orderIds.BANNER}`), {
      timeout: 30000,
    });
    await expect(page.getByTestId('order-status-heading')).toHaveText(/confirmed/i, {
      timeout: 20000,
    });
  });

  test('W3: Rapido OFD shows Rapido card, no map, no rider-unavailable after 30s', async ({
    page,
  }) => {
    test.setTimeout(120000);
    await setCustomerSession(page, PHONE_RAPIDO, [orderIds.RAPIDO]);

    await page.goto(`/track/order/${orderIds.RAPIDO}`);
    const rapidoCard = page.getByTestId('rapido-delivery-card');
    await expect(rapidoCard).toBeVisible({ timeout: 20000 });
    await expect(rapidoCard).toContainText('Arriving via Rapido');
    await expect(rapidoCard).toContainText('Check WhatsApp for your live tracking link');
    await expect(page.locator('text=Call Rider')).toHaveCount(0);
    await expect(page.locator('iframe[src*="maps/embed"]')).toHaveCount(0);
    await page.screenshot({ path: 'artifacts/w-verification/w3-rapido-card.png' });

    // Past the 30s "Rider location unavailable" timeout window.
    await page.waitForTimeout(32000);
    await expect(rapidoCard).toBeVisible();
    await expect(page.locator('text=Rider location unavailable')).toHaveCount(0);
    await expect(page.locator('text=Waiting for rider location')).toHaveCount(0);
  });

  test('W3 regression: non-Rapido OFD keeps map + Call Rider', async ({ page }) => {
    await setCustomerSession(page, PHONE_NORMAL, [orderIds.NORMAL]);

    await page.goto(`/track/order/${orderIds.NORMAL}`);
    await expect(page.getByTestId('order-status-heading')).toHaveText(/out for delivery/i, {
      timeout: 20000,
    });
    await expect(page.getByTestId('rapido-delivery-card')).toHaveCount(0);
    await page.getByTestId('show-map-button').click();
    await expect(page.getByTestId('live-rider-map')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('text=Call Rider')).toBeVisible({ timeout: 20000 });
  });

  test('W4: rider with 2 unbatched orders sees one Double Delivery card', async ({ browser }) => {
    test.setTimeout(120000);
    const context = await (browser as Browser).newContext();
    const riderPage = await context.newPage();
    try {
      await riderPage.goto('/rider/login');
      await riderPage.fill('input[placeholder="Phone Number"]', riders.pair.phone);
      await riderPage.fill('input[placeholder="Password"]', RIDER_PASSWORD);
      await riderPage.click('button:has-text("Login")');
      await riderPage.waitForURL('/rider/dashboard', { timeout: 20000 });

      const pairCard = riderPage.getByTestId('unbatched-pair-card');
      await expect(pairCard).toBeVisible({ timeout: 30000 });
      await expect(pairCard).toContainText('Double Delivery · 2 stops');
      await expect(pairCard).toContainText(`1 trip total ₹${EARNING_PAIR * 2}`);
      // First accepted stop is Stop 1, second accepted is the destination.
      await expect(pairCard).toContainText(`Stop 1 of 2 · Order #${TAG}-D1`);
      await expect(pairCard).toContainText(`Stop 2 of 2 · Order #${TAG}-D2`);

      const navigate = pairCard.getByRole('link', { name: 'Navigate', exact: true });
      const expectedHref = `https://www.google.com/maps/dir/?api=1&destination=${D2_LAT},${D2_LNG}&waypoints=${D1_LAT},${D1_LNG}&travelmode=driving`;
      await expect(navigate).toHaveAttribute('href', expectedHref);
      await riderPage.screenshot({ path: 'artifacts/w-verification/w4-pair-card.png' });

      const [popup] = await Promise.all([
        riderPage.waitForEvent('popup', { timeout: 15000 }).catch(() => null),
        navigate.click(),
      ]);
      expect(popup, 'Navigate must open the Maps route in a new tab').not.toBeNull();
      if (popup) {
        // External navigation may be slow/blocked on this machine; the href
        // assertion above is the authoritative 2-stop-route proof.
        await popup.waitForURL(/google\.com\/maps\/dir/, { timeout: 10000 }).catch(() => {});
        const url = popup.url();
        if (url.includes('google.com/maps/dir')) {
          expect(url).toContain(`destination=${D2_LAT},${D2_LNG}`);
          expect(url).toContain(`waypoints=${D1_LAT},${D1_LNG}`);
        }
        await popup.close();
      }
    } finally {
      await context.close();
    }
  });

  test('W5: owner OFD chip shows rider earning, payouts link scrolls to panel', async ({
    page,
  }) => {
    test.setTimeout(90000);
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
    const response = await page.goto(`/admin/orders?q=${TAG}`);
    expect(response?.status()).toBe(200);
    await expect(page.locator('text=Owner Dashboard')).toBeVisible({ timeout: 20000 });

    const chipCard = page.locator('.glass-card', { hasText: `${TAG}_CHIP` });
    await expect(chipCard.first()).toBeVisible({ timeout: 20000 });
    await expect(chipCard.first().getByText(`Rider earns ₹${CHIP_EARNING}`)).toBeVisible();
    await page.screenshot({ path: 'artifacts/w-verification/w5-chip.png' });

    await page.getByRole('link', { name: 'View Rider Payouts' }).click();
    await expect(page).toHaveURL(/#rider-payouts$/);
    await expect(page.locator('#rider-payouts')).toBeInViewport();
    await page.screenshot({ path: 'artifacts/w-verification/w5-payouts.png' });
  });
});
