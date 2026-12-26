import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { OrderInput } from '@/app/actions/orderActions';

/**
 * Failure-path sweep (mock-only, no fixes).
 * Encodes the SHOULD-BE contract from failure-path-test-plan.md.
 * PASS = traced clean. FAIL = suspected bug (report, don't fix).
 *
 * Batch: 2.2, 2.4a, 2.4b, 2.3, 3.4, 5.3, 6.2, 6.4, 6.5, 5.1, 3.2
 */

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const auth = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
  verifyRiderToken: vi.fn(),
  verifyRiderSession: vi.fn(),
  signRiderSession: vi.fn(),
}));
const sigVerify = vi.hoisted(() => ({ validate: vi.fn(() => true) }));
const razorpayPkg = vi.hoisted(() => ({
  validateWebhookSignature: vi.fn(() => true),
  fetch: vi.fn(),
  refund: vi.fn(),
  fetchMultipleRefund: vi.fn(async () => ({ items: [] as Array<{ status?: string; amount?: number }> })),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from, rpc: db.rpc },
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: auth.verifyAdminSession,
  verifyCustomerSession: auth.verifyCustomerSession,
  signCustomerSession: auth.signCustomerSession,
  verifyRiderToken: auth.verifyRiderToken,
  verifyRiderSession: auth.verifyRiderSession,
  signRiderSession: auth.signRiderSession,
}));

vi.mock('razorpay/dist/utils/razorpay-utils', () => ({
  validatePaymentVerification: sigVerify.validate,
}));

vi.mock('razorpay', () => {
  class MockRazorpay {
    static validateWebhookSignature = razorpayPkg.validateWebhookSignature;
    payments = { fetch: razorpayPkg.fetch, refund: razorpayPkg.refund, fetchMultipleRefund: razorpayPkg.fetchMultipleRefund };
    orders = { create: vi.fn(), fetch: vi.fn() };
  }
  return { default: MockRazorpay };
});

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), unstable_cache: (fn: unknown) => fn }));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ set: vi.fn(), get: vi.fn(), delete: vi.fn() }),
}));

