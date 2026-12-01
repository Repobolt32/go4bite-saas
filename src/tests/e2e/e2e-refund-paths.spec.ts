import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { mintAdminToken } from './authTokens';
import { resolveStageRefundAmountPaise } from '../../lib/refundAmount';
import { toPaise } from '../../lib/billMath';

/**
 * Phase 2 refund paths (manual_testing.md Part 2: C-REFUND-01..05).
 * Uses synthetic cancelled orders only — the live DB has zero
 * requires_refund / refund_processing rows, so recovery paths touch
 * nothing real. Provider-refund assertions read Razorpay REST in
 * TEST mode only.
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const CRON_SECRET = process.env.CRON_SECRET || '';

// Stage-3 refunds began netting the provider fee in 1b13f10f (2026-11-11).
// Rows created before that commit predate the ladder change, so their stored
// amounts are not valid evidence for the current formula.
const FEE_AWARE_LADDER_CUTOFF_ISO = '2026-11-11T10:28:19.000Z';

type SeedOverrides = {
  payment_method: 'cod' | 'online';
  payment_status: string;
  refund_status?: string | null;
  razorpay_payment_id?: string | null;
  cancellation_stage?: number | null;
  cancellation_refund_amount?: number | null;
  order_status?: string;
};

const syntheticIds: string[] = [];

function razorpayAuth(): string {
  return `Basic ${Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64')}`;
}

async function razorpayGet<T>(path: string): Promise<T> {
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    headers: { Authorization: razorpayAuth() },
  });
  expect(res.ok, `Razorpay GET ${path} failed: ${res.status}`).toBe(true);
  return (await res.json()) as T;
}

async function resolveRestaurantId(): Promise<string> {
  const tenant = process.env.NEXT_PUBLIC_RESTO_ID || 'go4bite';
  const { data, error } = await supabase
    .from('restaurants')
    .select('id')
    .eq('restaurant_id', tenant)
    .maybeSingle();
  expect(error, error?.message).toBeNull();
  return data!.id as string;
}

async function seedCancelledOrder(overrides: SeedOverrides): Promise<string> {
  const restaurantId = await resolveRestaurantId();
  const { data, error } = await supabase
    .from('orders')
    .insert({
      restaurant_id: restaurantId,
      customer_name: 'E2E Refund Path',
      customer_phone: '9000000011',
      delivery_address: '12 Refund Lane, Test City',
      items: [{ id: 'r1', name: 'Refund Probe Dish', price: 200, quantity: 1 }],
      total_amount: 240,
      delivery_fee: 40,
      discount_amount: 0,
      tax_amount: 0,
      distance_km: 3,
      lat: 24.7975,
      lng: 85.01,
      payment_method: overrides.payment_method,
      payment_status: overrides.payment_status,
      refund_status: overrides.refund_status ?? 'none',
      razorpay_payment_id: overrides.razorpay_payment_id ?? null,
      razorpay_order_id: overrides.razorpay_payment_id
        ? `order_e2e_refund_${Date.now()}`
        : null,
      order_status: overrides.order_status ?? 'cancelled',
      cancelled_by: overrides.order_status && overrides.order_status !== 'cancelled' ? null : 'owner',
      cancel_reason: overrides.order_status && overrides.order_status !== 'cancelled' ? null : 'E2E refund path seed',
      delivered_at: overrides.order_status === 'delivered' ? new Date().toISOString() : null,
      cancellation_stage: overrides.cancellation_stage ?? null,
      cancellation_refund_amount: overrides.cancellation_refund_amount ?? null,
      created_at: new Date().toISOString(),
    })
    .select('id')
    .single();
  expect(error, error?.message).toBeNull();
  const id = data!.id as string;
  syntheticIds.push(id);
  return id;
}

async function readOrder(orderId: string) {
  const { data } = await supabase
    .from('orders')
    .select('order_status, payment_status, refund_status')
    .eq('id', orderId)
    .single();
  return data as { order_status: string; payment_status: string; refund_status: string | null } | null;
}

test.describe.serial('e2e refund paths', () => {
  let adminToken: string;
  let codOrderId: string;
  let onlineGapOrderId: string;

  test.beforeAll(async () => {
    adminToken = await mintAdminToken();
    codOrderId = await seedCancelledOrder({
      payment_method: 'cod',
      payment_status: 'paid',
      refund_status: 'none',
    });
    onlineGapOrderId = await seedCancelledOrder({
      payment_method: 'online',
      payment_status: 'pending',
      refund_status: 'none',
      razorpay_payment_id: `pay_e2e_gap_${Date.now()}`,
    });
  });

  test.afterAll(async () => {
    for (const id of syntheticIds) {
      await supabase.from('order_items').delete().eq('order_id', id);
      await supabase.from('orders').delete().eq('id', id);
    }
  });

  test('C-REFUND-01 admin marks COD cancelled order refunded and can undo', async ({ page }) => {
    await page.context().addCookies([
      { name: 'admin_session', value: adminToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);
    await page.goto('/admin/cancelled-orders');
    await page.waitForSelector('button:has-text("Pending Refunds")', { timeout: 30000 });

    const card = page.locator(`[data-testid="cancelled-order-card"][data-order-id="${codOrderId}"]`);
    await expect(card).toBeVisible({ timeout: 20000 });
    await card.getByTestId('toggle-refund-btn').click();

    await expect.poll(async () => (await readOrder(codOrderId))?.refund_status, { timeout: 20000 }).toBe('refunded');
    expect((await readOrder(codOrderId))?.payment_status).toBe('refunded');

    await page.locator('button:has-text("Completed Refunds")').click();
    await expect(card).toBeVisible({ timeout: 20000 });
    await expect(card.getByTestId('refund-status-label')).toContainText('✓ Refunded');

    await card.getByTestId('toggle-refund-btn').click();
    await expect.poll(async () => (await readOrder(codOrderId))?.refund_status, { timeout: 20000 }).toBe('pending');
    expect((await readOrder(codOrderId))?.payment_status).toBe('requires_refund');

    await page.locator('button:has-text("Pending Refunds")').click();
    await expect(card.getByTestId('refund-status-label')).toContainText('⏳ Pending');
  });

  test('C-REFUND-03 online pending order with payment id skips provider refund (exposed gap)', async ({ page }) => {
    await page.context().addCookies([
      { name: 'admin_session', value: adminToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);
    await page.goto('/admin/cancelled-orders');
    await page.waitForSelector('button:has-text("Pending Refunds")', { timeout: 30000 });

    const card = page.locator(`[data-testid="cancelled-order-card"][data-order-id="${onlineGapOrderId}"]`);
    await expect(card).toBeVisible({ timeout: 20000 });
    await card.getByTestId('toggle-refund-btn').click();

    await expect.poll(async () => (await readOrder(onlineGapOrderId))?.refund_status, { timeout: 20000 }).toBe('refunded');
    expect((await readOrder(onlineGapOrderId))?.payment_status).toBe('pending');
  });

  test('C-REFUND-02 stored stage refunds match resolveStageRefundAmountPaise incl. provider fee', async () => {
    test.skip(!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET, 'requires RAZORPAY_* test keys');

    const { data } = await supabase
      .from('orders')
      .select('id, cancellation_stage, cancellation_refund_amount, refunded_amount, razorpay_payment_id')
      .not('cancellation_stage', 'is', null)
      .not('cancellation_refund_amount', 'is', null)
      .not('razorpay_payment_id', 'is', null)
      .not('refunded_amount', 'is', null)
      .eq('payment_status', 'refunded')
      .gte('created_at', FEE_AWARE_LADDER_CUTOFF_ISO)
      .order('created_at', { ascending: false })
      .limit(10);
    const rows = (data ?? []) as Array<{
      id: string;
      cancellation_stage: number | null;
      cancellation_refund_amount: number | null;
      refunded_amount: number | null;
      razorpay_payment_id: string;
    }>;
    test.skip(rows.length === 0, 'no completed provider refund evidence in DB');

    for (const row of rows) {
      const payment = await razorpayGet<{
        id: string;
        amount: number;
        fee?: number;
        amount_refunded?: number;
      }>(`/payments/${row.razorpay_payment_id}`);
      const expectedPaise = resolveStageRefundAmountPaise({
        storedRefundRupees: row.cancellation_refund_amount,
        paymentAmountPaise: payment.amount,
        alreadyRefundedPaise: 0,
        providerFeePaise: payment.fee ?? 0,
        cancellationStage: row.cancellation_stage,
      });
      expect(expectedPaise, `order ${row.id} stage ${row.cancellation_stage}`).toBe(
        Math.round(Number(row.refunded_amount) * 100),
      );
      expect(toPaise(row.cancellation_refund_amount ?? 0)).toBeLessThanOrEqual(payment.amount);
      expect(payment.amount_refunded ?? 0).toBeGreaterThanOrEqual(expectedPaise);
    }
  });

  test('C-REFUND-04 recovery cron holds cancelled rows and reverts non-cancelled ones', async ({ page }) => {
    test.skip(!CRON_SECRET, 'requires CRON_SECRET');
    const cancelledId = await seedCancelledOrder({
      payment_method: 'cod',
      payment_status: 'refund_processing',
      refund_status: 'none',
    });
    const deliveredId = await seedCancelledOrder({
      payment_method: 'cod',
      payment_status: 'refund_processing',
      refund_status: 'none',
      order_status: 'delivered',
    });

    const res = await page.request.get('http://localhost:3000/api/cron/recover-refunds', {
      headers: { 'x-cron-secret': CRON_SECRET },
    });
    expect(res.status()).toBe(200);
    const body = (await res.json()) as {
      success?: boolean;
      held?: number;
      reverted?: number;
      error?: string;
    };
    expect(body.success).toBe(true);
    expect(body.held ?? 0).toBeGreaterThanOrEqual(1);
    expect(body.reverted ?? 0).toBeGreaterThanOrEqual(1);

    await expect.poll(async () => (await readOrder(cancelledId))?.payment_status, { timeout: 20000 }).toBe('requires_refund');
    await expect.poll(async () => (await readOrder(deliveredId))?.payment_status, { timeout: 20000 }).toBe('paid');
  });
});
