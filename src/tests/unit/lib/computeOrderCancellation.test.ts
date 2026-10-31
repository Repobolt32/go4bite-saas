import { describe, expect, it } from 'vitest';
import { computeOrderCancellation } from '@/lib/cancellation';

const base = {
  discountAmount: 0,
  deliveryFee: 40,
  totalAmount: 240,
  items: [{ price: 200, quantity: 1 }],
};

describe('computeOrderCancellation', () => {
  it('returns the full total for stage 0', () => {
    const result = computeOrderCancellation({
      ...base,
      orderStatus: 'confirmed',
      riderId: null,
      createdAt: new Date().toISOString(),
      taxEnabled: true,
      gstRate: 5,
    });

    expect(result.stage).toBe(0);
    expect(result.refundAmount).toBe(240);
  });

  it('returns food + GST for stage 2', () => {
    const result = computeOrderCancellation({
      ...base,
      orderStatus: 'ready',
      riderId: 'rider-1',
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      taxEnabled: true,
      gstRate: 5,
    });

    expect(result.stage).toBe(2);
    expect(result.refundAmount).toBe(200);
  });

  it('returns food excluding GST for stage 3', () => {
    const result = computeOrderCancellation({
      ...base,
      orderStatus: 'out_for_delivery',
      riderId: 'rider-1',
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      taxEnabled: true,
      gstRate: 5,
    });

    expect(result.stage).toBe(3);
    expect(result.refundAmount).toBeCloseTo(190.48, 2);
  });
});