const credMocks = vi.hoisted(() => ({
  getDeploymentTenantId: vi.fn(async (): Promise<string | null> => '11111111-1111-4111-8111-111111111111'),
  resolveRazorpayCredentials: vi.fn(async () => ({
    keyId: 'rzp_test_unit',
    keySecret: 'test_secret',
    webhookSecret: 'whsec_test',
  })),
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  PaymentTenantError: class PaymentTenantError extends Error {
    constructor(m: string) {
      super(m);
      this.name = 'PaymentTenantError';
    }
  },
  getDeploymentTenantId: credMocks.getDeploymentTenantId,
  resolveRazorpayCredentials: credMocks.resolveRazorpayCredentials,
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

import { createOrder, verifyPaymentSignature } from '@/app/actions/orderActions';
import { acceptOrder, updateLocation, getRiderStats } from '@/app/actions/riderActions';
import { getOrderById, getOrdersByPhone, getRiderLocationForOrder } from '@/app/actions/trackActions';

type Row = Record<string, unknown>;

const DEPLOYMENT_TENANT_ID = '11111111-1111-4111-8111-111111111111';

let currentOrder: Row | null = null;
let currentRider: Row | null = null;
let currentMenuItems: Row[] = [];
let currentOffers: Row[] = [];
let currentSettings: Row | null = null;
let currentAppSettings: Row | null = null;
let rpcOrderData: Row[] = [];
let rpcNextId = 0;
const eqCalls: { table: string; col: string; val: unknown }[] = [];
const notCalls: { table: string; col: string; op: string; val: unknown }[] = [];

type Chain = {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  in: ReturnType<typeof vi.fn>;
  neq: ReturnType<typeof vi.fn>;
  not: ReturnType<typeof vi.fn>;
  is: ReturnType<typeof vi.fn>;
  gte: ReturnType<typeof vi.fn>;
  lt: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
  then: (resolve: (v: unknown) => void) => void;
};

function tableData(table: string): unknown {
  if (table === 'offers') return currentOffers;
  return [];
}

/** Table-routed chainable + awaitable fake. */
function tableChain(table: string): Chain {
  const q = {} as Chain;
  q.select = vi.fn().mockReturnValue(q);
  q.eq = vi.fn().mockImplementation((col: string, val: unknown) => {
    eqCalls.push({ table, col, val });
    return q;
  });
  q.neq = vi.fn().mockReturnValue(q);
  q.not = vi.fn().mockImplementation((col: string, op: string, val: unknown) => {
    notCalls.push({ table, col, op, val });
    return q;
  });
  q.is = vi.fn().mockReturnValue(q);
  q.gte = vi.fn().mockReturnValue(q);
  q.lt = vi.fn().mockReturnValue(q);
  q.update = vi.fn().mockReturnValue(q);
  q.insert = vi.fn().mockReturnValue(q);
  q.maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
  if (table === 'menu_items') {
    q.in = vi.fn().mockResolvedValue({ data: currentMenuItems, error: null });
  } else {
    q.in = vi.fn().mockReturnValue(q);
  }
  q.single = vi.fn().mockImplementation(() => {
    if (table === 'riders') {
      return Promise.resolve({
        data: currentRider
          ? {
              // S2-03: every rider action resolves the active membership
              // tenant; the fake mirrors the one-active-membership reality.
              rider_memberships: [
                { id: 'membership-1', restaurant_id: DEPLOYMENT_TENANT_ID, status: 'active' },
              ],
              ...currentRider,
            }
          : null,
        error: currentRider ? null : { message: 'Not found' },
      });
    }
    if (table === 'restaurant_settings') {
      return Promise.resolve({ data: currentSettings, error: null });
    }
    if (table === 'app_settings') {
      return Promise.resolve({ data: currentAppSettings, error: null });
    }
    return Promise.resolve({
      data: currentOrder
        ? { restaurant_id: DEPLOYMENT_TENANT_ID, ...currentOrder }
        : null,
      error: currentOrder ? null : { message: 'Not found' },
    });
  });
  // await from(...).select().eq(...) without .single() (offers path)
  q.then = (resolve: (v: unknown) => void) => {
    resolve({ data: tableData(table), error: null });
  };
  return q;
}

const VALID_RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const VALID_ORDER_ID = '11111111-1111-4111-8111-111111111111';
const VALID_RIDER_2 = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';

function orderInput(overrides: Partial<OrderInput> = {}): OrderInput {
  return {
    customer_name: 'Test User',
    customer_phone: '1234567890',
    delivery_address: '123 Test St, Test City',
    items: [{ id: 'item1', name: 'Paneer Tikka', price: 200, quantity: 1 }],
    total_amount: 200,
    payment_method: 'cod',
    lat: 24.79,
    lng: 85.01,
    ...overrides,
  } as unknown as OrderInput;
}

beforeEach(() => {
  currentOrder = null;
  currentRider = null;
  currentMenuItems = [];
  currentOffers = [];
  currentSettings = { min_order_amount: 0, open_time: null, close_time: null };
  currentAppSettings = { delivery_enabled: true, max_delivery_radius: 10 };
  rpcOrderData = [];
  rpcNextId = 0;
  eqCalls.length = 0;
  notCalls.length = 0;
  db.from.mockReset();
  db.rpc.mockReset();
  razorpayPkg.fetch.mockReset();
  razorpayPkg.fetch.mockResolvedValue({ id: 'pay_mock', status: 'captured', amount: 45000, amount_refunded: 0 });
  db.from.mockImplementation((table: string) => tableChain(table));
  db.rpc.mockImplementation((_fn: string, args: { p_order: Row }) => {
    rpcNextId += 1;
    rpcOrderData.push(args.p_order);
    return Promise.resolve({ data: `order-mock-${rpcNextId}`, error: null });
  });
  auth.verifyCustomerSession.mockReset();
  auth.verifyCustomerSession.mockResolvedValue({
    success: true,
    session: { phone: '1234567890', orderIds: ['order-1'] },
  });
  auth.signCustomerSession.mockReset();
  auth.signCustomerSession.mockResolvedValue('mock-customer-token');
  auth.verifyRiderToken.mockReset();
  auth.verifyRiderToken.mockResolvedValue({
    success: true,
    session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
  });
  // HUNT-022: verifyRiderExists now gates on admin-or-rider session. Default to
  // no-admin (production: no admin cookie) so rider-token flows pass the gate.
  auth.verifyAdminSession.mockReset();
  auth.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
  sigVerify.validate.mockReset();
  sigVerify.validate.mockReturnValue(true);
  process.env.NEXT_PUBLIC_RESTO_LAT = '24.795';
  process.env.NEXT_PUBLIC_RESTO_LNG = '85.007';
});

describe('2.2 price changed while in cart', () => {
  it('charges the server price (250), not the stale client total (200)', async () => {
    currentMenuItems = [{ id: 'item1', price: 250, name: 'Paneer Tikka' }];
    const result = await createOrder(orderInput({ total_amount: 200 }));
    expect(result.success).toBe(true);
    // subtotal 250 + 2.5 km fee 36 = 286; client-sent 200 must be ignored
    expect((result.data as Row)?.total_amount).toBe(286);
    expect(rpcOrderData).toHaveLength(1);
    expect(rpcOrderData[0].total_amount).toBe(286);
  });
});

describe('2.4 cart tampering', () => {
  it('2.4a ignores client price 1 and charges real price 200', async () => {
    currentMenuItems = [{ id: 'item1', price: 200, name: 'Paneer Tikka' }];
    const result = await createOrder(
      orderInput({
        items: [{ id: 'item1', name: 'Paneer Tikka', price: 1, quantity: 1 }] as unknown as OrderInput['items'],
        total_amount: 1,
      }),
    );
    expect(result.success).toBe(true);
    // 200 + fee 36 = 236
    expect((result.data as Row)?.total_amount).toBe(236);
  });

  it('2.4b rejects absurd quantity 9999', async () => {
    currentMenuItems = [{ id: 'item1', price: 200, name: 'Paneer Tikka' }];
    const result = await createOrder(
      orderInput({
        items: [{ id: 'item1', name: 'Paneer Tikka', price: 200, quantity: 9999 }] as unknown as OrderInput['items'],
        total_amount: 200 * 9999,
      }),
    );
    expect(result.success).toBe(false);
    expect(result.error ?? '').toMatch(/quantity/i);
  });
});

describe('2.3 two customers order the same last item', () => {
  it('both orders recorded atomically with distinct ids, no partial', async () => {
    currentMenuItems = [{ id: 'item1', price: 200, name: 'Paneer Tikka' }];
    const [a, b] = await Promise.all([
      createOrder(orderInput({ customer_phone: '1234567890' })),
      createOrder(orderInput({ customer_phone: '0987654321' })),
    ]);
    // NOTE: both share the same mocked customer session phone; distinct ids prove atomic RPC per order.
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
    expect((a.data as Row)?.id).not.toBe((b.data as Row)?.id);
    expect(rpcOrderData).toHaveLength(2);
  });
});

describe('3.4 payment failed (bank decline)', () => {
  it('invalid signature leaves the order unpaid', async () => {
    sigVerify.validate.mockReturnValue(false);
    currentOrder = {
      id: 'order-1',
      payment_status: 'pending',
      order_status: 'created',
      cancelled_by: null,
      total_amount: 450,
      restaurant_id: null,
      razorpay_order_id: 'rzp_fail',
      customer_phone: '1234567890',
    };
    const updateSpy = vi.fn();
    db.from.mockImplementation((table: string) => {
      const q = tableChain(table);
      if (table === 'orders') q.update = updateSpy.mockReturnValue(q);
      return q;
    });
    const result = await verifyPaymentSignature({
      razorpay_order_id: 'rzp_fail',
      razorpay_payment_id: 'pay_fail',
      razorpay_signature: 'bad-sig',
    });
    expect(result.success).toBe(false);
    expect(result.error ?? '').toMatch(/signature/i);
    expect(updateSpy).not.toHaveBeenCalled();
  });
});

describe('5.3 offers expiring mid-checkout', () => {
  it('expired offer is not applied server-side', async () => {
    currentMenuItems = [{ id: 'item1', price: 200, name: 'Paneer Tikka' }];
    currentOffers = [
      {
        id: 'offer-expired',
        type: 'discount_percent',
        active: true,
        start_time: new Date(Date.now() - 48 * 3600 * 1000).toISOString(),
        end_time: new Date(Date.now() - 3600 * 1000).toISOString(),
        config: { percent: 50, max_amount: 1000 },
      },
    ];
    const result = await createOrder(orderInput({}));
    expect(result.success).toBe(true);
    // no discount: 200 + 36 fee = 236
    expect((result.data as Row)?.total_amount).toBe(236);
    expect(rpcOrderData[0].discount_amount ?? 0).toBe(0);
  });
});

describe('6.2 two riders accept the same order', () => {
  it('second rider gets already-taken', async () => {
    currentRider = { id: VALID_RIDER_2, phone: '8888888888' };
    currentOrder = { rider_id: 'some-other-rider' };
    auth.verifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: VALID_RIDER_2, name: 'Rider Two', phone: '8888888888' },
    });
    const result = await acceptOrder('token-2', VALID_ORDER_ID, VALID_RIDER_2);
    expect(result.success).toBe(false);
    expect(result.error ?? '').toMatch(/already taken|no longer available/i);
  });
});

