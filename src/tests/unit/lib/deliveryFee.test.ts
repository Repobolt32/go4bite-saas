import { describe, it, expect } from 'vitest';
import {
  calculateDeliveryFee,
  validateDeliveryFeeConfig,
  deliveryFeeConfigFromRow,
  DEFAULT_DELIVERY_FEE_CONFIG,
  DEFAULT_DELIVERY_RATE_PER_KM,
  MIN_DELIVERY_FEE_RUPEES,
  type DeliveryFeeConfig,
} from '@/lib/deliveryFee';

describe('calculateDeliveryFee (S2-02: one tenant per-started-km rate)', () => {
  it('enforces the ₹20 floor under 2 km', () => {
    expect(MIN_DELIVERY_FEE_RUPEES).toBe(20);
    expect(calculateDeliveryFee(0)).toBe(20);
    expect(calculateDeliveryFee(0.5)).toBe(20);
    expect(calculateDeliveryFee(1)).toBe(20);
    expect(calculateDeliveryFee(1.99)).toBe(24); // ceil(1.99)=2 * 12
  });

  it('uses start-of-kilometre ceiling and drops the floor at 2 km or more', () => {
    expect(calculateDeliveryFee(2)).toBe(24); // 2 * 12
    expect(calculateDeliveryFee(2.01)).toBe(36); // ceil -> 3 * 12
    expect(calculateDeliveryFee(5.53)).toBe(72); // 6 * 12
    expect(calculateDeliveryFee(7.2)).toBe(96); // 8 * 12
  });

  it('scales with the tenant rate so A and B pay different fees', () => {
    const a: DeliveryFeeConfig = { perKmRate: 12 };
    const b: DeliveryFeeConfig = { perKmRate: 20 };
    expect(calculateDeliveryFee(3.2, a)).toBe(48);
    expect(calculateDeliveryFee(3.2, b)).toBe(80);
    expect(calculateDeliveryFee(1.5, a)).toBe(24); // ceil(1.5)=2 started km * 12
    expect(calculateDeliveryFee(1.5, b)).toBe(40); // 2 * 20
  });

  it('treats a value a hair over a whole km as the same started km', () => {
    expect(calculateDeliveryFee(2.0000000001)).toBe(24);
  });

  it('uses the default rate when no config is supplied', () => {
    expect(DEFAULT_DELIVERY_FEE_CONFIG.perKmRate).toBe(DEFAULT_DELIVERY_RATE_PER_KM);
    expect(calculateDeliveryFee(3)).toBe(3 * DEFAULT_DELIVERY_RATE_PER_KM);
  });

  it('throws RangeError for non-finite or negative distances (HUNT-M09 parity)', () => {
    expect(() => calculateDeliveryFee(-1)).toThrow(RangeError);
    expect(() => calculateDeliveryFee(Number.NaN)).toThrow(RangeError);
    expect(() => calculateDeliveryFee(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('throws RangeError for a non-whole or out-of-range rate', () => {
    expect(() => calculateDeliveryFee(3, { perKmRate: 0 })).toThrow(RangeError);
    expect(() => calculateDeliveryFee(3, { perKmRate: 1001 })).toThrow(RangeError);
    expect(() => calculateDeliveryFee(3, { perKmRate: 12.5 })).toThrow(RangeError);
  });
});

describe('validateDeliveryFeeConfig', () => {
  it('accepts the default and whole-rupee rates in range', () => {
    expect(validateDeliveryFeeConfig(DEFAULT_DELIVERY_FEE_CONFIG)).toBeNull();
    expect(validateDeliveryFeeConfig({ perKmRate: 1 })).toBeNull();
    expect(validateDeliveryFeeConfig({ perKmRate: 1000 })).toBeNull();
  });

  it('rejects zero, fractional, and out-of-range rates', () => {
    expect(validateDeliveryFeeConfig({ perKmRate: 0 })).toMatch(/whole rupee/i);
    expect(validateDeliveryFeeConfig({ perKmRate: 12.5 })).toMatch(/whole rupee/i);
    expect(validateDeliveryFeeConfig({ perKmRate: 1001 })).toMatch(/whole rupee/i);
  });
});

describe('deliveryFeeConfigFromRow', () => {
  it('maps the tenant delivery_rate_per_km column', () => {
    expect(deliveryFeeConfigFromRow({ delivery_rate_per_km: '18' })).toEqual({ perKmRate: 18 });
    expect(deliveryFeeConfigFromRow({ delivery_rate_per_km: 25 })).toEqual({ perKmRate: 25 });
  });

  it('falls back to the default for null/missing/out-of-range values', () => {
    expect(deliveryFeeConfigFromRow(null)).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(deliveryFeeConfigFromRow({})).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(deliveryFeeConfigFromRow({ delivery_rate_per_km: '-5' })).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(deliveryFeeConfigFromRow({ delivery_rate_per_km: null })).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(deliveryFeeConfigFromRow({ delivery_rate_per_km: '' })).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
  });
});
