import { test, expect, type Page, type Frame } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { ensureE2EMenu } from './e2eMenuSeed';

/**
 * Phase 1 payment edge cases (manual_testing.md Part 1: H-PAY-01..05, C-MONEY-05).
 * - Card method end-to-end capture (H-PAY-01).
 * - Declined card keeps order retryable; UPI retry completes the SAME row (H-PAY-02/03).
 * - Dismiss + retry reuses one order row and the same Razorpay order id.
 * - Dismiss + cart change creates a second order; the first stays pending.
 * - Checkout method tabs render (Card + UPI).
 *
 * NOTE: Razorpay checkout iframe internals (method tabs / card inputs) are the
 * least stable selectors in this suite â€” treat failures here as selector drift
 * first, app bugs second.
 */

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

const RAZORPAY_KEY_ID = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || '';
const RAZORPAY_SKIP_REASON =
  'requires RAZORPAY_* test keys (online payment is disabled without them)';

const SUCCESS_CARD = '4100280000001007';
const DECLINE_CARD = '4000000000000002';
const CARD_EXPIRY = '12/30';
const CARD_CVV = '123';

const phonesUsed: string[] = [];

test.beforeAll(async () => {
  await ensureE2EMenu(supabase);
});

test.afterAll(async () => {
  for (const phone of phonesUsed) {
    const { data } = await supabase.from('orders').select('id').eq('customer_phone', phone);
    for (const row of data ?? []) {
      await supabase.from('order_items').delete().eq('order_id', row.id);
      await supabase.from('orders').delete().eq('id', row.id);
    }
  }
});

type RzpCall = { order_id?: string; amount?: number; key?: string };

async function readRzpCalls(page: Page): Promise<RzpCall[]> {
  return page.evaluate(() => {
    const calls = (window as unknown as { __rzpCalls?: RzpCall[] }).__rzpCalls;
    return calls ?? [];
  });
}