describe('6.4 rider session expiry mid-shift', () => {
  it('expired token forces re-login, no silent success', async () => {
    auth.verifyRiderToken.mockResolvedValue({ success: false, error: 'Session expired' });
    const result = await updateLocation('expired-token', VALID_RIDER_ID, 24.79, 85.01);
    expect(result.success).toBe(false);
    expect(result.error ?? '').toMatch(/expired|session|login|unauthorized/i);
  });
});

describe('6.5 rider earnings on cancelled orders', () => {
  it('stats queries exclude pre-pickup cancellations and count paid after-pickup cancels in earnings only', async () => {
    currentRider = { id: VALID_RIDER_ID, total_deliveries: 5, total_earnings: 200 };
    eqCalls.length = 0;
    notCalls.length = 0;
    const nowIso = new Date().toISOString();
    const baseImpl = db.from.getMockImplementation()!;
    db.from.mockImplementation((table: string) => {
      const q = tableChain(table);
      if (table === 'orders') {
        let orderStatus: unknown;
        const origEq = q.eq;
        q.eq = vi.fn().mockImplementation((col: string, val: unknown) => {
          if (col === 'order_status') orderStatus = val;
          return origEq(col, val);
        });
        q.then = (resolve: (v: unknown) => void) => {
          if (orderStatus === 'cancelled') {
            resolve({
              data: [
                { rider_earning: 48, cancellation_stage: 3, utf_at: null, updated_at: nowIso },
                { rider_earning: 0, cancellation_stage: 3, utf_at: null, updated_at: nowIso },
                { rider_earning: 35, cancellation_stage: 2, utf_at: null, updated_at: nowIso },
              ],
              error: null,
            });
            return;
          }
          resolve({ data: [], error: null });
        };
      }
      return q;
    });
    const stats = await getRiderStats(VALID_RIDER_ID, 'valid-token');
    db.from.mockImplementation(baseImpl);

    const statusFilters = eqCalls.filter((c) => c.table === 'orders' && c.col === 'order_status');
    expect(statusFilters.map((f) => f.val)).toEqual(['delivered', 'cancelled']);
    expect(notCalls).toContainEqual({
      table: 'orders',
      col: 'cancellation_stage',
      op: 'is',
      val: null,
    });
    expect(stats.todayEarnings).toBe(48);
    expect(stats.weekEarnings).toBe(48);
    expect(stats.todayDeliveries).toBe(0);
    expect(stats.weekDeliveries).toBe(0);
    expect(stats.todayDistanceKm).toBe(0);
  });
});

