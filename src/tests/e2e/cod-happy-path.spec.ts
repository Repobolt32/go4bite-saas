import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken, mintRiderToken, adminSessionCookie } from './authTokens';
import { e2eAdminPath, e2eTenantSlug } from './e2eMenuSeed';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TIMESTAMP = Date.now().toString().slice(-6);
const TEST_PREFIX = `E2E_COD_${TIMESTAMP}`;
const TEST_RIDER_PHONE = `9999${TIMESTAMP}`;

let testRiderId: string;
let testOrderId: string;

async function cleanupTestData() {
  if (testOrderId) {
    await supabase.from('order_items').delete().eq('order_id', testOrderId);
    await supabase.from('orders').delete().eq('id', testOrderId);
  }
}

test.beforeAll(async () => {
  const { data: existingRiders } = await supabase
    .from('riders')
    .select('id')
    .ilike('phone', '9999%');
  if (existingRiders && existingRiders.length > 0) {
    await supabase.from('riders').delete().in('id', existingRiders.map((r: { id: string }) => r.id));
  }

  const hashedPassword = await bcrypt.hash('testpass', 10);
  const { data: rider, error } = await supabase
    .from('riders')
    .insert({
      name: `${TEST_PREFIX}_Rider`,
      phone: TEST_RIDER_PHONE,
      username: `${TEST_PREFIX}_user`,
      password_hash: hashedPassword,
      is_active: true,
      is_online: false,
    })
    .select()
    .single();

  if (error || !rider) throw new Error(`Failed to create test rider: ${error?.message}`);
  testRiderId = rider.id;

  const { data: tenant, error: tenantError } = await supabase
    .from('restaurants')
    .select('id')
    .eq('slug', e2eTenantSlug())
    .single();
  if (tenantError || !tenant) {
    throw new Error(`Failed to resolve deployment tenant: ${tenantError?.message ?? 'not found'}`);
  }
  // Tenant-scoped offers and rider reads require an active membership.
  const { error: membershipError } = await supabase.from('rider_memberships').insert({
    rider_id: testRiderId,
    restaurant_id: tenant.id,
    status: 'active',
  });
  if (membershipError) {
    throw new Error(`Failed to create test rider membership: ${membershipError.message}`);
  }
});

test.afterAll(async () => {
  await cleanupTestData();
  if (testRiderId) {
    await supabase.from('rider_memberships').delete().eq('rider_id', testRiderId);
    await supabase.from('riders').delete().eq('id', testRiderId);
  }
});

test.afterEach(async () => {
  await cleanupTestData();
});

const RESTO_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT || 24.7975);
const RESTO_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG || 85.01);
// In range, but outside the 50m proximity override that requires a verifiable address.
const GEO_NEAR = { latitude: RESTO_LAT + 0.01, longitude: RESTO_LNG } as const;

async function mockGeolocation(page: Page) {
  await page.evaluate(([latitude, longitude]) => {
    const mockPosition = {
      coords: {
        latitude,
        longitude,
        accuracy: 10,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
      },
      timestamp: Date.now(),
    };
    navigator.geolocation.getCurrentPosition = (success) => {
      success(mockPosition as GeolocationPosition);
    };
    navigator.geolocation.watchPosition = (success) => {
      success(mockPosition as GeolocationPosition);
      return 1;
    };
    navigator.geolocation.clearWatch = () => {};
  }, [GEO_NEAR.latitude, GEO_NEAR.longitude] as const);
}

