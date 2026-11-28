import { describe, it, expect, vi, beforeEach } from 'vitest';

const { RIDER, ORDER, TENANT } = vi.hoisted(() => ({
  RIDER: '11111111-1111-4111-8111-111111111111',
  ORDER: '22222222-2222-4222-8222-222222222222',
  TENANT: '33333333-3333-4333-8333-333333333333',
}));

const mockOrdersSingle = vi.fn();
const mockOrdersUpdate = vi.fn();
const mockOtpsUpsert = vi.fn();
const mockOtpsSingle = vi.fn();
const mockOtpsUpdateEq = vi.fn();
const mockOtpsDeleteIn = vi.fn();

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
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: vi.fn() } }));

import { markArrivedAtRestaurant, verifyPickupOtp } from '@/app/actions/riderActions.server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

function installFromMock() {
  vi.mocked(supabaseAdmin.from).mockImplementation((table: string) => {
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
            single: mockOrdersSingle,
          };
          return chain;
        },
        update: (payload: unknown) => {
          const chain = {
            eq: () => chain,
            in: () => chain,
            select: () => mockOrdersUpdate(payload),
          };
          return chain;
        },
      } as never;
    }
    if (table === 'order_pickup_otps') {
      return {
        upsert: (row: unknown) => mockOtpsUpsert(row),
        select: () => {
          const chain = {
            eq: () => chain,
            single: mockOtpsSingle,
            maybeSingle: mockOtpsSingle,
          };
          return chain;
        },
        update: (p: unknown) => {
          // tenantDb consumes the first .eq; the action's .eq is awaited.
          const chain = {
            eq: () => chain,
            then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
              mockOtpsUpdateEq(p).then(resolve, reject),
          };
          return chain;
        },
        delete: () => {
          const chain = { eq: () => chain, in: () => mockOtpsDeleteIn() };
          return chain;
        },
      } as never;
    }
    throw new Error(`unexpected table: ${table}`);
  });
}

const future = () => new Date(Date.now() + 60_000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  mockOrdersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
  mockOtpsUpsert.mockResolvedValue({ error: null });
  mockOtpsUpdateEq.mockResolvedValue({ error: null });
  mockOtpsDeleteIn.mockResolvedValue({ error: null });
  installFromMock();
});

describe('markArrivedAtRestaurant', () => {
  it("rejects when the order is not the rider's", async () => {
    mockOrdersSingle.mockResolvedValue({ data: { rider_id: 'other', order_status: 'ready', batch_id: null }, error: null });
    const res = await markArrivedAtRestaurant('tok', ORDER, RIDER);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not your order/i);
  });

  it('moves a ready order into awaiting_pickup_otp and issues an OTP', async () => {
    mockOrdersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'ready', batch_id: null, restaurant_id: TENANT }, error: null });
    mockOrdersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
    mockOtpsUpsert.mockResolvedValue({ error: null });
    const res = await markArrivedAtRestaurant('tok', ORDER, RIDER);
    expect(res.success).toBe(true);
    expect(mockOtpsUpsert).toHaveBeenCalledOnce();
    const row = mockOtpsUpsert.mock.calls[0][0][0] as { otp_code: string; otp_code_enc: string };
    // VC-2.4a: stored value is a keyed hash; the code is only in the sealed copy.
    expect(row.otp_code).toMatch(/^[0-9a-f]{64}$/);
    const { decryptPickupOtp } = await import('@/lib/pickupOtp');
    expect(decryptPickupOtp(row.otp_code_enc)).toMatch(/^[0-9]{6}$/);
    const payload = mockOrdersUpdate.mock.calls[0][0] as { order_status: string };
    expect(payload.order_status).toBe('awaiting_pickup_otp');
  });

  it('is idempotent when already awaiting_pickup_otp', async () => {
    mockOrdersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    // Self-heal: row exists → no re-issue (avoid racing owner panel)
    mockOtpsSingle.mockResolvedValue({ data: { order_id: ORDER }, error: null });
    const res = await markArrivedAtRestaurant('tok', ORDER, RIDER);
    expect(res.success).toBe(true);
    expect(mockOtpsUpsert).not.toHaveBeenCalled();
  });
});

describe('verifyPickupOtp', () => {
  it('rejects a wrong code and reports remaining attempts', async () => {
    mockOrdersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    mockOtpsSingle.mockResolvedValue({ data: { otp_code: '111111', attempts: 0, expires_at: future(), locked_until: null }, error: null });
    mockOtpsUpdateEq.mockResolvedValue({ error: null });
    const res = await verifyPickupOtp('tok', ORDER, RIDER, '000000');
    expect(res.success).toBe(false);
    expect(res.remainingAttempts).toBe(2);
  });

  it('accepts the correct code and starts the trip', async () => {
    mockOrdersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    mockOtpsSingle.mockResolvedValue({ data: { otp_code: '123456', attempts: 0, expires_at: future(), locked_until: null }, error: null });
    mockOrdersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
    mockOtpsDeleteIn.mockResolvedValue({ error: null });
    const res = await verifyPickupOtp('tok', ORDER, RIDER, '123456');
    expect(res.success).toBe(true);
    expect(mockOtpsDeleteIn).toHaveBeenCalled();
    const payload = mockOrdersUpdate.mock.calls[0][0] as { order_status: string };
    expect(payload.order_status).toBe('out_for_delivery');
  });

  it('silently refreshes an expired code', async () => {
    mockOrdersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    mockOtpsSingle.mockResolvedValue({ data: { otp_code: '111111', attempts: 0, expires_at: new Date(Date.now() - 1000).toISOString(), locked_until: null }, error: null });
    const res = await verifyPickupOtp('tok', ORDER, RIDER, '111111');
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/expired/i);
    expect(mockOtpsUpsert).toHaveBeenCalled();
  });
});
