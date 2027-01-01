import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from },
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: vi.fn(async () => ({
    success: true,
    session: { phone: '', orderIds: ['ce829371-28e3-4095-be54-7cbd25aa3ce7'], phoneVerified: false },
  })),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: mocks.rateLimit,
}));

import { getCancelPreview } from '@/app/actions/trackActions';

const ORDER_ID = 'ce829371-28e3-4095-be54-7cbd25aa3ce7';
const TENANT_ID = '03726470-8ba5-452a-9857-736466f77c99';

function chain(result: unknown) {
  const q: Record<string, unknown> = {};
  q.select = vi.fn().mockReturnValue(q);
  q.eq = vi.fn().mockReturnValue(q);
  q.single = vi.fn().mockResolvedValue({ data: result, error: null });
  q.maybeSingle = vi.fn().mockResolvedValue({ data: result, error: null });
  return q;
}

function stubDb(
  orderOverrides: Record<string, unknown> = {},
  settings?: { cancellation_fee_type?: string; cancellation_fee: number },
) {
  const order = {
    id: ORDER_ID,
    items: [{ name: 'Thali', quantity: 1, price: 500 }],
    total_amount: 545,
    payment_method: 'online',
    payment_status: 'paid',
    order_status: 'preparing',
    created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    rider_id: 'rider-1',
    delivery_fee: 45,
    discount_amount: 0,
    restaurant_id: TENANT_ID,
    ...orderOverrides,
  };
  const profile = { tax_enabled: true, gst_rate: 5 };

  mocks.from.mockImplementation((table: string) => {
    if (table === 'orders') return chain(order);
    if (table === 'restaurant_profile') return chain(profile);
    if (table === 'restaurant_settings_v2') {
      return chain(settings ?? { cancellation_fee_type: 'flat', cancellation_fee: 0 });
    }
    return chain(null);
  });
}

describe('getCancelPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
  });

  it('returns the exact stage-2 refund, zero kept delivery fee, and food GST', async () => {
    stubDb();
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data).toEqual({
      stage: 2,
      refundAmount: 545,
      keptDeliveryFee: 0,
      foodGst: 23.81,
      cancellationFee: 0,
      totalAmount: 545,
      itemsSubtotal: 500,
      discountAmount: 0,
      deliveryFee: 45,
      taxEnabled: true,
      taxRate: 5,
    });
  });

  it('returns a stage-3 preview that retains only the delivery fee, never food GST', async () => {
    stubDb({ order_status: 'out_for_delivery' });
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data).toEqual({
      stage: 3,
      // paid 545 - delivery 45; the ₹23.81 GST is part of the refund.
      refundAmount: 500,
      keptDeliveryFee: 45,
      foodGst: 23.81,
      cancellationFee: 0,
      totalAmount: 545,
      itemsSubtotal: 500,
      discountAmount: 0,
      deliveryFee: 45,
      taxEnabled: true,
      taxRate: 5,
    });
  });

  it('returns null preview for a COD order — no refund exists', async () => {
    stubDb({ payment_method: 'cod' });
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data).toBeNull();
  });

  it('skips the tax query when the order has no restaurant_id', async () => {
    stubDb({ restaurant_id: null });
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(true);
    const profileCalls = mocks.from.mock.calls.filter((t: string) => t[0] === 'restaurant_profile');
    expect(profileCalls.length).toBe(0);
  });

  it('returns not_found for an order outside the session', async () => {
    const { verifyCustomerSession } = await import('@/lib/auth');
    vi.mocked(verifyCustomerSession).mockResolvedValueOnce({
      success: true,
      session: { phone: '', orderIds: [], phoneVerified: false },
    } as never);
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(false);
  });

  it('uses stored tax in exclusive mode and refunds total minus fee for stage 2 without querying profile', async () => {
    stubDb({
      items: [{ name: 'Thali', quantity: 1, price: 200 }],
      total_amount: 250,
      delivery_fee: 40,
      tax_amount: 10,
      tax_rate: 5,
    });
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data).toEqual({
      stage: 2,
      refundAmount: 250,
      keptDeliveryFee: 0,
      foodGst: 10,
      cancellationFee: 0,
      totalAmount: 250,
      itemsSubtotal: 200,
      discountAmount: 0,
      deliveryFee: 40,
      taxEnabled: true,
      taxRate: 5,
    });
    const profileCalls = mocks.from.mock.calls.filter((t: string) => t[0] === 'restaurant_profile');
    expect(profileCalls.length).toBe(0);
  });

  it('uses stored tax in exclusive mode and keeps only the delivery fee for stage 3', async () => {
    stubDb({
      items: [{ name: 'Thali', quantity: 1, price: 200 }],
      total_amount: 250,
      delivery_fee: 40,
      tax_amount: 10,
      tax_rate: 5,
      order_status: 'out_for_delivery',
    });
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data).toEqual({
      stage: 3,
      // paid 250 - delivery 40; the ₹10 stored GST is refunded, not subtracted.
      refundAmount: 210,
      keptDeliveryFee: 40,
      foodGst: 10,
      cancellationFee: 0,
      totalAmount: 250,
      itemsSubtotal: 200,
      discountAmount: 0,
      deliveryFee: 40,
      taxEnabled: true,
      taxRate: 5,
    });
    const profileCalls = mocks.from.mock.calls.filter((t: string) => t[0] === 'restaurant_profile');
    expect(profileCalls.length).toBe(0);
  });

  it('preview subtracts the configured flat fee (stage 2)', async () => {
    stubDb(undefined, { cancellation_fee_type: 'flat', cancellation_fee: 45 });
    const res = await getCancelPreview(ORDER_ID);
    expect(res).toMatchObject({
      success: true,
      data: { stage: 2, refundAmount: 500, keptDeliveryFee: 0, foodGst: 23.81, cancellationFee: 45, totalAmount: 545 },
    });
  });

  it('preview applies the tenant percentage policy to the ex-GST food subtotal (stage 2)', async () => {
    // Food 500 includes 5% GST (23.81), so the ex-GST base is 476.19;
    // 40% = 190.48 fee and the refund is total - fee = 354.52.
    stubDb(undefined, { cancellation_fee_type: 'percentage', cancellation_fee: 40 });
    const res = await getCancelPreview(ORDER_ID);
    expect(res).toMatchObject({
      success: true,
      data: {
        stage: 2,
        refundAmount: 354.52,
        keptDeliveryFee: 0,
        foodGst: 23.81,
        cancellationFee: 190.48,
        totalAmount: 545,
      },
    });
  });

  it('preview fails open to percentage 40 when the stored type is missing', async () => {
    stubDb(undefined, { cancellation_fee: 0 });
    const res = await getCancelPreview(ORDER_ID);
    expect(res).toMatchObject({
      success: true,
      data: { stage: 2, refundAmount: 354.52, cancellationFee: 190.48 },
    });
  });

  it('preview charges zero at stage 0 even with a 100% policy', async () => {
    stubDb(
      { order_status: 'confirmed', created_at: new Date().toISOString(), rider_id: null },
      { cancellation_fee_type: 'percentage', cancellation_fee: 100 },
    );
    const res = await getCancelPreview(ORDER_ID);
    expect(res).toMatchObject({
      success: true,
      data: { stage: 0, refundAmount: 545, keptDeliveryFee: 0, cancellationFee: 0 },
    });
  });
});
