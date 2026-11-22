import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OrderInput } from '@/app/actions/orderActions';

/**
 * Phase 2 STATE/UX repros (OpenBug.md).
 *
 * Each test encodes the FIXED contract and MUST FAIL pre-fix.
 * Failing = bug CONFIRMED by execution (not just code inspection).
 *
 * - 3.6a COD cancellation: cancels after 30s are allowed as stage 1 with a partial refund.
 * - 3.6b cancel must require a non-null reason.
 * - 6.3 deliver proof: DEFERRED by product decision (2026-09-13) — handover
 *        without a PIN matches industry practice; test removed, see OpenBug.md.
 * - 2.1 unavailable-item error must name the item instead of the
 *        generic `Invalid menu items`.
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
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from, rpc: db.rpc },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'tenant-a',
  TenantResolutionError: class TenantResolutionError extends Error {},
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
    payments = { fetch: razorpayPkg.fetch, refund: razorpayPkg.refund };
    orders = { create: vi.fn(), fetch: vi.fn() };
  }
  return { default: MockRazorpay };
});

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ set: vi.fn(), get: vi.fn(), delete: vi.fn() }),
}));

const credMocks = vi.hoisted(() => ({
  getDeploymentTenantId: vi.fn(async (): Promise<string | null> => null),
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

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

import { cancelOrder, createOrder } from '@/app/actions/orderActions';

type Row = Record<string, unknown>;
type Chain = {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  in: ReturnType<typeof vi.fn>;
  neq: ReturnType<typeof vi.fn>;
  is: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
};

const VALID_RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

let currentOrder: Row | null = null;
let currentRider: Row | null = null;
let currentMenuItems: Row[] = [];

/** Table-routed chainable fake: mirrors the shapes cancel/create/deliver use. */
function tableChain(table: string): Chain {
  const q = {} as Chain;
  q.select = vi.fn().mockReturnValue(q);
  q.eq = vi.fn().mockReturnValue(q);
  q.neq = vi.fn().mockReturnValue(q);
  q.is = vi.fn().mockReturnValue(q);
  q.update = vi.fn().mockReturnValue(q);
  q.insert = vi.fn().mockReturnValue(q);
  if (table === 'menu_items') {
    q.in = vi.fn().mockResolvedValue({ data: currentMenuItems, error: null });
  } else {
    q.in = vi.fn().mockReturnValue(q);
  }
  q.single = vi.fn().mockImplementation(() => {
    if (table === 'riders') {
      return Promise.resolve({
        data: currentRider,
        error: currentRider ? null : { message: 'Not found' },
      });
    }
    return Promise.resolve({
      data: currentOrder,
      error: currentOrder ? null : { message: 'Not found' },
    });
  });
  q.maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
  return q;
}

describe('Phase 2 STATE/UX failure repros', () => {
  let previousCodFlag: string | undefined;

  beforeEach(() => {
    previousCodFlag = process.env.NEXT_PUBLIC_ENABLE_COD;
    process.env.NEXT_PUBLIC_ENABLE_COD = 'true';
    currentOrder = null;
    currentRider = null;
    currentMenuItems = [];
    db.from.mockReset();
    db.rpc.mockReset();
    db.rpc.mockResolvedValue({ error: null });
    db.from.mockImplementation((table: string) => tableChain(table));
    auth.verifyCustomerSession.mockReset();
    auth.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '1234567890', orderIds: ['order-1'] },
    });
    auth.verifyRiderToken.mockReset();
    auth.verifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
    });
  });

  afterEach(() => {
    if (previousCodFlag === undefined) delete process.env.NEXT_PUBLIC_ENABLE_COD;
    else process.env.NEXT_PUBLIC_ENABLE_COD = previousCodFlag;
  });

  it('3.6a allows cancelling a confirmed order past the 30s window (stage 1)', async () => {
    currentOrder = {
      id: 'order-1',
      order_status: 'confirmed',
      customer_phone: '1234567890',
      payment_status: 'pending',
      payment_method: 'cod',
      created_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    };
    const result = await cancelOrder('order-1', 'Changed my mind');
    expect(result.success).toBe(true);
  });

  it('3.6b rejects cancel without a reason', async () => {
    currentOrder = {
      id: 'order-1',
      order_status: 'confirmed',
      customer_phone: '1234567890',
      payment_status: 'pending',
      payment_method: 'cod',
      created_at: new Date().toISOString(),
    };
    const result = await cancelOrder('order-1');
    expect(result.success).toBe(false);
    expect(result.error ?? '').toMatch(/reason/i);
  });

  it('2.1 names the unavailable item instead of generic `Invalid menu items`', async () => {
    currentMenuItems = [];
    const result = await createOrder({
      customer_name: 'Test User',
      customer_phone: '1234567890',
      delivery_address: '123 Test St, Test City',
      items: [{ id: 'item1', name: 'Paneer Tikka', price: 200, quantity: 1 }],
      total_amount: 200,
      payment_method: 'cod',
      lat: 24.79,
      lng: 85.01,
    } as unknown as OrderInput);
    expect(result.success).toBe(false);
    expect(result.error ?? '').toContain('Paneer Tikka');
  });
});
