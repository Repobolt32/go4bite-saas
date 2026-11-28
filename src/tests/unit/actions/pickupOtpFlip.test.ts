// @vitest-environment node
/**
 * Trial-polish: the owner verifies the rider's code at handover (flip to
 * out_for_delivery + pickup_otp_verified_at, never rider_started_at), and the
 * rider can read the code shown in-app. Both sides share one verify core.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { RIDER, OTHER, ORDER, TENANT } = vi.hoisted(() => ({
  RIDER: '11111111-1111-4111-8111-111111111111',
  OTHER: '55555555-5555-4555-8555-555555555555',
  ORDER: '22222222-2222-4222-8222-222222222222',
  TENANT: '33333333-3333-4333-8333-333333333333',
}));

const mocks = vi.hoisted(() => ({
  ordersSingle: vi.fn(),
  ordersUpdate: vi.fn(),
  otpsUpsert: vi.fn(),
  otpsSingle: vi.fn(),
  otpsUpdateEq: vi.fn(),
  otpsDeleteIn: vi.fn(),
  riderSingle: vi.fn(),
  from: vi.fn(),
  rateLimit: vi.fn(),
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
vi.mock('@/lib/rateLimit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rateLimit')>();
  return { ...actual, rateLimit: mocks.rateLimit };
});

import {
  getRiderPickupOtp,
  verifyPickupOtp,
  verifyPickupOtpByOwner,
} from '@/app/actions/riderActions.server';
import { verifyAdminSession, verifyRiderToken } from '@/lib/auth';
import { encryptPickupOtp, hashPickupOtp } from '@/lib/pickupOtp';
import { _store } from '@/lib/rateLimit';

const mockVerifyAdminSession = vi.mocked(verifyAdminSession);
const mockVerifyRiderToken = vi.mocked(verifyRiderToken);
const mockRateLimit = mocks.rateLimit;

const REAL = '246810';
const future = () => new Date(Date.now() + 60_000).toISOString();

function installFromMock() {
  mocks.from.mockImplementation((table: string) => {
    if (table === 'riders') {
      return { select: () => ({ eq: () => ({ eq: () => ({ single: mocks.riderSingle }) }) }) } as never;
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

function mockRiderExistsOk() {
  mocks.riderSingle.mockResolvedValue({ data: { id: RIDER }, error: null });
}

beforeEach(() => {
  vi.clearAllMocks();
  _store.clear();
  mocks.ordersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
  mocks.otpsUpsert.mockResolvedValue({ error: null });
  mocks.otpsUpdateEq.mockResolvedValue({ error: null });
  mocks.otpsDeleteIn.mockResolvedValue({ error: null });
  mocks.ordersSingle.mockResolvedValue({ data: null, error: null });
  mocks.otpsSingle.mockResolvedValue({ data: null, error: null });
  mocks.riderSingle.mockResolvedValue({ data: { id: RIDER }, error: null });
  mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
  installFromMock();
});

afterEach(() => {
  _store.clear();
});

describe('verifyPickupOtpByOwner', () => {
  it('owner verify flips status + proof but NEVER rider_started_at (payload keys)', async () => {
    mocks.ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    mocks.otpsSingle.mockResolvedValue({ data: { otp_code: hashPickupOtp(REAL, ORDER), attempts: 0, expires_at: future(), locked_until: null }, error: null });
    mocks.ordersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
    mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
    mockRateLimit.mockReturnValue({ allowed: true, remaining: 9 });

    const res = await verifyPickupOtpByOwner(ORDER, REAL);
    expect(res.success).toBe(true);
    const payload = mocks.ordersUpdate.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.order_status).toBe('out_for_delivery');
    expect(payload.pickup_otp_verified_at).toBeTruthy();
    expect(payload.rider_started_at).toBeUndefined();
    expect(mocks.otpsDeleteIn).toHaveBeenCalled();
  });

  it('owner verify: wrong code → remainingAttempts 2 and NO order update', async () => {
    mocks.ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    mocks.otpsSingle.mockResolvedValue({ data: { otp_code: hashPickupOtp(REAL, ORDER), attempts: 0, expires_at: future(), locked_until: null }, error: null });

    const res = await verifyPickupOtpByOwner(ORDER, '000000');
    expect(res.success).toBe(false);
    expect(res.remainingAttempts).toBe(2);
    expect(mocks.ordersUpdate).not.toHaveBeenCalled();
    expect(mocks.otpsUpdateEq).toHaveBeenCalled();
  });

  it('owner verify: 11th attempt inside the window is refused before touching the otp row', async () => {
    mocks.ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'out_for_delivery', batch_id: null }, error: null });
    for (let i = 0; i < 10; i += 1) {
      mockRateLimit.mockReturnValueOnce({ allowed: true, remaining: 9 - i });
    }
    mockRateLimit.mockReturnValue({ allowed: false, remaining: 0 });
    for (let i = 0; i < 10; i += 1) {
      expect((await verifyPickupOtpByOwner(ORDER, '123456')).success).toBe(true);
    }
    mocks.ordersSingle.mockClear();

    const res = await verifyPickupOtpByOwner(ORDER, '123456');
    expect(res.success).toBe(false);
    expect(res.remainingAttempts).toBe(0);
    expect(mocks.otpsSingle).not.toHaveBeenCalled();
    expect(mocks.ordersSingle).not.toHaveBeenCalled();
  });

  it('owner verify refuses when the order has no rider and when status is not awaiting', async () => {
    mocks.ordersSingle.mockResolvedValue({ data: { rider_id: null, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    expect((await verifyPickupOtpByOwner(ORDER, '123456')).error).toBe('Order has no rider assigned');
    mocks.ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'ready', batch_id: null }, error: null });
    expect((await verifyPickupOtpByOwner(ORDER, '123456')).error).toBe('Order is not awaiting a pickup code');
  });
});

describe('rider paths', () => {
  it('rider path via verifyPickupOtp STILL sets rider_started_at (regression pin)', async () => {
    mockVerifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER } });
    mockRateLimit.mockReturnValue({ allowed: true, remaining: 9 });
    mockRiderExistsOk();
    mocks.ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    mocks.otpsSingle.mockResolvedValue({ data: { otp_code: hashPickupOtp(REAL, ORDER), attempts: 0, expires_at: future(), locked_until: null }, error: null });
    mocks.ordersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });

    const res = await verifyPickupOtp('tok', ORDER, RIDER, REAL);
    expect(res.success).toBe(true);
    const payload = mocks.ordersUpdate.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.rider_started_at).toBeTruthy();
    expect(payload.pickup_otp_verified_at).toBeTruthy();
  });

  it('getRiderPickupOtp: happy, legacy fallback, other-rider refusal, anon refusal, rate-limit', async () => {
    mockVerifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER } });
    mockRateLimit.mockReturnValue({ allowed: true, remaining: 19 });
    mocks.ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp' }, error: null });
    mocks.otpsSingle.mockResolvedValue({ data: { otp_code: hashPickupOtp(REAL, ORDER), otp_code_enc: encryptPickupOtp(REAL), expires_at: future() }, error: null });
    const ok = await getRiderPickupOtp('tok', ORDER, RIDER);
    expect(ok.success).toBe(true);
    expect(ok.data?.otp).toBe(REAL);
    expect(ok.data?.otp).toMatch(/^[0-9]{6}$/);

    mocks.ordersSingle.mockResolvedValue({ data: { rider_id: OTHER, order_status: 'awaiting_pickup_otp' }, error: null });
    expect((await getRiderPickupOtp('tok', ORDER, RIDER)).error).toBe('Not your order');

    mockVerifyRiderToken.mockResolvedValue({ success: false, error: 'Session expired' });
    expect((await getRiderPickupOtp('tok', ORDER, RIDER)).success).toBe(false);

    mockVerifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER } });
    mockRateLimit.mockReturnValue({ allowed: false, remaining: 0 });
    expect((await getRiderPickupOtp('tok', ORDER, RIDER)).error).toMatch(/slow down/i);
  });

  it('getRiderPickupOtp: legacy plaintext row still readable (no enc)', async () => {
    mocks.ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp' }, error: null });
    mocks.otpsSingle.mockResolvedValue({ data: { otp_code: '4321', otp_code_enc: null, expires_at: future() }, error: null });
    const res = await getRiderPickupOtp('tok', ORDER, RIDER);
    expect(res.data?.otp).toBe('4321');
  });
});
