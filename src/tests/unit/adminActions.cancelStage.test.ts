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
}));

import { updateOrderStatus } from '@/app/actions/adminActions';

const VALID_ORDER = 'a1b2c3d4-e5f6-7890-1234-567890abcdef';

const orderRead = (data: Record<string, unknown>) => ({
  select: () => ({ eq: () => ({ single: () => Promise.resolve({ data, error: null }) }) }),
});

const profileRead = (data: Record<string, unknown>) => ({
  select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data, error: null }) }) }),
});

const settingsRead = (data: Record<string, unknown>) => ({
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

describe('updateOrderStatus stage-aware refund', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    ownerMocks.mockInitiateRefund.mockResolvedValue({ success: true });
  });

  it('refunds total minus delivery fee and food GST (190.48) for a stage-3 cancel with no rider', async () => {
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'out_for_delivery',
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
      .mockReturnValueOnce(settingsRead({ cancellation_fee: 0 }))
      .mockReturnValueOnce(guardedUpdate({ id: VALID_ORDER, payment_status: 'paid' }))
      .mockReturnValueOnce(flagUpdate());

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'customer walk-off');

    expect(result.success).toBe(true);
    expect(ownerMocks.mockInitiateRefund).toHaveBeenCalledWith(VALID_ORDER, 190.48);
  });

  it('never calls the refund path for a COD cancel (no money collected)', async () => {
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
      .mockReturnValueOnce(settingsRead({ cancellation_fee: 0 }))
      .mockReturnValueOnce(guardedUpdate({ id: VALID_ORDER, payment_status: 'pending' }));

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'out of stock');

    expect(result.success).toBe(true);
    expect(ownerMocks.mockInitiateRefund).not.toHaveBeenCalled();
  });

  it('records the cancellation stage + refund amount on the order row', async () => {
    let captured: Record<string, unknown> | null = null;
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'out_for_delivery',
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
      .mockReturnValueOnce(settingsRead({ cancellation_fee: 0 }))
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
      expect.objectContaining({ cancellation_stage: 3, cancellation_refund_amount: 190.48 }),
    );
  });

  it('issues a handback OTP and defers refund when stage-3 creates a return record with rider assigned', async () => {
    const riderId = '11111111-2222-3333-4444-555555555555';
    const orderReturnInsert = vi.fn().mockResolvedValue({ error: null });
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'out_for_delivery',
          payment_status: 'paid',
          payment_method: 'online',
          batch_id: null,
          rider_id: riderId,
          total_amount: 240,
          items: [{ price: 200, quantity: 1 }],
          delivery_fee: 40,
          discount_amount: 0,
          restaurant_id: 't1',
          distance_km: 3,
        }),
      )
      .mockReturnValueOnce(profileRead({ tax_enabled: true, gst_rate: 5 }))
      .mockReturnValueOnce(settingsRead({ cancellation_fee: 0 }))
      .mockReturnValueOnce(guardedUpdate({ id: VALID_ORDER, payment_status: 'paid' }))
      .mockReturnValueOnce(flagUpdate())
      .mockReturnValueOnce({ insert: orderReturnInsert } as unknown as ReturnType<typeof mocks.mockFrom>);

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'customer walk-off');

    expect(result.success).toBe(true);
    expect(orderReturnInsert).toHaveBeenCalled();
    expect(returnOtpMocks.mockEnsureReturnOtp).toHaveBeenCalledWith(VALID_ORDER);
    expect(ownerMocks.mockInitiateRefund).not.toHaveBeenCalled();
  });

  it('uses stored tax in exclusive mode and refunds total minus delivery and food GST (200) for stage-3 without profile query', async () => {
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'out_for_delivery',
          payment_status: 'paid',
          payment_method: 'online',
          batch_id: null,
          rider_id: null,
          total_amount: 250,
          items: [{ price: 200, quantity: 1 }],
          delivery_fee: 40,
          discount_amount: 0,
          restaurant_id: 't1',
          distance_km: 3,
          tax_amount: 10,
          tax_rate: 5,
        }),
      )
      .mockReturnValueOnce(settingsRead({ cancellation_fee: 0 }))
      .mockReturnValueOnce(guardedUpdate({ id: VALID_ORDER, payment_status: 'paid' }))
      .mockReturnValueOnce(flagUpdate());

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'customer walk-off');

    expect(result.success).toBe(true);
    expect(ownerMocks.mockInitiateRefund).toHaveBeenCalledWith(VALID_ORDER, 200);
  });

  it('applies flat cancellation fee for stage-2 (preparing + rider) and refunds immediately', async () => {
    const riderId = '11111111-2222-3333-4444-555555555555';
    let captured: Record<string, unknown> | null = null;
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'preparing',
          payment_status: 'paid',
          payment_method: 'online',
          batch_id: null,
          rider_id: riderId,
          total_amount: 240,
          items: [{ price: 200, quantity: 1 }],
          delivery_fee: 40,
          discount_amount: 0,
          restaurant_id: 't1',
          distance_km: 3,
        }),
      )
      .mockReturnValueOnce(profileRead({ tax_enabled: false, gst_rate: 0 }))
      .mockReturnValueOnce(settingsRead({ cancellation_fee: 30 }))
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

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'kitchen overload');

    expect(result.success).toBe(true);
    expect(captured).toEqual(
      expect.objectContaining({ cancellation_stage: 2, cancellation_refund_amount: 210 }),
    );
    expect(ownerMocks.mockInitiateRefund).toHaveBeenCalledWith(VALID_ORDER, 210);
  });

  it('holds stage-3 refund with a held-refund warning and skips OTP when order_returns insert fails', async () => {
    const riderId = '11111111-2222-3333-4444-555555555555';
    const orderReturnInsert = vi.fn().mockResolvedValue({ error: { message: 'db write error', code: 'XX000' } });
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'out_for_delivery',
          payment_status: 'paid',
          payment_method: 'online',
          batch_id: null,
          rider_id: riderId,
          total_amount: 240,
          items: [{ price: 200, quantity: 1 }],
          delivery_fee: 40,
          discount_amount: 0,
          restaurant_id: 't1',
          distance_km: 3,
        }),
      )
      .mockReturnValueOnce(profileRead({ tax_enabled: true, gst_rate: 5 }))
      .mockReturnValueOnce(settingsRead({ cancellation_fee: 0 }))
      .mockReturnValueOnce(guardedUpdate({ id: VALID_ORDER, payment_status: 'paid' }))
      .mockReturnValueOnce(flagUpdate())
      .mockReturnValueOnce({ insert: orderReturnInsert } as unknown as ReturnType<typeof mocks.mockFrom>);

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'customer walk-off');

    expect(result.success).toBe(true);
    expect(result.warning).toContain('held until the return is recorded');
    expect(ownerMocks.mockInitiateRefund).not.toHaveBeenCalled();
    expect(returnOtpMocks.mockEnsureReturnOtp).not.toHaveBeenCalled();
  });
});