describe('5.1 auto-cancel timer vs slow customer', () => {
  it('late payment on auto-cancelled order revives or flags refund, never silent paid+cancelled', async () => {
    currentOrder = {
      id: 'order-1',
      payment_status: 'pending',
      order_status: 'cancelled',
      cancelled_by: 'auto',
      total_amount: 450,
      customer_phone: '1234567890',
    };
    let flagPayload: Row | null = null;
    // revive refused (owner processed) -> flag path: first update returns null, flag update captures.
    // Counter lives outside mockImplementation: each from() call builds a fresh chain.
    let updateCount = 0;
    db.from.mockImplementation((table: string) => {
      const q = tableChain(table);
      if (table === 'orders') {
        q.update = vi.fn().mockImplementation((payload: Row) => {
          updateCount += 1;
          if (updateCount === 1) {
            const link = {
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  in: vi.fn().mockReturnValue({
                    select: vi.fn().mockReturnValue({
                      single: vi.fn().mockResolvedValue({ data: null, error: null }),
                    }),
                  }),
                }),
              }),
            };
            return link;
          }
          flagPayload = payload;
          return {
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                in: vi.fn().mockResolvedValue({ error: null }),
              }),
            }),
          };
        });
      }
      return q;
    });
    const result = await verifyPaymentSignature({
      razorpay_order_id: 'rzp_late51',
      razorpay_payment_id: 'pay_late51',
      razorpay_signature: 'sig',
    });
    expect(result.success).toBe(true);
    expect(result.message ?? '').toMatch(/refund|reviv/i);
    expect(flagPayload ?? {}).toMatchObject({ payment_status: 'requires_refund' });
  });
});

