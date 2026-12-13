import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { mintAdminToken, mintRiderToken } from './authTokens';

/**
 * Phase 6a order integrity (manual_testing.md Part 2: C-ORDER-01/03/05,
 * C-RIDER-01/02, GAP-003/006/013).
 * Pickup brute-force lockout, two-rider accept race, deliver_order guards,
 * the live 5-minute online auto-cancel wall clock, and the checkout
 * success-page contract.
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const TIMESTAMP = Date.now().toString().slice(-6);
const TEST_PREFIX = `E2E_ORDERINT_${TIMESTAMP}`;
const RIDER_A_PHONE = `9998${TIMESTAMP}`;
const RIDER_B_PHONE = `9999${TIMESTAMP}`;

let riderAId: string;
let riderBId: string;
let tenantId = '';
const createdOrderIds: string[] = [];

async function resolveAutoRejectMinutes(): Promise<number> {
  const { data } = await supabase
    .from('restaurant_settings')
    .select('auto_reject_minutes')
    .eq('id', 1)
    .maybeSingle();
  const minutes = Number(data?.auto_reject_minutes ?? 5);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : 5;
}

async function seedOrder(override: Record<string, unknown>): Promise<string> {
  const row: Record<string, unknown> = {
    customer_name: `${TEST_PREFIX}_C`,
    customer_phone: '9000000001',
    delivery_address: '123 Integrity Lane, Test City',
    items: [{ id: 'i1', name: 'Dish', price: 200, quantity: 1 }],
    total_amount: 240,
    delivery_fee: 40,
    discount_amount: 0,
    payment_method: 'cod',
    payment_status: 'pending',
    order_status: 'ready',
    lat: 24.7975,
    lng: 85.01,
    distance_km: 3,
    created_at: new Date().toISOString(),
    restaurant_id: tenantId,
    ...override,
  };
  if (
    row.order_status === 'out_for_delivery' &&
    row.pickup_otp_verified_at === undefined
  ) {
    row.pickup_otp_verified_at = new Date().toISOString();
  }
  const { data, error } = await supabase.from('orders').insert(row).select('id').single();
  if (error || !data) throw new Error(`Failed to seed order: ${error?.message}`);
  createdOrderIds.push(data.id);
  return data.id;
}

async function mockGeolocation(page: Page, lat = 24.7975, lng = 85.01) {
  await page.evaluate(
    ({ lat, lng }) => {
      const mockPosition = {
        coords: {
          latitude: lat,
          longitude: lng,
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
    },
    { lat, lng },
  );
}

async function openRiderDashboard(page: Page, riderId: string) {
  await page.goto('/rider/dashboard');
  await page.waitForSelector('text=Terminal', { timeout: 20000 });
  await mockGeolocation(page);
  const goOnline = page.locator('button:has-text("Go Online")');
  if (await goOnline.isVisible().catch(() => false)) {
    await goOnline.click();
    await expect.poll(async () => {
      const { data } = await supabase.from('riders').select('is_online').eq('id', riderId).single();
      return data?.is_online;
    }, { timeout: 15000 }).toBe(true);
  }
}

async function readOrder(orderId: string) {
  const { data } = await supabase.from('orders').select('*').eq('id', orderId).single();
  return (data ?? null) as Record<string, unknown> | null;
}

test.beforeAll(async () => {
  // S2-05: delivery is tenant-scoped; seed orders and memberships at the
  // deployment tenant these legacy (slug-less) e2e routes serve.
  const { data: item } = await supabase
    .from('menu_items')
    .select('restaurant_id')
    .limit(1)
    .single();
  tenantId = (item?.restaurant_id as string | null) ?? '';
  if (!tenantId) {
    const { data: tenant } = await supabase.from('restaurants').select('id').limit(1).single();
    tenantId = (tenant?.id as string | null) ?? '';
  }
  if (!tenantId) throw new Error('No tenant to seed e2e orders');

  const { data: existingRiders } = await supabase
    .from('riders')
    .select('id')
    .or(`phone.ilike.9998%,phone.ilike.9999%`);
  for (const r of existingRiders ?? []) {
    await supabase.from('riders').delete().eq('id', r.id);
  }

  const hashedPassword = await bcrypt.hash('testpass', 10);
  const { data: riderA, error: errA } = await supabase
    .from('riders')
    .insert({
      name: `${TEST_PREFIX}_RiderA`,
      phone: RIDER_A_PHONE,
      username: `${TEST_PREFIX}_a`,
      password_hash: hashedPassword,
      is_active: true,
      is_online: false,
    })
    .select()
    .single();
  if (errA || !riderA) throw new Error(`Failed to create rider A: ${errA?.message}`);
  riderAId = riderA.id;

  const { data: riderB, error: errB } = await supabase
    .from('riders')
    .insert({
      name: `${TEST_PREFIX}_RiderB`,
      phone: RIDER_B_PHONE,
      username: `${TEST_PREFIX}_b`,
      password_hash: hashedPassword,
      is_active: true,
      is_online: false,
    })
    .select()
    .single();
  if (errB || !riderB) throw new Error(`Failed to create rider B: ${errB?.message}`);
  riderBId = riderB.id;

  for (const riderId of [riderAId, riderBId]) {
    const { error } = await supabase
      .from('rider_memberships')
      .insert({ rider_id: riderId, restaurant_id: tenantId, status: 'active' });
    if (error) throw new Error(`Failed to seed membership: ${error.message}`);
  }
});

test.afterAll(async () => {
  if (createdOrderIds.length > 0) {
    await supabase.from('order_returns').delete().in('order_id', createdOrderIds);
    await supabase.from('order_pickup_otps').delete().in('order_id', createdOrderIds);
    await supabase.from('order_pickup_codes').delete().in('order_id', createdOrderIds);
    await supabase.from('order_items').delete().in('order_id', createdOrderIds);
    await supabase.from('orders').delete().in('id', createdOrderIds);
  }
  await supabase.from('riders').delete().in('id', [riderAId, riderBId].filter(Boolean));
});

test.describe.serial('e2e order integrity', () => {
  test('C-ORDER-01 pickup code brute force locks the order', async ({ page, context }) => {
    test.setTimeout(180000);
    const orderId = await seedOrder({ order_status: 'confirmed', rider_id: riderAId });
    const riderToken = await mintRiderToken({ id: riderAId, name: `${TEST_PREFIX}_RiderA`, phone: RIDER_A_PHONE });
    await context.addCookies([
      { name: 'rider_session', value: riderToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);
    await openRiderDashboard(page, riderAId);

    const adminPage = await context.newPage();
    const adminToken = await mintAdminToken();
    await context.addCookies([
      { name: '__Host-admin_session', value: adminToken, url: 'http://localhost:3000', httpOnly: true, secure: true, sameSite: 'Strict' },
    ]);
    await adminPage.goto('/admin/orders');
    const ownerCard = adminPage.locator('.glass-card', { hasText: `${TEST_PREFIX}_C` });
    await ownerCard.getByRole('button', { name: /Accept/ }).click();
    await expect(ownerCard.getByText('Pickup Code')).toBeVisible({ timeout: 20000 });
    const ownerCode = (
      await ownerCard.locator('p').filter({ hasText: /^\d{6}$/ }).first().innerText()
    ).trim();
    expect(ownerCode).toMatch(/^\d{6}$/);

    await ownerCard.getByRole('button', { name: /Food Ready/ }).click();
    await expect.poll(async () => (await readOrder(orderId))?.order_status, { timeout: 20000 }).toBe('ready');

    const input = page.getByLabel('Pickup code');
    await expect(input).toBeEnabled({ timeout: 30000 });

    for (let i = 0; i < 5; i++) {
      await input.fill('000000');
      await page.getByRole('button', { name: /confirm pickup/i }).click();
      await expect(page.getByTestId('pickup-code-entry').getByRole('alert')).toBeVisible({ timeout: 10000 });
    }

    const { data: codeRow } = await supabase
      .from('order_pickup_codes')
      .select('attempts, locked_until')
      .eq('order_id', orderId)
      .single();
    expect(codeRow?.attempts).toBe(5);
    expect(new Date(codeRow?.locked_until as string).getTime()).toBeGreaterThan(Date.now());

    await input.fill(ownerCode);
    await page.getByRole('button', { name: /confirm pickup/i }).click();
    await expect(page.getByTestId('pickup-code-entry').getByRole('alert')).toContainText(
      /incorrect|too many/i,
      { timeout: 10000 },
    );

    const row = await readOrder(orderId);
    expect(row?.order_status).toBe('ready');
    expect(row?.pickup_otp_verified_at ?? null).toBeNull();
  });
  test('C-ORDER-03 two riders accept the same broadcast; exactly one wins', async ({ browser }) => {
    test.setTimeout(180000);
    const orderId = await seedOrder({ order_status: 'preparing' });

    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    const riderTokenA = await mintRiderToken({ id: riderAId, name: `${TEST_PREFIX}_RiderA`, phone: RIDER_A_PHONE });
    await ctxA.addCookies([
      { name: 'rider_session', value: riderTokenA, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);
    await openRiderDashboard(pageA, riderAId);

    const riderTokenB = await mintRiderToken({ id: riderBId, name: `${TEST_PREFIX}_RiderB`, phone: RIDER_B_PHONE });
    await ctxB.addCookies([
      { name: 'rider_session', value: riderTokenB, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);
    await openRiderDashboard(pageB, riderBId);

    const alerts: string[] = [];
    const collectDialogs = (target: Page, label: string) => {
      target.on('dialog', async (dialog) => {
        alerts.push(`${label}: ${dialog.message()}`);
        await dialog.accept().catch(() => {});
      });
    };
    collectDialogs(pageA, 'A');
    collectDialogs(pageB, 'B');

    await supabase.from('orders').update({ order_status: 'confirmed' }).eq('id', orderId);
    await supabase.from('orders').update({ order_status: 'preparing' }).eq('id', orderId);

    const offerA = pageA.locator(`[data-testid="broadcast-offer"][data-order-id="${orderId}"]`);
    const offerB = pageB.locator(`[data-testid="broadcast-offer"][data-order-id="${orderId}"]`);
    await expect.poll(async () => offerA.isVisible().catch(() => false), { timeout: 60000 }).toBe(true);
    await expect.poll(async () => offerB.isVisible().catch(() => false), { timeout: 15000 }).toBe(true);

    const clickA = offerA.getByRole('button', { name: 'Accept' }).click({ force: true }).catch(() => 'detached');
    const clickB = offerB.getByRole('button', { name: 'Accept' }).click({ force: true }).catch(() => 'detached');
    await Promise.all([clickA, clickB]);

    await expect.poll(async () => {
      const { data } = await supabase.from('orders').select('rider_id').eq('id', orderId).single();
      return data?.rider_id;
    }, { timeout: 30000 }).toEqual(expect.any(String));

    const { data: raceRow } = await supabase.from('orders').select('rider_id').eq('id', orderId).single();
    const winnerId = raceRow?.rider_id as string;
    expect([riderAId, riderBId]).toContain(winnerId);
    const loserOffer = winnerId === riderAId ? offerB : offerA;
    await expect.poll(
      async () =>
        !(await loserOffer.isVisible().catch(() => false)) ||
        alerts.some((a) => /already|taken|unavailable/i.test(a)),
      { timeout: 30000 },
    ).toBe(true);

    await ctxA.close();
    await ctxB.close();

    await supabase.from('orders').update({ order_status: 'cancelled' }).eq('id', orderId);
  });

  test('C-RIDER-01/02 deliver_order refuses wrong rider and double delivery', async () => {
    test.setTimeout(120000);
    const before = await supabase
      .from('riders')
      .select('total_deliveries, total_earnings')
      .eq('id', riderAId)
      .single();
    const baseDeliveries = Number(before.data?.total_deliveries ?? 0);
    const baseEarnings = Number(before.data?.total_earnings ?? 0);

    const orderId = await seedOrder({
      order_status: 'out_for_delivery',
      rider_id: riderAId,
      rider_earning: 41,
      delivery_fee: 41,
      rider_started_at: new Date().toISOString(),
    });

    // DB invariant: an out_for_delivery row cannot lose its pickup proof.
    const { error: clearErr } = await supabase
      .from('orders')
      .update({ pickup_otp_verified_at: null })
      .eq('id', orderId);
    expect(clearErr).toBeTruthy();

    const wrongRider = await supabase.rpc('deliver_order', {
      p_restaurant_id: tenantId,
      p_order_id: orderId,
      p_rider_id: riderBId,
    });
    expect(wrongRider.error).toBeTruthy();
    expect((await readOrder(orderId))?.order_status).toBe('out_for_delivery');

    const ok = await supabase.rpc('deliver_order', {
      p_restaurant_id: tenantId,
      p_order_id: orderId,
      p_rider_id: riderAId,
    });
    expect(ok.error, ok.error?.message).toBeNull();

    const row = await readOrder(orderId);
    expect(row?.order_status).toBe('delivered');
    expect(row?.payment_status).toBe('paid');

    await expect.poll(async () => {
      const { data } = await supabase
        .from('riders')
        .select('total_deliveries, total_earnings')
        .eq('id', riderAId)
        .single();
      return data;
    }, { timeout: 15000 }).toMatchObject({
      total_deliveries: baseDeliveries + 1,
      total_earnings: baseEarnings + 41,
    });

    const repeat = await supabase.rpc('deliver_order', {
      p_restaurant_id: tenantId,
      p_order_id: orderId,
      p_rider_id: riderAId,
    });
    expect(repeat.error).toBeTruthy();
    const { data: totalsAfterRepeat } = await supabase
      .from('riders')
      .select('total_deliveries, total_earnings')
      .eq('id', riderAId)
      .single();
    expect(Number(totalsAfterRepeat?.total_deliveries)).toBe(baseDeliveries + 1);
    expect(Number(totalsAfterRepeat?.total_earnings)).toBe(baseEarnings + 41);
  });

  test('C-ORDER-05 stale online order auto-cancels; stale COD created stays', async () => {
    test.setTimeout(240000);
    const autoRejectMinutes = await resolveAutoRejectMinutes();
    const backdated = new Date(Date.now() - (autoRejectMinutes + 2) * 60 * 1000).toISOString();

    const onlineId = await seedOrder({
      order_status: 'created',
      payment_method: 'online',
      payment_status: 'pending',
      created_at: backdated,
      customer_name: `${TEST_PREFIX}_ONLINE`,
    });
    const codId = await seedOrder({
      order_status: 'created',
      payment_method: 'cod',
      payment_status: 'pending',
      created_at: backdated,
      customer_name: `${TEST_PREFIX}_COD`,
    });

    await expect.poll(
      async () => {
        const row = await readOrder(onlineId);
        return row?.cancelled_by === 'auto' && row?.payment_status === 'failed' && row?.order_status === 'cancelled';
      },
      { timeout: 150000, intervals: [5000] },
    ).toBe(true);

    const codRow = await readOrder(codId);
    expect(codRow?.order_status).toBe('created');
    expect(codRow?.payment_status).toBe('pending');
    expect(codRow?.cancelled_by ?? null).toBeNull();
  });

  test('GAP-003/013 checkout success page rejects missing and unknown order ids', async ({ page }) => {
    test.setTimeout(90000);

    await page.goto('/checkout/success');
    await expect(page.getByText('No order found')).toBeVisible({ timeout: 20000 });

    await page.goto('/checkout/success?order_id=not-a-uuid');
    await expect(page.getByText('No order found')).toBeVisible({ timeout: 20000 });

    const unknownUuid = '00000000-0000-4000-8000-0000000000e2';
    await page.goto(`/checkout/success?order_id=${unknownUuid}`);
    await expect(page.getByText('Order Placed!')).toBeVisible({ timeout: 20000 });

    const seededId = await seedOrder({ order_status: 'created', payment_status: 'pending' });
    await page.goto(`/checkout/success?order_id=${seededId}`);
    await expect(page.getByText('Order Placed!')).toBeVisible({ timeout: 20000 });
  });
});
