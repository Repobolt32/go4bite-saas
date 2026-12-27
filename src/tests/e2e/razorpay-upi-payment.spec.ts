import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { createHmac } from 'node:crypto';
import { setCustomerSession } from './e2eSession';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const RESTO_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT || 24.7975);
const RESTO_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG || 85.01);
const GEO_NEAR = { latitude: RESTO_LAT + 0.01, longitude: RESTO_LNG } as const;

const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const RAZORPAY_TEST_MODE = RAZORPAY_KEY_ID.startsWith('rzp_test_');

const PROBE_ORDER_IDS = [
  '60209de1-dbd9-4c40-9ebc-08a259effe04',
  'b3be736a-dd14-4cf5-991c-96bf69926206',
];

type RazorpayPayment = {
  id: string;
  order_id: string;
  status: string;
  amount: number;
  amount_refunded?: number;
};

type RazorpayRefundList = {
  items: Array<{ id: string; amount: number; status: string }>;
};

type OrderRow = {
  order_status: string;
  payment_status: string;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  total_amount: number;
  cancellation_refund_amount: number | null;
};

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

async function readOrder(orderId: string): Promise<OrderRow | null> {
  const { data, error } = await supabase
    .from('orders')
    .select(
      'order_status, payment_status, razorpay_order_id, razorpay_payment_id, total_amount, cancellation_refund_amount',
    )
    .eq('id', orderId)
    .single();
  expect(error, error?.message).toBeNull();
  return (data as OrderRow | null) ?? null;
}

