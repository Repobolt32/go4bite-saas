import { describe, it, expect } from 'vitest';
import {
  DEFAULT_RIDER_PAYOUT,
  calculateReturnPay,
  calculateRiderPayout,
  calculateTripPayout,
  computeSettlementBreakdown,
  hasSettlementActivity,
  payoutConfigFromRow,
  resolveOrderBasePay,
  stripReturnPayOnCancel,
  validateReturnPayConfig,
  validateRiderPayoutConfig,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';

describe('calculateRiderPayout (per-started-km + ₹20 floor under 2 km)', () => {
  it('applies ₹20 floor under 2 km at default ₹12/km', () => {
    expect(calculateRiderPayout(0)).toBe(20);
    expect(calculateRiderPayout(0.5)).toBe(20);
    expect(calculateRiderPayout(1)).toBe(20);
    expect(calculateRiderPayout(1.99)).toBe(24);
  });

  it('uses per-started-km rate above floor and at 2 km+', () => {
    expect(calculateRiderPayout(2)).toBe(24);
    expect(calculateRiderPayout(2.01)).toBe(36);
    expect(calculateRiderPayout(3.5)).toBe(48);
    expect(calculateRiderPayout(5)).toBe(60);
    expect(calculateRiderPayout(7.2)).toBe(96);
    expect(calculateRiderPayout(210)).toBe(2520);
  });

  it('treats float epsilon over a whole km as the same started km', () => {
    expect(calculateRiderPayout(2 + 1e-10)).toBe(24);
  });

  it('uses the provided tenant config and applies ₹20 floor only under 2 km', () => {
    const highRate: RiderPayoutConfig = { perKmRate: 25 };
    expect(calculateRiderPayout(1, highRate)).toBe(25);
    expect(calculateRiderPayout(1.5, highRate)).toBe(50);
    expect(calculateRiderPayout(3, highRate)).toBe(75);

    const lowRate: RiderPayoutConfig = { perKmRate: 8 };
    expect(calculateRiderPayout(1.5, lowRate)).toBe(20); // 16 floored to 20
    expect(calculateRiderPayout(2, lowRate)).toBe(16); // at >=2 km, no floor
  });

  it('rejects invalid distances or invalid rates', () => {
    expect(() => calculateRiderPayout(-0.01)).toThrow(RangeError);
    expect(() => calculateRiderPayout(Number.NaN)).toThrow(RangeError);
    expect(() => calculateRiderPayout(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => calculateRiderPayout(2, { perKmRate: 0 })).toThrow(RangeError);
    expect(() => calculateRiderPayout(2, { perKmRate: 1001 })).toThrow(RangeError);
    expect(() => calculateRiderPayout(2, { perKmRate: 12.5 })).toThrow(RangeError);
  });
});

describe('validateRiderPayoutConfig', () => {
  it('accepts defaults and bounds 1..1000', () => {
    expect(validateRiderPayoutConfig(DEFAULT_RIDER_PAYOUT)).toBeNull();
    expect(validateRiderPayoutConfig({ perKmRate: 1 })).toBeNull();
    expect(validateRiderPayoutConfig({ perKmRate: 1000 })).toBeNull();
    expect(validateRiderPayoutConfig({ perKmRate: 12, returnPayEnabled: true, returnPayPerKm: 1 })).toBeNull();
    expect(validateRiderPayoutConfig({ perKmRate: 12, returnPayEnabled: true, returnPayPerKm: 1000 })).toBeNull();
  });

  it('rejects non-integer or out-of-range rates', () => {
    expect(validateRiderPayoutConfig({ perKmRate: 0 })).toMatch(/1 and ₹1,?000/);
    expect(validateRiderPayoutConfig({ perKmRate: -5 })).toMatch(/1 and ₹1,?000/);
    expect(validateRiderPayoutConfig({ perKmRate: 12.5 })).toMatch(/1 and ₹1,?000/);
    expect(validateRiderPayoutConfig({ perKmRate: 1001 })).toMatch(/1 and ₹1,?000/);
  });

  it('validates return pay toggle and per-km bounds 1..1000', () => {
    expect(validateReturnPayConfig({ returnPayEnabled: false, returnPayPerKm: 3 })).toBeNull();
    expect(validateReturnPayConfig({ returnPayEnabled: true, returnPayPerKm: 5 })).toBeNull();
    expect(validateReturnPayConfig({ returnPayEnabled: true, returnPayPerKm: 0 })).toMatch(/1 and ₹1,?000/);
    expect(validateReturnPayConfig({ returnPayEnabled: true, returnPayPerKm: 1001 })).toMatch(/1 and ₹1,?000/);
    expect(validateReturnPayConfig({ returnPayEnabled: true, returnPayPerKm: 2.5 })).toMatch(/1 and ₹1,?000/);
  });
});

describe('payoutConfigFromRow', () => {
  it('maps rider_base_rate_per_km and return pay columns from restaurant_settings_v2', () => {
    expect(payoutConfigFromRow({ rider_base_rate_per_km: 18 })).toEqual({
      perKmRate: 18,
      returnPayEnabled: false,
      returnPayPerKm: 3,
    });
    expect(
      payoutConfigFromRow({
        rider_base_rate_per_km: '22',
        return_pay_enabled: true,
        return_pay_per_km: '5',
      }),
    ).toEqual({
      perKmRate: 22,
      returnPayEnabled: true,
      returnPayPerKm: 5,
    });
  });

  it('ignores delivery_rate_per_km and falls back to default for null/missing/invalid', () => {
    expect(payoutConfigFromRow({ delivery_rate_per_km: 25 })).toEqual(DEFAULT_RIDER_PAYOUT);
    expect(payoutConfigFromRow(null)).toEqual(DEFAULT_RIDER_PAYOUT);
    expect(payoutConfigFromRow({})).toEqual(DEFAULT_RIDER_PAYOUT);
    expect(payoutConfigFromRow({ rider_base_rate_per_km: 0 })).toEqual(DEFAULT_RIDER_PAYOUT);
    expect(payoutConfigFromRow({ rider_base_rate_per_km: 1001 })).toEqual(DEFAULT_RIDER_PAYOUT);
    expect(payoutConfigFromRow({ rider_base_rate_per_km: 12.5 })).toEqual(DEFAULT_RIDER_PAYOUT);
    expect(
      payoutConfigFromRow({
        rider_base_rate_per_km: 15,
        return_pay_enabled: true,
        return_pay_per_km: 0,
      }),
    ).toEqual({
      perKmRate: 15,
      returnPayEnabled: false,
      returnPayPerKm: 3,
    });
  });
});

describe('calculateReturnPay and calculateTripPayout', () => {
  it('returns 0 return pay when disabled', () => {
    expect(calculateReturnPay(3.4, { perKmRate: 12, returnPayEnabled: false, returnPayPerKm: 3 })).toBe(0);
    expect(calculateTripPayout(3.4, { perKmRate: 12, returnPayEnabled: false, returnPayPerKm: 3 })).toEqual({
      basePay: 48,
      returnPay: 0,
      peakPay: 0,
      total: 48,
    });
  });

  it('computes round(distanceKm * returnPayPerKm) at every distance when enabled', () => {
    const cfg: RiderPayoutConfig = { perKmRate: 12, returnPayEnabled: true, returnPayPerKm: 3 };
    expect(calculateReturnPay(0.5, cfg)).toBe(2);   // round(1.5)
    expect(calculateReturnPay(1.4, cfg)).toBe(4);   // round(4.2)
    expect(calculateReturnPay(3.4, cfg)).toBe(10);  // round(10.2)
    expect(calculateTripPayout(3.4, cfg)).toEqual({
      basePay: 48,
      returnPay: 10,
      peakPay: 0,
      total: 58,
    });
  });

  it('omits return pay when includeReturnPay is false and preserves frozenPeakPay', () => {
    const cfg: RiderPayoutConfig = { perKmRate: 12, returnPayEnabled: true, returnPayPerKm: 3 };
    expect(
      calculateTripPayout(3.4, cfg, { includeReturnPay: false, frozenPeakPay: 15 }),
    ).toEqual({
      basePay: 48,
      returnPay: 0,
      peakPay: 15,
      total: 63,
    });
  });
});

describe('stripReturnPayOnCancel', () => {
  it('keeps frozen rider_base_pay and zeroes rider_return_pay and rider_peak_pay', () => {
    expect(stripReturnPayOnCancel({ rider_base_pay: 48, rider_earning: 58 })).toEqual({
      rider_return_pay: 0,
      rider_peak_pay: 0,
      rider_earning: 48,
    });
  });

  it('falls back to stored rider_earning on legacy rows without rider_base_pay', () => {
    expect(stripReturnPayOnCancel({ rider_base_pay: null, rider_earning: 40 })).toEqual({
      rider_return_pay: 0,
      rider_peak_pay: 0,
      rider_earning: 40,
    });
  });

  it('only zeroes return and peak pay when both base and earning are null', () => {
    expect(stripReturnPayOnCancel({ rider_base_pay: null, rider_earning: null })).toEqual({
      rider_return_pay: 0,
      rider_peak_pay: 0,
    });
  });
});

describe('resolveOrderBasePay', () => {
  it('prefers rider_base_pay when present', () => {
    expect(resolveOrderBasePay({ rider_base_pay: 36, rider_earning: 50, distance_km: 5 })).toBe(36);
  });

  it('falls back to stored rider_earning for legacy rows with null rider_base_pay', () => {
    expect(resolveOrderBasePay({ rider_base_pay: null, rider_earning: 42, distance_km: 5 })).toBe(42);
  });

  it('recomputes from distance_km and tenant config when both are null', () => {
    expect(resolveOrderBasePay({ rider_base_pay: null, rider_earning: null, distance_km: 3 }, { perKmRate: 15 })).toBe(45);
    expect(resolveOrderBasePay({ rider_base_pay: null, rider_earning: null, distance_km: null })).toBeNull();
  });
});

describe('computeSettlementBreakdown', () => {
  it('uses stored rider_earning and falls back to tenant per-km calculateRiderPayout when null', () => {
    const breakdown = computeSettlementBreakdown(
      [
        { rider_earning: 40, distance_km: 3 },
        { rider_earning: null, distance_km: 3 },
      ],
      [{ rider_earning: 24, cancellation_stage: 3 }],
      [{ status: 'returned', penalty_amount: 10 }],
      { perKmRate: 15 },
    );
    expect(breakdown).toEqual({
      deliveredEarnings: 85, // 40 + (3 * 15)
      deliveredBasePay: 85,
      deliveredReturnPay: 0,
      deliveredPeakPay: 0,
      cancelledLegEarnings: 24,
      penaltyTotal: 10,
      netTotal: 99,
    });
  });

  it('sums delivered base, return, and peak pay components and falls back legacy rows to base pay', () => {
    const breakdown = computeSettlementBreakdown(
      [
        {
          rider_earning: 59,
          rider_base_pay: 32,
          rider_return_pay: 12,
          rider_peak_pay: 15,
          distance_km: 4,
        },
        // Legacy row with no breakdown columns -> stored earning is base pay
        {
          rider_earning: 40,
          rider_base_pay: null,
          rider_return_pay: null,
          rider_peak_pay: null,
          distance_km: 3,
        },
        // Legacy row with null rider_earning -> distance fallback counts as base pay
        {
          rider_earning: null,
          rider_base_pay: null,
          rider_return_pay: null,
          rider_peak_pay: null,
          distance_km: 2,
        },
      ],
      [{ rider_earning: 24, cancellation_stage: 3 }],
      [{ status: 'returned', penalty_amount: 10 }],
      { perKmRate: 12 },
    );
    expect(breakdown).toEqual({
      deliveredEarnings: 123, // 59 + 40 + 24
      deliveredBasePay: 96,   // 32 + 40 + 24
      deliveredReturnPay: 12,
      deliveredPeakPay: 15,
      cancelledLegEarnings: 24,
      penaltyTotal: 10,
      netTotal: 137,
    });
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
