import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), log: vi.fn() },
}));

import { logger } from '@/lib/logger';
import {
  calculateDeliveryFee,
  DELIVERY_FEE_SLABS,
  AFTER_5KM_BASE,
  AFTER_5KM_PER_KM,
} from '@/lib/pricing';

describe('pricing utility logic', () => {
  describe('calculateDeliveryFee', () => {
    it('should return ₹30 delivery fee for distance <= 2km', () => {
      const fee = calculateDeliveryFee(1.5);
      expect(fee).toBe(DELIVERY_FEE_SLABS.UPTO_2KM);
    });

    it('should return ₹35 delivery fee for distance between 2km and 3km', () => {
      const fee = calculateDeliveryFee(2.5);
      expect(fee).toBe(DELIVERY_FEE_SLABS.UPTO_3KM);
    });

    it('should return ₹45 delivery fee for distance between 3km and 5km', () => {
      const fee = calculateDeliveryFee(4.8);
      expect(fee).toBe(DELIVERY_FEE_SLABS.UPTO_5KM);
    });

    it('should return slab fee exactly at boundary limits', () => {
      expect(calculateDeliveryFee(2)).toBe(DELIVERY_FEE_SLABS.UPTO_2KM);
      expect(calculateDeliveryFee(3)).toBe(DELIVERY_FEE_SLABS.UPTO_3KM);
      expect(calculateDeliveryFee(5)).toBe(DELIVERY_FEE_SLABS.UPTO_5KM);
    });

    it('should calculate per-km delivery fee dynamically for distance > 5km', () => {
      const distance = 7.2;
      const fee = calculateDeliveryFee(distance);
      // fee(7.2km)=15 + ceil(7.2)*7 = 15+56 = 71 per canonical doc docs/rider_earning.md:105
      expect(fee).toBe(AFTER_5KM_BASE + Math.ceil(distance) * AFTER_5KM_PER_KM);
      expect(fee).toBe(71);
    });

    it('HUNT-M09: should throw RangeError for negative distance or NaN/Infinity', () => {
      expect(() => calculateDeliveryFee(-5)).toThrow(RangeError);
      expect(() => calculateDeliveryFee(-0.01)).toThrow(RangeError);
      expect(() => calculateDeliveryFee(NaN)).toThrow(RangeError);
      expect(() => calculateDeliveryFee(Infinity)).toThrow(RangeError);
      expect(() => calculateDeliveryFee(-Infinity)).toThrow(RangeError);
    });
  });

  describe('specific user requested cases (5km, 7km, 210km)', () => {
    it('should correctly calculate delivery fee for 5km', () => {
      expect(calculateDeliveryFee(5)).toBe(45);
    });

    it('should correctly calculate delivery fee for 7km', () => {
      // fee(7km)=15 + ceil(7)*7 = 15+49 = 64 per canonical doc
      expect(calculateDeliveryFee(7)).toBe(64);
    });

    it('should correctly calculate delivery fee for 210km', () => {
      // fee(210km)=15 + 210*7 = 1485 per canonical doc
      expect(calculateDeliveryFee(210)).toBe(1485);
    });
  });

  describe('edge cases', () => {
    it('should handle exactly 0km distance gracefully', () => {
      expect(calculateDeliveryFee(0)).toBe(30);
    });

    it('should handle boundary transition values correctly', () => {
      expect(calculateDeliveryFee(2)).toBe(30);
      expect(calculateDeliveryFee(2.0001)).toBe(35);
      expect(calculateDeliveryFee(3)).toBe(35);
      expect(calculateDeliveryFee(3.0001)).toBe(45);
      expect(calculateDeliveryFee(5)).toBe(45);
      // fee(5.0001km)=15 + ceil(5.0001)*7 = 15+6*7 = 57 per canonical doc — no ₹23 cliff vs 45 at 5km
      expect(calculateDeliveryFee(5.0001)).toBe(57);
      expect(calculateDeliveryFee(4.9999)).toBe(45);
    });

    it('should handle extreme huge distances', () => {
      const distance = 1000;
      // fee(1000km)=15 + ceil(1000)*7 = 15+7000 = 7015 per canonical doc
      expect(calculateDeliveryFee(distance)).toBe(15 + 1000 * 7);
    });
  });
});

const ORIGINAL_ENV = { ...process.env };

describe('pricing env configuration', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('falls back to current defaults when env is unset', async () => {
    delete process.env.DELIVERY_FEE_UPTO_2KM;
    delete process.env.DELIVERY_FEE_UPTO_3KM;
    delete process.env.DELIVERY_FEE_UPTO_5KM;
    delete process.env.AFTER_5KM_BASE;
    delete process.env.AFTER_5KM_PER_KM;
    vi.resetModules();
    const mod = await import('@/lib/pricing');
    expect(mod.DELIVERY_FEE_SLABS).toEqual({ UPTO_2KM: 30, UPTO_3KM: 35, UPTO_5KM: 45 });
    expect(mod.AFTER_5KM_BASE).toBe(15);
    expect(mod.AFTER_5KM_PER_KM).toBe(7);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('reads overrides from env', async () => {
    process.env.DELIVERY_FEE_UPTO_2KM = '40';
    vi.resetModules();
    const mod = await import('@/lib/pricing');
    expect(mod.DELIVERY_FEE_SLABS.UPTO_2KM).toBe(40);
  });

  it('warns and uses default for invalid env values', async () => {
    process.env.AFTER_5KM_BASE = 'not-a-number';
    vi.resetModules();
    const mod = await import('@/lib/pricing');
    expect(mod.AFTER_5KM_BASE).toBe(15);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('AFTER_5KM_BASE'),
    );
  });
});