describe('3.2 payment succeeds but confirmation lost (idempotency)', () => {
  it('second confirmation of a paid order is a no-op Already processed', async () => {
    currentOrder = {
      id: 'order-1',
      payment_status: 'paid',
      order_status: 'confirmed',
      cancelled_by: null,
      customer_phone: '1234567890',
    };
    const updateSpy = vi.fn();
    db.from.mockImplementation((table: string) => {
      const q = tableChain(table);
      if (table === 'orders') q.update = updateSpy.mockReturnValue(q);
      return q;
    });
    const result = await verifyPaymentSignature({
      razorpay_order_id: 'rzp_dup',
      razorpay_payment_id: 'pay_dup',
      razorpay_signature: 'sig',
    });
    expect(result.success).toBe(true);
    expect(result.message).toBe('Already processed');
    expect(updateSpy).not.toHaveBeenCalled();
  });
});

describe('2.6 stale or expired tracking link / session access rejection', () => {
  it('missing/expired customer session denies order PII and rider location', async () => {
    auth.verifyCustomerSession.mockResolvedValue({
      success: false,
      error: 'Session expired',
    });
    currentOrder = {
      id: VALID_ORDER_ID,
      customer_phone: '1234567890',
      total_amount: 500,
      order_status: 'preparing',
      rider_id: VALID_RIDER_ID,
    };
    currentRider = { id: VALID_RIDER_ID, current_location: { lat: 24.79, lng: 85.01 } };

    // P2: the order UUID alone is not a credential.
    const order = await getOrderById(VALID_ORDER_ID);
    expect(order).toEqual({ success: false, reason: 'not_found' });

    // /track/{phone} stays session-gated: no session => no order enumeration.
    const orders = await getOrdersByPhone('1234567890');
    expect(orders).toEqual([]);

    // No session => no rider location either.
    const location = await getRiderLocationForOrder(VALID_ORDER_ID);
    expect(location).toBeNull();
  });

  it('a session scoped to a different order cannot read this order or its rider', async () => {
    auth.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '1234567890', orderIds: ['different-order-uuid'] },
    });
    currentOrder = {
      id: VALID_ORDER_ID,
      customer_phone: '1234567890',
      total_amount: 500,
      order_status: 'preparing',
      rider_id: null,
    };

    const order = await getOrderById(VALID_ORDER_ID);
    expect(order).toEqual({ success: false, reason: 'not_found' });

    // No assigned rider => no location to expose.
    const location = await getRiderLocationForOrder(VALID_ORDER_ID);
    expect(location).toBeNull();
  });
});

