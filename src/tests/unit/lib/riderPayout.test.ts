import { describe, it, expect } from 'vitest';
import {
  DEFAULT_RIDER_PAYOUT,
  calculateRiderPayout,
  hasSettlementActivity,
  payoutConfigFromRow,
  validateRiderPayoutConfig,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';

describe('calculateRiderPayout', () => {
  it('pays the <=2 km slab at and below 2 km', () => {
    expect(calculateRiderPayout(0)).toBe(30);
    expect(calculateRiderPayout(1.5)).toBe(30);
    expect(calculateRiderPayout(2)).toBe(30);
  });

  it('pays the 2-3.5 km slab above 2 km and at 3.5 km', () => {
    expect(calculateRiderPayout(2.01)).toBe(40);
    expect(calculateRiderPayout(2.5)).toBe(40);
    expect(calculateRiderPayout(3.5)).toBe(40);
  });

  it('pays rate x total km above 3.5 km, rounded up', () => {
    expect(calculateRiderPayout(3.51)).toBe(43);
    expect(calculateRiderPayout(5)).toBe(60);
    expect(calculateRiderPayout(7.2)).toBe(87);
    expect(calculateRiderPayout(210)).toBe(2520);
  });

  it('uses the provided config', () => {
    const config: RiderPayoutConfig = { upTo2Km: 25, upTo3_5Km: 45, perKmRate: 15 };
    expect(calculateRiderPayout(1, config)).toBe(25);
    expect(calculateRiderPayout(3, config)).toBe(45);
    expect(calculateRiderPayout(4, config)).toBe(60);
  });

  it('rejects invalid distances', () => {
    expect(() => calculateRiderPayout(-0.01)).toThrow(RangeError);
    expect(() => calculateRiderPayout(Number.NaN)).toThrow(RangeError);
    expect(() => calculateRiderPayout(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('validateRiderPayoutConfig', () => {
  it('accepts the defaults', () => {
    expect(validateRiderPayoutConfig(DEFAULT_RIDER_PAYOUT)).toBeNull();
  });

  it('requires whole rupees in range', () => {
    expect(validateRiderPayoutConfig({ upTo2Km: 0, upTo3_5Km: 40, perKmRate: 12 })).toMatch(/2 km/);
    expect(validateRiderPayoutConfig({ upTo2Km: 30.5, upTo3_5Km: 40, perKmRate: 12 })).toMatch(/2 km/);
    expect(validateRiderPayoutConfig({ upTo2Km: 30, upTo3_5Km: 40, perKmRate: 1001 })).toMatch(/Per-km/);
  });

  it('rejects a per-km rate that undercuts the 3.5 km slab', () => {
    expect(validateRiderPayoutConfig({ upTo2Km: 30, upTo3_5Km: 40, perKmRate: 11 }))
      .toBe('Per-km rate must be at least ₹12/km so a 3.5 km trip never pays less than ₹40.');
    expect(validateRiderPayoutConfig({ upTo2Km: 30, upTo3_5Km: 45, perKmRate: 12 })).not.toBeNull();
    expect(validateRiderPayoutConfig({ upTo2Km: 30, upTo3_5Km: 42, perKmRate: 12 })).toBeNull();
  });
});

describe('payoutConfigFromRow', () => {
  it('maps DB column names', () => {
    expect(payoutConfigFromRow({
      rider_pay_up_to_2_km: 25,
      rider_pay_up_to_3_5_km: 45,
      rider_pay_per_km: 15,
    })).toEqual({ upTo2Km: 25, upTo3_5Km: 45, perKmRate: 15 });
  });

  it('falls back to defaults for null, missing, or invalid rows', () => {
    expect(payoutConfigFromRow(null)).toEqual(DEFAULT_RIDER_PAYOUT);
    expect(payoutConfigFromRow({})).toEqual(DEFAULT_RIDER_PAYOUT);
    expect(payoutConfigFromRow({
      rider_pay_up_to_2_km: 30,
      rider_pay_up_to_3_5_km: 40,
      rider_pay_per_km: 1,
    })).toEqual(DEFAULT_RIDER_PAYOUT);
  });
});

describe('hasSettlementActivity', () => {
  it('is true whenever at least one delivered row exists', () => {
    expect(hasSettlementActivity([{ rider_earning: 0 }], [], [])).toBe(true);
  });

  it('is true for a payable stage-3 or owner-UTF stage-2 earning', () => {
    expect(hasSettlementActivity([], [{ rider_earning: 49, cancellation_stage: 3 }], [])).toBe(true);
    expect(
      hasSettlementActivity(
        [],
        [{ rider_earning: 40, cancellation_stage: 2, utf_at: '2026-12-12T03:00:00.000Z' }],
        [],
      ),
    ).toBe(true);
    expect(hasSettlementActivity([], [{ rider_earning: 0, cancellation_stage: 3 }], [])).toBe(false);
  });

  it('is false for a customer stage-0/1/2 cancellation', () => {
    expect(hasSettlementActivity([], [{ rider_earning: 49, cancellation_stage: 2, utf_at: null }], [])).toBe(false);
    expect(hasSettlementActivity([], [{ rider_earning: 49, cancellation_stage: 1 }], [])).toBe(false);
    expect(hasSettlementActivity([], [{ rider_earning: 49, cancellation_stage: 0 }], [])).toBe(false);
  });

  it('is false when only return rows exist (a return leg never pays)', () => {
    expect(hasSettlementActivity([], [], [
      { status: 'returned', penalty_amount: 0 },
    ])).toBe(false);
    expect(hasSettlementActivity([], [], [
      { status: 'force_closed', penalty_amount: 100 },
    ])).toBe(false);
  });

  it('is false when there are no rows at all', () => {
    expect(hasSettlementActivity([], [], [])).toBe(false);
  });
});
