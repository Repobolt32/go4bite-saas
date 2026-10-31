import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), log: vi.fn() },
}));

import {
  calculateDeliveryFee,
  validateDeliveryFeeConfig,
  deliveryFeeConfigFromRow,
  DEFAULT_DELIVERY_FEE_CONFIG,
  type DeliveryFeeConfig,
} from '@/lib/deliveryFee';

describe('calculateDeliveryFee', () => {
  it('pays the <=2 km slab at and below 2 km', () => {
    expect(calculateDeliveryFee(0)).toBe(30);
    expect(calculateDeliveryFee(2)).toBe(30);
  });
  it('pays the 2-3 km slab above 2 km and at 3 km', () => {
    expect(calculateDeliveryFee(2.01)).toBe(35);
    expect(calculateDeliveryFee(3)).toBe(35);
  });
  it('pays the 3-5 km slab above 3 km and at 5 km', () => {
    expect(calculateDeliveryFee(3.01)).toBe(45);
    expect(calculateDeliveryFee(5)).toBe(45);
  });
  it('after 5 km: base + ceiled-distance * perKm (the 5.1 -> 57 cliff)', () => {
    expect(calculateDeliveryFee(5.53)).toBe(57); // 15 + ceil(5.53)*7
    expect(calculateDeliveryFee(7.2)).toBe(71); // 15 + ceil(7.2)*7 = 15+56
  });
  it('uses an injected config end to end', () => {
    const cfg: DeliveryFeeConfig = { upTo2Km: 40, upTo3Km: 50, upTo5Km: 60, after5Base: 20, after5PerKm: 9 };
    expect(calculateDeliveryFee(1, cfg)).toBe(40);
    expect(calculateDeliveryFee(2.5, cfg)).toBe(50);
    expect(calculateDeliveryFee(4, cfg)).toBe(60);
    expect(calculateDeliveryFee(5.53, cfg)).toBe(74); // 20 + ceil(5.53)*9 = 20+54
  });
  it('throws RangeError for non-finite or negative distances (HUNT-M09 parity)', () => {
    expect(() => calculateDeliveryFee(-1)).toThrow(RangeError);
    expect(() => calculateDeliveryFee(Number.NaN)).toThrow(RangeError);
    expect(() => calculateDeliveryFee(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('validateDeliveryFeeConfig', () => {
  it('accepts the defaults', () => {
    expect(validateDeliveryFeeConfig(DEFAULT_DELIVERY_FEE_CONFIG)).toBeNull();
  });
  it('requires whole rupees in range 1..10000 for the four positive fields', () => {
    for (const bad of [{ upTo2Km: 0 }, { upTo2Km: 30.5 }, { upTo3Km: 10001 }]) {
      const cfg = { ...DEFAULT_DELIVERY_FEE_CONFIG, ...bad } as DeliveryFeeConfig;
      const err = validateDeliveryFeeConfig(cfg);
      expect(err).toMatch(/whole number/i);
    }
  });
  it('allows after5Base 0 (free beyond 5 km) but bounds it', () => {
    expect(validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, after5Base: 0 })).toBeNull();
    expect(validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, after5Base: -1 })).toBeTruthy();
  });
  it('rejects a non-monotonic ladder', () => {
    const err = validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, upTo2Km: 40, upTo3Km: 35 });
    expect(err).toMatch(/monotonic|increas/i);
  });
  it('rejects a per-km rate <= 0', () => {
    expect(validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, after5PerKm: 0 })).toBeTruthy();
    expect(validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, after5PerKm: -1 })).toBeTruthy();
    expect(validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, after5PerKm: 5.5 })).toBeTruthy();
    expect(validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, after5PerKm: 10001 })).toBeTruthy();
  });
});

describe('deliveryFeeConfigFromRow', () => {
  it('maps DB column names to config', () => {
    const row = {
      delivery_fee_upto_2_km: '40', delivery_fee_upto_3_km: '50', delivery_fee_upto_5_km: '60',
      delivery_fee_after_5_base: '20', delivery_fee_after_5_per_km: '9',
    };
    expect(deliveryFeeConfigFromRow(row)).toEqual({ upTo2Km: 40, upTo3Km: 50, upTo5Km: 60, after5Base: 20, after5PerKm: 9 });
  });
  it('falls back per-field to defaults for null/missing/negative values', () => {
    expect(deliveryFeeConfigFromRow(null)).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(deliveryFeeConfigFromRow({ delivery_fee_upto_2_km: '40' })).toEqual({
      ...DEFAULT_DELIVERY_FEE_CONFIG,
      upTo2Km: 40,
    });
    expect(deliveryFeeConfigFromRow({ delivery_fee_upto_2_km: '-5' })).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(deliveryFeeConfigFromRow({ delivery_fee_upto_2_km: null })).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(deliveryFeeConfigFromRow({ delivery_fee_upto_2_km: '' })).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
  });
});