describe('3.1 network dies specifically during online payment', () => {
  it('payment network drop leaves order in pending/reconcilable state without premature failure', async () => {
    // 1. Order is created and initialized for payment
    currentMenuItems = [{ id: 'item1', name: 'Paneer Tikka', price: 200, is_available: true }];
    const input = orderInput({ payment_method: 'online' });
    const createRes = await createOrder(input);
    expect(createRes.success).toBe(true);

    const createdOrder = rpcOrderData[0];
    expect(createdOrder.payment_status).toBe('pending');
    expect(createdOrder.order_status).toBe('created');

    // 2. Client network dies during payment: no signature verification was received yet.
    // Assert state in DB remains pending/created (NOT failed, NOT cancelled).
    expect(createdOrder.payment_status).not.toBe('failed');
    expect(createdOrder.order_status).not.toBe('cancelled');

    // 3. Network recovers and signature verification succeeds: order confirms cleanly
    currentOrder = {
      id: createRes.data!.id,
      payment_status: 'pending',
      order_status: 'created',
      total_amount: 200,
      customer_phone: '1234567890',
    };
    auth.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '1234567890', orderIds: [createRes.data!.id] },
    });
    sigVerify.validate.mockReturnValue(true);
    razorpayPkg.fetch.mockResolvedValue({ id: 'pay_netdrop31', status: 'captured', amount: 20000, amount_refunded: 0 });

    let capturedUpdate: Row | null = null;
    db.from.mockImplementation((table: string) => {
      const q = tableChain(table);
      if (table === 'orders') {
        q.update = vi.fn().mockImplementation((payload: Row) => {
          capturedUpdate = payload;
          currentOrder = { ...currentOrder, ...payload };
          return q;
        });
      }
      return q;
    });

    const verifyRes = await verifyPaymentSignature({
      razorpay_order_id: 'rzp_netdrop31',
      razorpay_payment_id: 'pay_netdrop31',
      razorpay_signature: 'sig_valid',
    });

    expect(verifyRes.success).toBe(true);
    expect(capturedUpdate).toMatchObject({
      payment_status: 'paid',
      order_status: 'confirmed',
    });
  });
});

describe('6.1 rider goes offline after accepting', () => {
  it('rider going offline after accept retains assignment and blocks duplicate reassignment', async () => {
    // 1. Order was accepted by Rider 1
    currentOrder = {
      id: VALID_ORDER_ID,
      order_status: 'preparing',
      rider_id: VALID_RIDER_ID,
      batch_id: null,
    };
    currentRider = {
      id: VALID_RIDER_ID,
      phone: '9999999999',
      is_online: false, // Rider went offline after accepting
      is_active: true,
    };

    // 2. Rider 2 attempts to accept the order: must be rejected
    auth.verifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: VALID_RIDER_2, name: 'Rider Two', phone: '8888888888' },
    });

    const acceptRes = await acceptOrder('token-rider-2', VALID_ORDER_ID, VALID_RIDER_2);
    expect(acceptRes.success).toBe(false);
    expect(acceptRes.error ?? '').toMatch(/already taken|no longer available/i);

    // 3. Verify order remains assigned to Rider 1 (no reassignment / no duplicate)
    expect(currentOrder.rider_id).toBe(VALID_RIDER_ID);
  });
});

