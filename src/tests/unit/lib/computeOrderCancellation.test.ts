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
      acceptedAt: null,
      taxEnabled: true,
      gstRate: 5,
    });

    expect(result.stage).toBe(0);
    expect(result.refundAmount).toBe(240);
  });

  it('returns total minus fee for stage 2', () => {
    const result = computeOrderCancellation({
      ...base,
      orderStatus: 'ready',
      riderId: 'rider-1',
      acceptedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      taxEnabled: true,
      gstRate: 5,
    });

    expect(result.stage).toBe(2);
    expect(result.refundAmount).toBe(240);
  });

  it('returns total minus delivery fee for stage 3 (no food-GST subtraction)', () => {
    const result = computeOrderCancellation({
      ...base,
      orderStatus: 'out_for_delivery',
      riderId: 'rider-1',
      acceptedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      taxEnabled: true,
      gstRate: 5,
    });

    expect(result.stage).toBe(3);
    // 240 paid - 40 delivery; the embedded GST is refunded.
    expect(result.refundAmount).toBe(200);
  });

  it('passes the caller fee through to the ladder (stage 2 minus fee)', () => {
    const result = computeOrderCancellation({
      ...base,
      orderStatus: 'preparing',
      riderId: 'rider-1',
      acceptedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      taxEnabled: true,
      gstRate: 5,
      fee: 30,
    });

    expect(result.stage).toBe(2);
    expect(result.refundAmount).toBe(210);
  });
});