async function stubGeolocation(page: Page) {
  await page.evaluate(
    ([lat, lng]) => {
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
    [GEO_NEAR.latitude, GEO_NEAR.longitude] as const,
  );
}

async function openCheckout(page: Page) {
  await page.goto('/');
  await page.waitForSelector('button[aria-label^="Add"]', { timeout: 30000 });
  await page.locator('button[aria-label^="Add"]').first().click();
  await page.waitForSelector('a[href="/checkout"]', { timeout: 15000 });
  await page.click('a[href="/checkout"]');
  await page.waitForURL('/checkout', { timeout: 15000 });
  await page.waitForSelector('#customer-name', { timeout: 15000 });
}

test.describe('Razorpay test-mode UPI payment', () => {
  let orderId: string | null = null;

  test.afterAll(async () => {
    const ids = [...PROBE_ORDER_IDS, ...(orderId ? [orderId] : [])];
    for (const id of ids) {
      await supabase.from('order_items').delete().eq('order_id', id);
      await supabase.from('orders').delete().eq('id', id);
    }
  });

  test('UPI capture, signed webhook, and provider refund', async ({ browser }) => {
    test.skip(!RAZORPAY_TEST_MODE, 'Razorpay test keys are not configured');
    test.skip(!RAZORPAY_WEBHOOK_SECRET, 'Razorpay webhook secret is not configured');
    test.setTimeout(300000);

    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      geolocation: GEO_NEAR,
      permissions: ['geolocation'],
    });
    const page = await context.newPage();

    const phone = `97${Date.now().toString().slice(-8)}`;
    await openCheckout(page);
    await page.fill('#customer-name', 'E2E UPI Payment');
    await page.fill('#customer-phone', phone);
    await page.getByTestId('delivery-location-row').click();
    await expect(page.getByTestId('add-address-sheet')).toBeVisible();
    await page.fill('#delivery-address', '789 UPI Road, Test City');

    await stubGeolocation(page);
    await page.getByTestId('use-current-location-btn').click();
    await expect
      .poll(
        async () => {
          const el = page.getByTestId('location-status');
          const text = ((await el.textContent().catch(() => '')) || '').toLowerCase();
          return text.includes('verified') || text.includes('in range') ? 'verified' : text.slice(0, 80);
        },
        { timeout: 30000, intervals: [500] },
      )
      .toBe('verified');
    await page.getByTestId('address-sheet-close').click();
    await expect(page.getByTestId('add-address-sheet')).toBeHidden();

    const payButton = page.locator('button:has-text("Place Order")');
    await expect(payButton).toBeEnabled({ timeout: 30000 });
    await payButton.click();

    const confirm = page.locator('[data-testid="price-confirm"]');
    await confirm.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    if (await confirm.isVisible()) await confirm.click();

    await expect
      .poll(() => page.frames().some((frame) => frame.url().includes('razorpay')), {
        timeout: 30000,
        intervals: [500],
      })
      .toBe(true);
    const checkoutFrame = page.frames().find((frame) => frame.url().includes('razorpay'));
    expect(checkoutFrame).toBeTruthy();
    const frame = checkoutFrame!;

    const appsUpi = frame.getByRole('button', { name: 'Apps & UPI ID', exact: true }).first();
    await expect(appsUpi).toBeVisible({ timeout: 20000 });
    await appsUpi.click();

    const vpa = frame.locator('input[name="vpa"]');
    await expect(vpa).toBeVisible({ timeout: 15000 });
    await vpa.fill('success@razorpay');
    await frame.getByRole('button', { name: 'Continue', exact: true }).last().click();

    await page.waitForURL(/\/checkout\/success/, { timeout: 90000 });
    const orderIdFromUrl = new URL(page.url()).searchParams.get('order_id');
    expect(orderIdFromUrl).toBeTruthy();
    orderId = orderIdFromUrl!;

    await expect.poll(async () => (await readOrder(orderId!))?.payment_status, { timeout: 30000 }).toBe('paid');
    const paidRow = await readOrder(orderId);
    expect(paidRow?.order_status).toBe('confirmed');
    expect(paidRow?.razorpay_payment_id).toMatch(/^pay_/);
    expect(paidRow?.razorpay_order_id).toMatch(/^order_/);

    const payment = await razorpayGet<RazorpayPayment>(`/payments/${paidRow!.razorpay_payment_id}`);
    expect(payment.status).toBe('captured');
    expect(payment.order_id).toBe(paidRow!.razorpay_order_id);
    expect(payment.amount).toBe(Math.round(Number(paidRow!.total_amount) * 100));

    const { error: resetError } = await supabase
      .from('orders')
      .update({ payment_status: 'pending', order_status: 'created', razorpay_payment_id: null })
      .eq('id', orderId);
    expect(resetError, resetError?.message).toBeNull();

    const eventBody = JSON.stringify({
      entity: 'event',
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: payment.id,
            order_id: payment.order_id,
            status: 'captured',
            amount: payment.amount,
            currency: 'INR',
          },
        },
      },
    });
    const signature = createHmac('sha256', RAZORPAY_WEBHOOK_SECRET).update(eventBody).digest('hex');
    const hookRes = await page.request.post('http://localhost:3000/api/webhook/razorpay', {
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': signature,
        'x-razorpay-event-id': `evt_e2e_${Date.now()}`,
      },
      data: eventBody,
    });
    expect(hookRes.status()).toBe(200);
    expect(await hookRes.json()).toMatchObject({ received: true });

    await expect.poll(async () => (await readOrder(orderId!))?.payment_status, { timeout: 30000 }).toBe('paid');
    const hookedRow = await readOrder(orderId);
    expect(hookedRow?.order_status).toBe('confirmed');
    expect(hookedRow?.razorpay_payment_id).toBe(payment.id);

    await setCustomerSession(page, phone, [orderId]);
    await page.goto(`/track/order/${orderId}`);
    const cancelButton = page.getByRole('button', { name: 'Cancel Order' }).first();
    await expect(cancelButton).toBeVisible({ timeout: 30000 });
    await cancelButton.click();

    const reason = page.locator('textarea[placeholder^="E.g. ordered wrong items"]');
    await expect(reason).toBeVisible({ timeout: 15000 });
    await reason.fill('E2E UPI refund proof');
    await page.getByRole('button', { name: 'Yes, Cancel Order' }).click();

    await expect.poll(async () => (await readOrder(orderId!))?.order_status, { timeout: 60000 }).toBe('cancelled');
    const cancelledRow = await readOrder(orderId);
    const refundAmount = Number(cancelledRow?.cancellation_refund_amount ?? 0);
    expect(refundAmount).toBeGreaterThan(0);
    await expect
      .poll(async () => (await readOrder(orderId!))?.payment_status, { timeout: 60000, intervals: [1000] })
      .toMatch(/refunded|refund_processing/);

    await expect
      .poll(
        async () => (await razorpayGet<RazorpayRefundList>(`/payments/${payment.id}/refunds`)).items.length,
        { timeout: 60000, intervals: [1000] },
      )
      .toBeGreaterThan(0);
    const refunds = await razorpayGet<RazorpayRefundList>(`/payments/${payment.id}/refunds`);
    const refundedPaise = refunds.items.reduce((sum, refund) => sum + refund.amount, 0);
    expect(refundedPaise).toBe(Math.round(refundAmount * 100));

    const refundedPayment = await razorpayGet<RazorpayPayment>(`/payments/${payment.id}`);
    expect(refundedPayment.amount_refunded).toBe(refundedPaise);

    await context.close();
  });
});
