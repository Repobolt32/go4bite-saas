import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
}));

const ownerMocks = vi.hoisted(() => ({
  mockInitiateRefund: vi.fn().mockResolvedValue({ success: true }),
}));

const returnOtpMocks = vi.hoisted(() => ({
  mockEnsureReturnOtp: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  initiateRefund: ownerMocks.mockInitiateRefund,
}));

vi.mock('@/lib/otpIssuer', () => ({
  ensureReturnOtp: returnOtpMocks.mockEnsureReturnOtp,
}));

vi.mock('@/lib/pickupCode', () => ({
  closePickupCode: vi.fn().mockResolvedValue(undefined),
  mintPickupCode: vi.fn().mockResolvedValue('123456'),
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    upTo2Km: 30,
    upTo3_5Km: 40,
    perKmRate: 12,
  }),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/riderPush', () => ({
  notifyRidersOfOrder: vi.fn().mockResolvedValue(undefined),
  scheduleRiderOrderPush: vi.fn(),
}));

import { updateOrderStatus } from '@/app/actions/adminActions';

const VALID_ORDER = 'a1b2c3d4-e5f6-7890-1234-567890abcdef';

const orderRead = (data: Record<string, unknown>) => ({
  select: () => ({ eq: () => ({ single: () => Promise.resolve({ data, error: null }) }) }),
});

const profileRead = (data: Record<string, unknown>) => ({
  select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data, error: null }) }) }),
});

const guardedUpdate = (data: Record<string, unknown>) => ({
  update: () => ({
    eq: () => ({
      eq: () => ({
        select: () => ({ single: () => Promise.resolve({ data, error: null }) }),
      }),
    }),
  }),
});

const flagUpdate = () => ({
  update: () => ({
    eq: () => ({
      eq: () => Promise.resolve({ error: null }),
    }),
  }),
});

describe('updateOrderStatus cancel boundary (S1-06)', () => {
  beforeEach(() => {
    // resetAllMocks also clears queued `mockReturnValueOnce` values; a test
    // that returns before consuming its queue must not leak into the next one.
    vi.resetAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    ownerMocks.mockInitiateRefund.mockResolvedValue({ success: true });
  });

  it('cancels a paid pre-accept confirmed order with a full refund and no customer fee', async () => {
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'confirmed',
          payment_status: 'paid',
          payment_method: 'online',
          batch_id: null,
          rider_id: null,
          total_amount: 240,
          items: [{ price: 200, quantity: 1 }],
          delivery_fee: 40,
          discount_amount: 0,
          restaurant_id: 't1',
          distance_km: 3,
        }),
      )
      .mockReturnValueOnce(profileRead({ tax_enabled: true, gst_rate: 5 }))
      .mockReturnValueOnce(guardedUpdate({ id: VALID_ORDER, payment_status: 'paid' }))
      .mockReturnValueOnce(flagUpdate());

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'customer walk-off');

    expect(result.success).toBe(true);
    expect(ownerMocks.mockInitiateRefund).toHaveBeenCalledWith(VALID_ORDER, 240);
  });

  it('never calls the refund path for a COD pre-accept cancel (no money collected)', async () => {
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'confirmed',
          payment_status: 'pending',
          payment_method: 'cod',
          batch_id: null,
          rider_id: null,
          total_amount: 240,
          items: [{ price: 200, quantity: 1 }],
          delivery_fee: 40,
          discount_amount: 0,
          restaurant_id: 't1',
          distance_km: 0,
        }),
      )
      .mockReturnValueOnce(profileRead({ tax_enabled: false, gst_rate: 0 }))
      .mockReturnValueOnce(guardedUpdate({ id: VALID_ORDER, payment_status: 'pending' }));

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'out of stock');

    expect(result.success).toBe(true);
    expect(ownerMocks.mockInitiateRefund).not.toHaveBeenCalled();
  });

  it('records stage 0, zero fee, and the full refund amount on the order row', async () => {
    let captured: Record<string, unknown> | null = null;
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'confirmed',
          payment_status: 'paid',
          payment_method: 'online',
          batch_id: null,
          rider_id: null,
          total_amount: 240,
          items: [{ price: 200, quantity: 1 }],
          delivery_fee: 40,
          discount_amount: 0,
          restaurant_id: 't1',
          distance_km: 3,
          // A pre-accept cancel inside the release window resolves to stage 0.
          created_at: new Date().toISOString(),
        }),
      )
      .mockReturnValueOnce(profileRead({ tax_enabled: true, gst_rate: 5 }))
      .mockReturnValueOnce({
        update: (payload: Record<string, unknown>) => {
          captured = payload;
          return {
            eq: () => ({
              eq: () => ({
                select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'paid' }, error: null }) }),
              }),
            }),
          };
        },
      })
      .mockReturnValueOnce(flagUpdate());

    await updateOrderStatus(VALID_ORDER, 'cancelled', 'customer walk-off');

    expect(captured).toEqual(
      expect.objectContaining({
        cancellation_stage: 0,
        cancellation_fee_amount: 0,
        cancellation_refund_amount: 240,
      }),
    );
  });

  it.each(['preparing', 'ready', 'out_for_delivery'])(
    'refuses a post-accept cancel from %s',
    async (status) => {
      mocks.mockFrom.mockReturnValueOnce(
        orderRead({
          order_status: status,
          payment_status: 'paid',
          payment_method: 'online',
          rider_id: 'r1',
          restaurant_id: 't1',
        }),
      );

      const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'too late');

      expect(result.success).toBe(false);
      expect(result.error).toContain('Cannot transition');
      expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
      expect(ownerMocks.mockInitiateRefund).not.toHaveBeenCalled();
      expect(returnOtpMocks.mockEnsureReturnOtp).not.toHaveBeenCalled();
    },
  );
});
