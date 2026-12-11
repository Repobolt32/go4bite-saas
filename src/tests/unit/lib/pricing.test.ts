import { describe, it, expect } from 'vitest';
import {
  calculateDeliveryFee,
  DEFAULT_DELIVERY_RATE,
  DELIVERY_FEE_FLOOR,
} from '@/lib/pricing';
import { DEFAULT_DELIVERY_RATE_PER_KM, MIN_DELIVERY_FEE_RUPEES } from '@/lib/deliveryFee';

describe('pricing utility logic (S2-02)', () => {
  it('re-exports the single per-km pricing rule', () => {
    expect(DEFAULT_DELIVERY_RATE).toBe(DEFAULT_DELIVERY_RATE_PER_KM);
    expect(DELIVERY_FEE_FLOOR).toBe(MIN_DELIVERY_FEE_RUPEES);
  });

  it('calculates the start-of-kilometre fee with the ₹20 floor', () => {
    expect(calculateDeliveryFee(0.5)).toBe(20);
    expect(calculateDeliveryFee(1.5)).toBe(24);
    expect(calculateDeliveryFee(2.5)).toBe(36);
    expect(calculateDeliveryFee(5)).toBe(60);
    expect(calculateDeliveryFee(7.2)).toBe(96);
    expect(calculateDeliveryFee(210)).toBe(2520);
  });

  it('throws RangeError for invalid distances', () => {
    expect(() => calculateDeliveryFee(-5)).toThrow(RangeError);
    expect(() => calculateDeliveryFee(NaN)).toThrow(RangeError);
    expect(() => calculateDeliveryFee(Infinity)).toThrow(RangeError);
  });
});