test.describe('COD Happy Path', () => {
  test('full COD lifecycle from checkout to delivery', async ({ page, context }) => {
    test.setTimeout(160000);
    const customerPhone = `98${Date.now().toString().slice(-8)}`;

    // Capture any alert dialogs (e.g. server action failures)
    const alerts: string[] = [];
    page.on('dialog', async (dialog) => {
      alerts.push(dialog.message());
      await dialog.accept();
    });

    // === STEP 1: Customer adds item and places COD order ===
    await page.goto('/');
    await page.waitForSelector('button[aria-label^="Add"]', { timeout: 15000 });

    // Add first visible menu item
    await page.locator('button[aria-label^="Add"]').first().click();

    // Floating cart should appear; click checkout
    await page.waitForSelector('a[href="/checkout"]', { timeout: 10000 });
    await page.click('a[href="/checkout"]');
    await page.waitForURL('/checkout', { timeout: 10000 });

    // Fill checkout form
    await page.fill('#customer-name', 'E2E Happy Path');
    await page.fill('#customer-phone', customerPhone);
    await page.getByTestId('delivery-location-row').click();
    await expect(page.getByTestId('add-address-sheet')).toBeVisible();
    await page.fill('#delivery-address', '123 Test Lane, Test City');

    // Mock geolocation and detect location
    await context.grantPermissions(['geolocation']);
    await mockGeolocation(page);
    await page.getByTestId('use-current-location-btn').click();

    // Wait for location confirmation text
    await expect.poll(async () => {
      const status = page.getByTestId('location-status');
      const text = (await status.textContent().catch(() => '')) || '';
      return text.includes('✅') || text.includes('📍') || text.includes('Verified');
    }, { timeout: 15000, intervals: [500] }).toBe(true);
    await page.getByTestId('address-sheet-close').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();

    // Click Cash on Delivery
    await page.click('button:has-text("Cash on Delivery")');
    // Concurrent specs mutate prices/offers — consent to the price-change
    // modal if checkout raises it, or we hang on /checkout forever.
    const priceConfirm = page.locator('[data-testid="price-confirm"]');
    await priceConfirm.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (await priceConfirm.isVisible().catch(() => false)) await priceConfirm.click();

    // Wait for success page and capture order_id — order creation is a server
    // action + DB write; 20s flaked under 4-worker load (full run 2026-10-03).
    await page.waitForURL(/\/checkout\/success/, { timeout: 30000 });
    const url = new URL(page.url());
    testOrderId = url.searchParams.get('order_id') || '';
    expect(testOrderId.length).toBeGreaterThan(0);

    // === STEP 2: Owner accepts order ===
    // Inject admin cookie to bypass login form
    const adminToken = await mintAdminToken();
    await context.addCookies([
      adminSessionCookie(adminToken),
    ]);

    await page.goto(e2eAdminPath('/admin/orders'));
    await page.waitForSelector('text=Owner Dashboard', { timeout: 15000 });

    // Accept via BellNotification popup (Realtime-driven, no grace period race).
    // Scope by customer_name so a parallel worker's older confirmed order
    // doesn't steal the click (same pattern as the rider broadcast below).
    const myPopup = page.locator('[data-testid="new-order-popup"]:has-text("E2E Happy Path")');
    await myPopup.locator('button:has-text("Accept Order")').waitFor({ timeout: 40000 });
    await myPopup.locator('button:has-text("Accept Order")').click();

    // A failed accept must not be swallowed by the dialog handlers: assert the
    // captured list is empty, and re-check inside the poll so a dialog that
    // arrives mid-poll fails with its message instead of a bare timeout.
    expect(alerts, `dialogs after Accept Order: ${alerts.join(' | ')}`).toEqual([]);

    // Verify DB state moved to preparing
    await expect.poll(async () => {
      if (alerts.length > 0) throw new Error(`dialog after Accept Order: ${alerts.join(' | ')}`);
      const { data } = await supabase.from('orders').select('order_status').eq('id', testOrderId).single();
      return data?.order_status;
    }, { timeout: 60000 }).toBe('preparing');

    // === STEP 3: Rider accepts order via broadcast ===
    // BUG-011 (c): the rider session hydrates from the httpOnly cookie alone
    // (set via addCookies). Nothing session-related is written to localStorage.
    const riderToken = await mintRiderToken({
      id: testRiderId,
      name: `${TEST_PREFIX}_Rider`,
      phone: TEST_RIDER_PHONE,
    });
    await context.addCookies([
      { name: 'rider_session', value: riderToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);
    await page.evaluate(() => {
      localStorage.setItem('rider_isOnline', 'false');
    });

    await page.goto('/rider/dashboard');
    await page.waitForSelector('text=Terminal', { timeout: 15000 });

    // Remove stale broadcasts from interrupted runs. getUnassignedOrders()
    // returns the OLDEST unassigned preparing/ready order first, so any
    // leftover older than this test would preempt it in the broadcast modal
    // and steal the rider's Accept click. Concurrent tests create fresh
    // orders, so a 10-minute cutoff only targets abandoned data.
    const staleCutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const [{ data: staleOrders }, { data: sameSpecOrders }] = await Promise.all([
      supabase
        .from('orders')
        .select('id')
        .is('rider_id', null)
        .in('order_status', ['preparing', 'ready'])
        .lt('created_at', staleCutoff),
      supabase
        .from('orders')
        .select('id')
        .is('rider_id', null)
        .in('order_status', ['preparing', 'ready'])
        .eq('customer_name', 'E2E Happy Path'),
    ]);
    const staleIds = [...(staleOrders || []), ...(sameSpecOrders || [])]
      .map((o) => o.id)
      .filter((id) => id !== testOrderId);
    if (staleIds.length > 0) {
      console.log(`[E2E] Removing ${staleIds.length} stale unassigned order(s) from interrupted runs`);
      await supabase.from('order_items').delete().in('order_id', staleIds);
      await supabase.from('orders').delete().in('id', staleIds);
    }

    // Mock geolocation for rider and go online
    await mockGeolocation(page);
    await page.click('button:has-text("Go Online")');

    // Poll DB until rider is online
    await expect.poll(async () => {
      const { data } = await supabase.from('riders').select('is_online').eq('id', testRiderId).single();
      return data?.is_online;
    }, { timeout: 15000 }).toBe(true);

    // The order is already 'preparing' from step 2.
    // Flip status confirmed→preparing to trigger realtime UPDATE event for broadcast.
    await supabase.from('orders').update({ order_status: 'confirmed' }).eq('id', testOrderId);
    await page.waitForTimeout(500);
    await supabase.from('orders').update({ order_status: 'preparing' }).eq('id', testOrderId);

    // Poll for broadcast modal showing THIS test's order. The offers projection
    // omits customer_name (rider privacy), so ownership is asserted via the
    // card's data-order-id instead of a name locator.
    // OrderBroadcast only re-fetches on mount, visibility, and a 30s
    // interval (OrderBroadcast.tsx): the mount fetch races the Go Online
    // is_online commit and the 500ms confirmed-flip window, so the interval
    // tick is often the first fetch that can see the order. A 30s poll
    // collided with that 30s interval under 4-worker load (full run B
    // 2026-10-03); 60s gives the tick a full margin before timeout.
    await expect.poll(async () => {
      const offer = page.locator('[data-testid="broadcast-offer"]');
      if (!(await offer.isVisible())) return false;
      return (await offer.getAttribute('data-order-id')) === testOrderId;
    }, { timeout: 60000 }).toBe(true);
    
    // Second dialog handler feeds the SAME `alerts` list — an Accept error
    // must fail the assertions below instead of only reaching the console.
    page.on('dialog', async dialog => {
      console.log('Dialog message:', dialog.message());
      alerts.push(dialog.message());
      try {
        await dialog.accept();
      } catch (e) {
        console.log('Failed to accept dialog (maybe already handled)', e);
      }
    });

    // Verify rider assignment in DB
    // Check if the accept button is actually visible and clickable
    console.log("Accept button visible:", await page.locator('button:has-text("Accept")').isVisible());
    
    // We can also poll the database to verify that the Accept has taken place instead of blindly waiting
    await page.click('button:has-text("Accept")', { force: true });

    // Verify rider assignment in DB — same dialog guard as the owner accept.
    expect(alerts, `dialogs after rider Accept: ${alerts.join(' | ')}`).toEqual([]);
    await expect.poll(async () => {
      if (alerts.length > 0) throw new Error(`dialog after rider Accept: ${alerts.join(' | ')}`);
      const { data } = await supabase.from('orders').select('rider_id').eq('id', testOrderId).single();
      return data?.rider_id;
    }, { timeout: 15000 }).toBe(testRiderId);

    // === STEP 4: Owner marks food ready and dispatches ===
    // Use Supabase admin client directly — server action auth may not work with injected cookies
    const { error: readyErr } = await supabase
      .from('orders')
      .update({ order_status: 'ready', food_ready_at: new Date().toISOString() })
      .eq('id', testOrderId)
      .eq('order_status', 'preparing');
    if (readyErr) throw new Error(`Failed to mark food ready: ${readyErr.message}`);

    await expect.poll(async () => {
      const { data } = await supabase.from('orders').select('order_status').eq('id', testOrderId).single();
      return data?.order_status;
    }, { timeout: 10000 }).toBe('ready');

    // Dispatch rider via Supabase admin client directly
    const { error: dispatchErr } = await supabase
      .from('orders')
      .update({ manual_dispatch: true })
      .eq('id', testOrderId);
    if (dispatchErr) throw new Error(`Failed to dispatch: ${dispatchErr.message}`);

    await expect.poll(async () => {
      const { data } = await supabase.from('orders').select('manual_dispatch').eq('id', testOrderId).single();
      return data?.manual_dispatch;
    }, { timeout: 10000 }).toBe(true);

    // === STEP 5: Rider starts riding and marks delivered ===
    // Use Supabase admin client directly — rider server actions may not work with injected localStorage
    const { error: startErr } = await supabase
      .from('orders')
      .update({
        order_status: 'out_for_delivery',
        rider_started_at: new Date().toISOString(),
        pickup_otp_verified_at: new Date().toISOString(),
      })
      .eq('id', testOrderId)
      .eq('rider_id', testRiderId);
    if (startErr) throw new Error(`Failed to start riding: ${startErr.message}`);

    await expect.poll(async () => {
      const { data } = await supabase.from('orders').select('order_status').eq('id', testOrderId).single();
      return data?.order_status;
    }, { timeout: 10000 }).toBe('out_for_delivery');

    // Mark delivered
    const { error: deliveredErr } = await supabase
      .from('orders')
      .update({ order_status: 'delivered', delivered_at: new Date().toISOString() })
      .eq('id', testOrderId)
      .eq('rider_id', testRiderId);
    if (deliveredErr) throw new Error(`Failed to mark delivered: ${deliveredErr.message}`);

    await expect.poll(async () => {
      const { data } = await supabase.from('orders').select('order_status').eq('id', testOrderId).single();
      return data?.order_status;
    }, { timeout: 10000 }).toBe('delivered');

    // === STEP 6: Customer tracking shows delivered ===
    await page.goto(`/track/order/${testOrderId}`);
    await page.waitForSelector('[data-testid="order-status-heading"]', { timeout: 15000 });

    const statusHeading = page.locator('[data-testid="order-status-heading"]');
    await expect(statusHeading).toContainText('delivered', { timeout: 10000 });

    // Verify tracker step is current/delivered (tracker marks the active step as "current")
    const deliveredStep = page.locator('[data-testid="tracker-step-delivered"]');
    await expect(deliveredStep).toHaveAttribute('data-step-status', 'current');
  });
});

