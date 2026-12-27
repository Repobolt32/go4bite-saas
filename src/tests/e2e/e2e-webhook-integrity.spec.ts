import { test, expect, type Page, type Frame } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { createHmac } from 'node:crypto';

/**
 * Phase 3 webhook integrity (manual_testing.md Part 2: C-MONEY-01..03).
 * One real test-mode UPI capture primes a provider payment; every other
 * scenario replays synthetic signed events against that order row.
 * The rate-limit probe runs LAST because unsigned posts share the same
 * untrusted-IP bucket as the signed requests above it.
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const RAZORPAY_TEST_MODE = RAZORPAY_KEY_ID.startsWith('rzp_test_');
const WEBHOOK_URL = 'http://localhost:3000/api/webhook/razorpay';

const SUCCESS_CARD = '4100280000001007';
const CARD_EXPIRY = '12/30';
const CARD_CVV = '123';

async function submitCard(page: Page, frame: Frame, bankResult: 'Success' | 'Failure') {
  let popup: Page | null = null;
  page.waitForEvent('popup', { timeout: 45000 }).then((p) => { popup = p; }).catch(() => {});
  await frame.getByRole('button', { name: 'Continue', exact: true }).last().click();
  const maybeLater = frame.getByRole('button', { name: 'Maybe later' }).first();
  await maybeLater.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  if (await maybeLater.isVisible().catch(() => false)) await maybeLater.click();
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    if (popup) {
      const popupButton = popup.getByRole('button', { name: bankResult, exact: true }).first();
      if (await popupButton.isVisible().catch(() => false)) {
        await popupButton.click();
        return;
      }
    }
    for (const candidate of page.frames()) {
      const bankButton = candidate.getByRole('button', { name: bankResult, exact: true }).first();
      if (await bankButton.isVisible().catch(() => false)) {
        await bankButton.click();
        return;
      }
    }
    await page.waitForTimeout(500);
  }
}

async function payWithCard(page: Page, frame: Frame, card: string = SUCCESS_CARD, bankResult: 'Success' | 'Failure' = 'Success') {
  await frame.locator('[role="button"][data-testid="card"]').click();
  const number = frame.locator('input[name="card.number"]');
  await expect(number).toBeVisible({ timeout: 15000 });
  await number.fill(card);
  await frame.locator('input[name="card.expiry"]').fill(CARD_EXPIRY);
  await frame.locator('input[name="card.cvv"]').fill(CARD_CVV);
  const email = frame.getByPlaceholder('Enter Email').first();
  await email.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (await email.isVisible().catch(() => false)) await email.fill('e2e-webhook@example.com');
  await submitCard(page, frame, bankResult);
}

const RESTO_LAT = Number(process.env.NEXT_PUBLIC_RESTO_LAT || 24.7975);
const RESTO_LNG = Number(process.env.NEXT_PUBLIC_RESTO_LNG || 85.01);

let orderId: string | null = null;
let rzpOrderId: string | null = null;
let paymentId: string | null = null;
let paymentAmountPaise = 0;

type OrderRow = {
  order_status: string;
  payment_status: string;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  total_amount: number;
  cancelled_by: string | null;
};

function razorpayAuth(): string {
  return `Basic ${Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64')}`;
}

function sign(body: string): string {
  return createHmac('sha256', RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex');
}

function capturedEventBody(paymentIdVal: string, rzpOrder: string, amountPaise: number): string {
  return JSON.stringify({
    entity: 'event',
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: paymentIdVal,
          order_id: rzpOrder,
          status: 'captured',
          amount: amountPaise,
          currency: 'INR',
        },
      },
    },
  });
}

async function postWebhook(body: string, eventId: string, includeSignature = true) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-razorpay-event-id': eventId,
  };
  if (includeSignature) headers['x-razorpay-signature'] = sign(body);
  const res = await fetch(WEBHOOK_URL, { method: 'POST', headers, body });
  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    json = {};
  }
  return { status: res.status, json };
}

async function readOrder(): Promise<OrderRow | null> {
  const { data } = await supabase
    .from('orders')
    .select(
      'order_status, payment_status, razorpay_order_id, razorpay_payment_id, total_amount, cancelled_by',
    )
    .eq('id', orderId!)
    .single();
  return (data as OrderRow | null) ?? null;
}

async function patchOrder(patch: Partial<OrderRow>) {
  const { error } = await supabase.from('orders').update(patch).eq('id', orderId!);
  expect(error, error?.message).toBeNull();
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
    [RESTO_LAT + 0.01, RESTO_LNG] as const,
  );
}

test.describe.serial('e2e webhook integrity', () => {
  test.skip(!RAZORPAY_TEST_MODE, 'Razorpay test keys are not configured');
  test.skip(!RAZORPAY_WEBHOOK_SECRET, 'Razorpay webhook secret is not configured');

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(300000);
    const context = await browser.newContext({
      geolocation: { latitude: RESTO_LAT + 0.01, longitude: RESTO_LNG },
      permissions: ['geolocation'],
    });
    const page = await context.newPage();

    const phone = `96${Date.now().toString().slice(-8)}`;
    await page.goto('/');
    await page.waitForSelector('button[aria-label^="Add"]', { timeout: 30000 });
    await page.locator('button[aria-label^="Add"]').first().click();
    await page.waitForSelector('a[href="/checkout"]', { timeout: 15000 });
    await page.click('a[href="/checkout"]');
    await page.waitForURL('/checkout', { timeout: 15000 });
    await page.waitForSelector('#customer-name', { timeout: 15000 });
    await page.fill('#customer-name', 'E2E Webhook Integrity');
    await page.fill('#customer-phone', phone);
    await page.getByTestId('delivery-location-row').click();
    await expect(page.getByTestId('add-address-sheet')).toBeVisible();
    await page.fill('#delivery-address', '9 Webhook Way, Test City');
    await stubGeolocation(page);
    await page.getByTestId('use-current-location-btn').click();
    await expect(page.locator('input[name="lat"]')).toHaveCount(1, { timeout: 20000 });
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
    const frame = page.frames().find((f) => f.url().includes('razorpay'))!;
    await payWithCard(page, frame);

    await page.waitForURL(/\/checkout\/success/, { timeout: 120000 });
    orderId = new URL(page.url()).searchParams.get('order_id');
    expect(orderId).toBeTruthy();
    await context.close();

    const row = await readOrder();
    rzpOrderId = row!.razorpay_order_id;
    expect(rzpOrderId).toMatch(/^order_/);

    const res = await fetch(`https://api.razorpay.com/v1/orders/${rzpOrderId}/payments`, {
      headers: { Authorization: razorpayAuth() },
    });
    expect(res.ok).toBe(true);
    const list = (await res.json()) as {
      items: Array<{ id: string; order_id: string; amount: number; status: string }>;
    };
    const captured = list.items.find((p) => p.status === 'captured');
    expect(captured, 'captured payment for primed order').toBeTruthy();
    paymentId = captured!.id;
    paymentAmountPaise = captured!.amount;
    expect(Math.round(Number(row!.total_amount) * 100)).toBe(paymentAmountPaise);

    await patchOrder({ payment_status: 'pending', order_status: 'created', razorpay_payment_id: null });
  });

  test.afterAll(async () => {
    if (orderId) {
      await supabase.from('order_items').delete().eq('order_id', orderId);
      await supabase.from('orders').delete().eq('id', orderId);
    }
    await supabase.from('webhook_events').delete().like('event_id', 'e2e_wh_%');
  });

  test('C-MONEY-02 signed capture updates order and records event', async () => {
    const eventId = `e2e_wh_capture_${Date.now()}`;
    const body = capturedEventBody(paymentId!, rzpOrderId!, paymentAmountPaise);
    const { status, json } = await postWebhook(body, eventId);
    expect(status).toBe(200);
    expect(json).toMatchObject({ received: true });

    await expect.poll(async () => (await readOrder())?.payment_status, { timeout: 30000 }).toBe('paid');
    const row = await readOrder();
    expect(row?.order_status).toBe('confirmed');
    expect(row?.razorpay_payment_id).toBe(paymentId);

    const { data: hook } = await supabase
      .from('webhook_events')
      .select('event_id, status')
      .eq('event_id', eventId)
      .maybeSingle();
    expect(hook?.status).toBe('processed');
  });

  test('C-MONEY-03 duplicate event id is deduped', async () => {
    const eventId = `e2e_wh_dedupe_${Date.now()}`;
    const body = capturedEventBody(paymentId!, rzpOrderId!, paymentAmountPaise);
    const first = await postWebhook(body, eventId);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ received: true });
    expect(first.json.duplicate).toBeFalsy();

    await patchOrder({ payment_status: 'pending', order_status: 'created', razorpay_payment_id: null });

    const replay = await postWebhook(body, eventId);
    expect(replay.status).toBe(200);
    expect(replay.json).toMatchObject({ received: true, duplicate: true });
    expect((await readOrder())?.payment_status).toBe('pending');
  });

  test('C-SEC-02 unsigned / bad signature / missing event id / malformed JSON are rejected', async () => {
    const body = capturedEventBody(paymentId!, rzpOrderId!, paymentAmountPaise);

    const unsigned = await postWebhook(body, `e2e_wh_unsigned_${Date.now()}`, false);
    expect(unsigned.status).toBe(400);

    const bad = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': 'deadbeef'.repeat(8),
        'x-razorpay-event-id': `e2e_wh_bad_${Date.now()}`,
      },
      body,
    });
    expect(bad.status).toBe(400);

    const noEventId = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-razorpay-signature': sign(body) },
      body,
    });
    expect(noEventId.status).toBe(400);

    const malformed = 'not-json-at-all';
    const malformedRes = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': sign(malformed),
        'x-razorpay-event-id': `e2e_wh_mal_${Date.now()}`,
      },
      body: malformed,
    });
    expect(malformedRes.status).toBe(400);
  });

  test('C-MONEY-01 forged event for unknown order fails loudly', async () => {
    const forgedBody = capturedEventBody('pay_e2e_forged', 'order_e2e_unknown', 50000);
    const { status } = await postWebhook(forgedBody, `e2e_wh_forged_${Date.now()}`);
    expect(status).toBeGreaterThanOrEqual(500);
  });

  test('C-MONEY-04 amount mismatch flags requires_refund', async () => {
    const mismatchTotal = paymentAmountPaise / 100 + 50;
    await patchOrder({
      total_amount: mismatchTotal,
      payment_status: 'pending',
      order_status: 'created',
      razorpay_payment_id: null,
    });

    const body = capturedEventBody(paymentId!, rzpOrderId!, paymentAmountPaise);
    const { status, json } = await postWebhook(body, `e2e_wh_mismatch_${Date.now()}`);
    expect(status).toBe(200);
    expect(json).toMatchObject({ received: true });

    await expect.poll(async () => (await readOrder())?.payment_status, { timeout: 30000 }).toBe('requires_refund');
    expect((await readOrder())?.razorpay_payment_id).toBe(paymentId);
  });

  test('C-MONEY-05 late capture revives an auto-cancelled order', async () => {
    await patchOrder({
      total_amount: paymentAmountPaise / 100,
      payment_status: 'failed',
      order_status: 'cancelled',
      cancelled_by: 'auto',
      razorpay_payment_id: null,
    });

    const body = capturedEventBody(paymentId!, rzpOrderId!, paymentAmountPaise);
    const { status } = await postWebhook(body, `e2e_wh_revive_${Date.now()}`);
    expect(status).toBe(200);

    await expect.poll(async () => (await readOrder())?.payment_status, { timeout: 30000 }).toBe('paid');
    const row = await readOrder();
    expect(row?.order_status).toBe('confirmed');
    expect(row?.cancelled_by).toBeNull();
  });

  test('C-MONEY-04b capture on owner-cancelled order keeps requires_refund', async () => {
    await patchOrder({
      payment_status: 'pending',
      order_status: 'cancelled',
      cancelled_by: 'owner',
      razorpay_payment_id: null,
    });

    const body = capturedEventBody(paymentId!, rzpOrderId!, paymentAmountPaise);
    const { status } = await postWebhook(body, `e2e_wh_owner_${Date.now()}`);
    expect(status).toBe(200);

    await expect.poll(async () => (await readOrder())?.payment_status, { timeout: 30000 }).toBe('requires_refund');
  });

  test('C-SEC-03 webhook rate limit returns 429 under flood', async () => {
    const unsignedBody = capturedEventBody(paymentId!, rzpOrderId!, paymentAmountPaise);
    const results: number[] = [];
    for (let i = 0; i < 13; i++) {
      const batch = Array.from({ length: 10 }, (_, j) =>
        fetch(WEBHOOK_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-razorpay-event-id': `e2e_wh_flood_${Date.now()}_${i}_${j}`,
          },
          body: unsignedBody,
        }).then((r) => r.status),
      );
      results.push(...(await Promise.all(batch)));
      if (results.filter((s) => s === 429).length > 0) break;
    }
    expect(results.filter((s) => s === 429).length).toBeGreaterThan(0);
  });
});