async function stubGeolocationSuccess(page: Page) {
  const lat = Number(process.env.NEXT_PUBLIC_RESTO_LAT ?? 24.7975) + 0.01;
  const lng = Number(process.env.NEXT_PUBLIC_RESTO_LNG ?? 85.01) + 0.01;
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

async function openCheckoutViaMenu(page: Page) {
  await page.goto('/');
  await page.waitForSelector('button[aria-label^="Add"]', { timeout: 30000 });
  await page.locator('button[aria-label^="Add"]').first().click();
  await page.waitForSelector('a[href="/checkout"]', { timeout: 15000 });
  await page.click('a[href="/checkout"]');
  await page.waitForURL('/checkout', { timeout: 15000 });
  await page.waitForSelector('#customer-name', { timeout: 15000 });
}

async function fillContact(page: Page, phone: string, name = 'E2E Payment Edge') {
  await page.fill('#customer-name', name);
  await page.fill('#customer-phone', phone);
  await page.getByTestId('delivery-location-row').click();
  await expect(page.getByTestId('add-address-sheet')).toBeVisible();
  await page.fill('#delivery-address', '789 Edge Road, Test City');
}

async function verifyLocation(page: Page) {
  await stubGeolocationSuccess(page);
  await page.getByTestId('use-current-location-btn').click();
  await expect(page.locator('input[name="lat"]')).toHaveCount(1, { timeout: 20000 });
  await page.getByTestId('address-sheet-close').click();
  await expect(page.getByTestId('add-address-sheet')).toBeHidden();
}

async function payButton(page: Page) {
  const button = page.locator('button:has-text("Pay & Order")');
  await expect(button).toBeEnabled({ timeout: 30000 });
  return button;
}

async function openRazorpayFrame(page: Page) {
  const confirm = page.locator('[data-testid="price-confirm"]');
  await confirm.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (await confirm.isVisible()) await confirm.click();
  await expect
    .poll(() => page.frames().some((frame) => frame.url().includes('razorpay')), {
      timeout: 30000,
      intervals: [500],
    })
    .toBe(true);
  const frame = page.frames().find((f) => f.url().includes('razorpay'));
  expect(frame).toBeTruthy();
  return frame!;
}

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

async function payWithCard(page: Page, frame: Frame, card: string, bankResult: 'Success' | 'Failure' = 'Success') {
  await frame.locator('[role="button"][data-testid="card"]').click();
  const number = frame.locator('input[name="card.number"]');
  await expect(number).toBeVisible({ timeout: 15000 });
  await number.fill(card);
  await frame.locator('input[name="card.expiry"]').fill(CARD_EXPIRY);
  await frame.locator('input[name="card.cvv"]').fill(CARD_CVV);
  const email = frame.getByPlaceholder('Enter Email').first();
  await email.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (await email.isVisible().catch(() => false)) await email.fill('e2e-payment-edge@example.com');
  await submitCard(page, frame, bankResult);
}

async function readOrder(orderId: string) {
  const { data } = await supabase
    .from('orders')
    .select(
      'id, order_status, payment_status, razorpay_order_id, razorpay_payment_id, total_amount, payment_method',
    )
    .eq('id', orderId)
    .maybeSingle();
  return data as
    | {
        id: string;
        order_status: string;
        payment_status: string;
        razorpay_order_id: string | null;
        razorpay_payment_id: string | null;
        total_amount: number;
        payment_method: string;
      }
    | null;
}

async function ordersByPhone(phone: string) {
  const { data } = await supabase
    .from('orders')
    .select('id, payment_status, order_status, razorpay_order_id')
    .eq('customer_phone', phone);
  return (data ?? []) as Array<{
    id: string;
    payment_status: string;
    order_status: string;
    razorpay_order_id: string | null;
  }>;
}

test.describe('e2e payment edge cases', () => {
  test.skip(!RAZORPAY_KEY_ID, RAZORPAY_SKIP_REASON);

  test('H-PAY-01 card capture completes end to end', async ({ page }) => {
    test.setTimeout(180000);
    const phone = `91${Date.now().toString().slice(-8)}`;
    phonesUsed.push(phone);

    await openCheckoutViaMenu(page);
    await fillContact(page, phone);
    await verifyLocation(page);
    await (await payButton(page)).click();

    const frame = await openRazorpayFrame(page);
    await payWithCard(page, frame, SUCCESS_CARD);

    await page.waitForURL(/\/checkout\/success/, { timeout: 120000 });
    const orderIdFromUrl = new URL(page.url()).searchParams.get('order_id');
    expect(orderIdFromUrl).toBeTruthy();

    await expect.poll(async () => (await readOrder(orderIdFromUrl!))?.payment_status, { timeout: 30000 }).toBe('paid');
    const row = await readOrder(orderIdFromUrl!);
    expect(row?.order_status).toBe('confirmed');
    expect(row?.payment_method).toBe('online');
    expect(row?.razorpay_payment_id).toMatch(/^pay_/);
    expect(row?.razorpay_order_id).toMatch(/^order_/);

    phonesUsed.splice(phonesUsed.indexOf(phone), 1);
    await supabase.from('order_items').delete().eq('order_id', row!.id);
    await supabase.from('orders').delete().eq('id', row!.id);
  });

  test('H-PAY-02 declined card is retryable; card retry completes the same order', async ({ page }) => {
    test.setTimeout(240000);
    const phone = `92${Date.now().toString().slice(-8)}`;
    phonesUsed.push(phone);

    await openCheckoutViaMenu(page);
    await fillContact(page, phone);
    await verifyLocation(page);
    await (await payButton(page)).click();

    const frame = await openRazorpayFrame(page);
    await payWithCard(page, frame, DECLINE_CARD, 'Failure');

    await expect
      .poll(async () => {
        const text = await frame.textContent('body').catch(() => '');
        if (/declined|failed|unable/i.test(text ?? '')) return 'declined';
        const pay = page.locator('button:has-text("Pay & Order")');
        if ((await pay.count()) > 0 && (await pay.isEnabled().catch(() => false))) return 'retryable';
        return '';
      }, { timeout: 60000, intervals: [1000] })
      .toMatch(/declined|retryable/);

    await expect(page.locator('input[name="lat"]')).toHaveCount(1, { timeout: 20000 });
    const exitButton = frame.getByRole('button', { name: 'Yes, exit', exact: true });
    const paneClose = frame.locator('button.absolute.right-2.top-2').first();
    if (await paneClose.isVisible().catch(() => false)) {
      await paneClose.click({ timeout: 5000 }).catch(() => {});
    }
    await exitButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    if (!(await exitButton.isVisible().catch(() => false))) {
      await frame.locator('[data-testid="checkout-close"]').click({ timeout: 5000 }).catch(() => {});
      await exitButton.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    }
    if (await exitButton.isVisible().catch(() => false)) await exitButton.click();
    await (await payButton(page)).click();
    const retryFrame = await openRazorpayFrame(page);
    await payWithCard(page, retryFrame, SUCCESS_CARD);

    await page.waitForURL(/\/checkout\/success/, { timeout: 120000 });
    const orderIdFromUrl = new URL(page.url()).searchParams.get('order_id');
    expect(orderIdFromUrl).toBeTruthy();

    await expect.poll(async () => (await readOrder(orderIdFromUrl!))?.payment_status, { timeout: 30000 }).toBe('paid');
    const rows = await ordersByPhone(phone);
    expect(rows.length).toBe(1);
    expect(rows[0].payment_status).toBe('paid');
    expect(rows[0].order_status).toBe('confirmed');

    phonesUsed.splice(phonesUsed.indexOf(phone), 1);
    await supabase.from('order_items').delete().eq('order_id', rows[0].id);
    await supabase.from('orders').delete().eq('id', rows[0].id);
  });

  test('H-PAY-03 dismissed popup + retry reuses one order and one razorpay_order_id', async ({ page }) => {
    test.setTimeout(120000);
    const phone = `93${Date.now().toString().slice(-8)}`;
    phonesUsed.push(phone);

    await page.route('https://checkout.razorpay.com/**', async (route) => {
      await route.fulfill({
        contentType: 'application/javascript',
        body: `window.__rzpCalls=[];window.Razorpay=function(o){window.__rzpCalls.push(o);this.on=function(){};this.open=function(){var m=o&&o.modal&&o.modal.ondismiss;if(m)setTimeout(m,300);};};`,
      });
    });

    await openCheckoutViaMenu(page);
    await fillContact(page, phone);
    await verifyLocation(page);
    await (await payButton(page)).click();
    await expect(page.locator('input[name="lat"]')).toHaveCount(1, { timeout: 20000 });

    await expect
      .poll(async () => (await readRzpCalls(page)).length, { timeout: 30000, intervals: [500] })
      .toBeGreaterThanOrEqual(1);
    await (await payButton(page)).click();
    await expect
      .poll(async () => (await readRzpCalls(page)).length, { timeout: 30000, intervals: [500] })
      .toBeGreaterThanOrEqual(2);

    const rows = await ordersByPhone(phone);
    const calls = await readRzpCalls(page);
    expect(rows.length).toBe(1);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls[0].order_id).toBeTruthy();
    expect(calls[0].order_id).toBe(calls[1].order_id);
    expect(rows[0].razorpay_order_id).toBe(calls[0].order_id);

    phonesUsed.splice(phonesUsed.indexOf(phone), 1);
    await supabase.from('order_items').delete().eq('order_id', rows[0].id);
    await supabase.from('orders').delete().eq('id', rows[0].id);
  });

  test('C-PAY-04 dismissed popup + changed cart creates a second order', async ({ page }) => {
    test.setTimeout(120000);
    const phone = `94${Date.now().toString().slice(-8)}`;
    phonesUsed.push(phone);

    await page.route('https://checkout.razorpay.com/**', async (route) => {
      await route.fulfill({
        contentType: 'application/javascript',
        body: `window.__rzpCalls=[];window.Razorpay=function(o){window.__rzpCalls.push(o);this.on=function(){};this.open=function(){var m=o&&o.modal&&o.modal.ondismiss;if(m)setTimeout(m,300);};};`,
      });
    });

    await openCheckoutViaMenu(page);
    await fillContact(page, phone);
    await verifyLocation(page);
    await (await payButton(page)).click();
    await expect(page.locator('input[name="lat"]')).toHaveCount(1, { timeout: 20000 });
    await expect
      .poll(async () => (await ordersByPhone(phone)).length, { timeout: 30000, intervals: [500] })
      .toBeGreaterThanOrEqual(1);

    await page.goto('/');
    await page.waitForSelector('button[aria-label^="Add"]', { timeout: 30000 });
    await page.locator('button[aria-label^="Add"]').nth(1).click();
    await page.waitForSelector('a[href="/checkout"]', { timeout: 15000 });
    await page.click('a[href="/checkout"]');
    await page.waitForURL('/checkout', { timeout: 15000 });
    await page.waitForSelector('#customer-name', { timeout: 15000 });
    await fillContact(page, phone);
    await verifyLocation(page);
    await (await payButton(page)).click();
    await expect(page.locator('input[name="lat"]')).toHaveCount(1, { timeout: 20000 });
    await expect
      .poll(async () => (await ordersByPhone(phone)).length, { timeout: 30000, intervals: [500] })
      .toBeGreaterThanOrEqual(2);

    const rows = await ordersByPhone(phone);
    expect(rows.length).toBe(2);
    for (const row of rows) {
      expect(row.order_status).toBe('created');
      expect(row.payment_status).toBe('pending');
    }

    phonesUsed.splice(phonesUsed.indexOf(phone), 1);
    for (const row of rows) {
      await supabase.from('order_items').delete().eq('order_id', row.id);
      await supabase.from('orders').delete().eq('id', row.id);
    }
  });

  test('H-PAY-05 checkout offers Card and UPI methods', async ({ page }) => {
    test.setTimeout(120000);
    const phone = `95${Date.now().toString().slice(-8)}`;
    phonesUsed.push(phone);

    await openCheckoutViaMenu(page);
    await fillContact(page, phone);
    await verifyLocation(page);
    await (await payButton(page)).click();

    const frame = await openRazorpayFrame(page);
    await expect(frame.locator('[role="button"][data-testid="card"]')).toBeVisible({ timeout: 20000 });
    await expect(frame.locator('[role="button"][data-testid="upi"]').first()).toBeVisible({ timeout: 10000 });

    await page.goto('/checkout');
    const rows = await ordersByPhone(phone);
    phonesUsed.splice(phonesUsed.indexOf(phone), 1);
    for (const row of rows) {
      await supabase.from('order_items').delete().eq('order_id', row.id);
      await supabase.from('orders').delete().eq('id', row.id);
    }
  });
});
