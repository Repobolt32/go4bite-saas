// @vitest-environment node
/**
 * VC-2.4a — a DB dump must not reveal usable pickup codes: store a keyed hash
 * (plus an encrypted copy for the owner panel) and never the plaintext.
 * VC-2.4b — guessing is throttled per rider and per order before any DB work,
 * on top of the per-row attempt/lockout budget.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { RIDER, ORDER, TENANT } = vi.hoisted(() => ({
  RIDER: '11111111-1111-4111-8111-111111111111',
  ORDER: '22222222-2222-4222-8222-222222222222',
  TENANT: '55555555-5555-4555-8555-555555555555',
}));

const mocks = vi.hoisted(() => ({
  ordersSingle: vi.fn(),
  ordersUpdate: vi.fn(),
  otpsUpsert: vi.fn(),
  otpsSingle: vi.fn(),
  otpsUpdateEq: vi.fn(),
  otpsDeleteIn: vi.fn(),
  from: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true })),
  verifyRiderToken: vi.fn(async () => ({ success: true, session: { id: RIDER, restaurantId: TENANT } })),
  verifyRiderSession: vi.fn(async () => ({ success: true })),
  signRiderSession: vi.fn(async () => 'tok'),
}));
vi.mock('@/lib/tenant', () => ({
  getTenantSlugFromHeaders: vi.fn(async () => null),
  resolveTenantBySlug: vi.fn(async () => null),
  resolveRiderTenantId: vi.fn(async () => TENANT),
  requireTenantId: vi.fn(async () => TENANT),
}));
vi.mock('@/lib/validation', () => ({
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: () => true,
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
}));
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));

import { markArrivedAtRestaurant, verifyPickupOtp } from '@/app/actions/riderActions.server';
import { decryptPickupOtp, hashPickupOtp } from '@/lib/pickupOtp';
import { _store } from '@/lib/rateLimit';

const future = () => new Date(Date.now() + 60_000).toISOString();

function installFromMock() {
  mocks.from.mockImplementation((table: string) => {
    if (table === 'riders') {
      return {
        select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: { id: RIDER }, error: null }) }) }) }),
      } as never;
    }
    if (table === 'orders') {
      return {
        select: () => {
          // tenantDb prepends .eq('restaurant_id', …).
          const chain = {
            eq: () => chain,
            in: () => chain,
            single: mocks.ordersSingle,
          };
          return chain;
        },
        update: (payload: unknown) => {
          const chain = {
            eq: () => chain,
            in: () => chain,
            select: () => mocks.ordersUpdate(payload),
          };
          return chain;
        },
      } as never;
    }
    if (table === 'order_pickup_otps') {
      return {
        upsert: (row: unknown) => mocks.otpsUpsert(row),
        select: () => {
          const chain = {
            eq: () => chain,
            single: mocks.otpsSingle,
          };
          return chain;
        },
        update: (p: unknown) => {
          // tenantDb consumes the first .eq; the action's .eq is awaited.
          const chain = {
            eq: () => chain,
            then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
              mocks.otpsUpdateEq(p).then(resolve, reject),
          };
          return chain;
        },
        delete: () => {
          const chain = { eq: () => chain, in: () => mocks.otpsDeleteIn() };
          return chain;
        },
      } as never;
    }
    throw new Error(`unexpected table: ${table}`);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  _store.clear();
  mocks.ordersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
  mocks.otpsUpsert.mockResolvedValue({ error: null });
  mocks.otpsUpdateEq.mockResolvedValue({ error: null });
  mocks.otpsDeleteIn.mockResolvedValue({ error: null });
  installFromMock();
});

describe('VC-2.4a pickup OTP storage', () => {
  it('stores a hash + encrypted copy, never the plaintext code', async () => {
    mocks.ordersSingle.mockResolvedValue({
      data: { rider_id: RIDER, order_status: 'ready', batch_id: null, restaurant_id: TENANT },
      error: null,
    });
    const res = await markArrivedAtRestaurant('tok', ORDER, RIDER);
    expect(res.success).toBe(true);

    const row = mocks.otpsUpsert.mock.calls[0][0][0] as { otp_code: string; otp_code_enc: string };
    expect(row).toMatchObject({ restaurant_id: TENANT });
    const plaintext = decryptPickupOtp(row.otp_code_enc);
    expect(plaintext).toMatch(/^\d{6}$/);
    expect(row.otp_code).not.toBe(plaintext);
    expect(row.otp_code).toMatch(/^[0-9a-f]{64}$/);
    expect(row.otp_code).toBe(hashPickupOtp(plaintext as string, ORDER));
  });

  it('verifies the real code against the stored hash and rejects a wrong code', async () => {
    const real = '246810';
    const stored = { otp_code: hashPickupOtp(real, ORDER), otp_code_enc: 'sealed', attempts: 0, expires_at: future(), locked_until: null };
    mocks.ordersSingle.mockResolvedValue({
      data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null },
      error: null,
    });
    mocks.otpsSingle.mockResolvedValue({ data: stored, error: null });

    const wrong = await verifyPickupOtp('tok', ORDER, RIDER, '000000');
    expect(wrong.success).toBe(false);
    expect(mocks.ordersUpdate).not.toHaveBeenCalled();

    mocks.ordersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
    const ok = await verifyPickupOtp('tok', ORDER, RIDER, real);
    expect(ok.success).toBe(true);
    const payload = mocks.ordersUpdate.mock.calls[0][0] as { order_status: string };
    expect(payload.order_status).toBe('out_for_delivery');
  });

  it('still accepts a legacy plaintext row (rollout compatibility) but new writes are hashed', async () => {
    mocks.ordersSingle.mockResolvedValue({
      data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null },
      error: null,
    });
    mocks.otpsSingle.mockResolvedValue({
      data: { otp_code: '135790', otp_code_enc: null, attempts: 0, expires_at: future(), locked_until: null },
      error: null,
    });
    const ok = await verifyPickupOtp('tok', ORDER, RIDER, '135790');
    expect(ok.success).toBe(true);
  });
});

describe('VC-2.4b pickup OTP guessing throttle', () => {
  it('stops DB work after 10 attempts per order/rider', async () => {
    mocks.ordersSingle.mockResolvedValue({
      data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null },
      error: null,
    });
    mocks.otpsSingle.mockResolvedValue({
      data: { otp_code: hashPickupOtp('246810', ORDER), otp_code_enc: 'sealed', attempts: 0, expires_at: future(), locked_until: null },
      error: null,
    });

    for (let i = 0; i < 10; i += 1) {
      const res = await verifyPickupOtp('tok', ORDER, RIDER, '000000');
      expect(res.success).toBe(false);
    }
    expect(mocks.from).toHaveBeenCalled();

    const callsBefore = mocks.from.mock.calls.length;
    const blocked = await verifyPickupOtp('tok', ORDER, RIDER, '246810');
    expect(blocked.success).toBe(false);
    expect(blocked.error ?? '').toMatch(/too many/i);
    expect(blocked.remainingAttempts).toBe(0);
    expect(mocks.from.mock.calls.length).toBe(callsBefore);
  });

  it('throttles per rider across different orders too', async () => {
    mocks.ordersSingle.mockResolvedValue({
      data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null },
      error: null,
    });
    mocks.otpsSingle.mockResolvedValue({
      data: { otp_code: hashPickupOtp('246810', ORDER), otp_code_enc: 'sealed', attempts: 0, expires_at: future(), locked_until: null },
      error: null,
    });

    const orderIds = Array.from({ length: 10 }, (_, i) =>
      `33333333-3333-4333-8333-3333333333${String(i).padStart(2, '0')}`
    );
    for (const orderId of orderIds) {
      await verifyPickupOtp('tok', orderId, RIDER, '000000');
    }
    const callsBefore = mocks.from.mock.calls.length;
    const blocked = await verifyPickupOtp('tok', '44444444-4444-4444-8444-444444444444', RIDER, '246810');
    expect(blocked.success).toBe(false);
    expect(blocked.error ?? '').toMatch(/too many/i);
    expect(mocks.from.mock.calls.length).toBe(callsBefore);
  });
});
