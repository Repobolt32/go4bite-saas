import { describe, it, expect, vi } from 'vitest';
import {
  DEFAULT_PEAK_PAY_AMOUNT,
  DEFAULT_PEAK_PAY_ENABLED,
  DEFAULT_PEAK_PAY_END,
  DEFAULT_PEAK_PAY_START,
  DEFAULT_RIDER_PAYOUT,
  buildDissolvedSurvivorPayoutPatch,
  buildStageCancelRiderPayPatch,
  calculatePeakPay,
  calculateReturnPay,
  calculateRiderPayout,
  calculateTripPayout,
  computeSettlementBreakdown,
  computeSettlementCarryForward,
  hasSettlementActivity,
  isInPeakWindow,
  payoutConfigFromRow,
  resolveOrderBasePay,
  resolveOrderDisplayEarning,
  stripReturnPayOnCancel,
  validatePeakPayConfig,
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
    expect(
      payoutConfigFromRow({
        rider_base_rate_per_km: 18,
        return_pay_enabled: true,
        return_pay_per_km: 5,
        peak_pay_enabled: true,
        peak_pay_start: '19:00',
        peak_pay_end: '22:00',
        peak_pay_amount: 20,
      }),
    ).toEqual({
      perKmRate: 18,
      returnPayEnabled: true,
      returnPayPerKm: 5,
      peakPayEnabled: true,
      peakPayStart: '19:00',
      peakPayEnd: '22:00',
      peakPayAmount: 20,
    });
    expect(payoutConfigFromRow({ rider_base_rate_per_km: 18 })).toEqual({
      perKmRate: 18,
      returnPayEnabled: false,
      returnPayPerKm: 3,
      peakPayEnabled: DEFAULT_PEAK_PAY_ENABLED,
      peakPayStart: DEFAULT_PEAK_PAY_START,
      peakPayEnd: DEFAULT_PEAK_PAY_END,
      peakPayAmount: DEFAULT_PEAK_PAY_AMOUNT,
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
      peakPayEnabled: false,
      peakPayStart: null,
      peakPayEnd: null,
      peakPayAmount: 0,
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
      peakPayEnabled: false,
      peakPayStart: null,
      peakPayEnd: null,
      peakPayAmount: 0,
    });
    // Invalid peak pay falls back to peak pay off without breaking return pay
    expect(
      payoutConfigFromRow({
        rider_base_rate_per_km: 15,
        return_pay_enabled: true,
        return_pay_per_km: 5,
        peak_pay_enabled: true,
        peak_pay_start: '22:00',
        peak_pay_end: '19:00',
        peak_pay_amount: 20,
      }),
    ).toEqual({
      perKmRate: 15,
      returnPayEnabled: true,
      returnPayPerKm: 5,
      peakPayEnabled: false,
      peakPayStart: null,
      peakPayEnd: null,
      peakPayAmount: 0,
    });
    expect(
      payoutConfigFromRow({
        rider_base_rate_per_km: 15,
        peak_pay_enabled: false,
        peak_pay_start: '19:00',
        peak_pay_end: '22:00',
        peak_pay_amount: 20,
      }),
    ).toEqual({
      perKmRate: 15,
      returnPayEnabled: false,
      returnPayPerKm: 3,
      peakPayEnabled: false,
      peakPayStart: null,
      peakPayEnd: null,
      peakPayAmount: 0,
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

  it('evaluates peak pay from placedAt in IST when frozenPeakPay is not supplied', () => {
    const cfg: RiderPayoutConfig = {
      perKmRate: 12,
      returnPayEnabled: true,
      returnPayPerKm: 3,
      peakPayEnabled: true,
      peakPayStart: '19:00',
      peakPayEnd: '22:00',
      peakPayAmount: 25,
    };
    // 19:00 IST (13:30 UTC) -> in window
    expect(
      calculateTripPayout(3.4, cfg, { placedAt: '2026-12-27T13:30:00.000Z' }),
    ).toEqual({
      basePay: 48,
      returnPay: 10,
      peakPay: 25,
      total: 83,
    });
    // 22:00 IST (16:30 UTC) -> end exclusive, outside window
    expect(
      calculateTripPayout(3.4, cfg, { placedAt: '2026-12-27T16:30:00.000Z' }),
    ).toEqual({
      basePay: 48,
      returnPay: 10,
      peakPay: 0,
      total: 58,
    });
    // Explicit frozenPeakPay = 0 overrides current window
    expect(
      calculateTripPayout(3.4, cfg, {
        placedAt: '2026-12-27T13:30:00.000Z',
        frozenPeakPay: 0,
      }),
    ).toEqual({
      basePay: 48,
      returnPay: 10,
      peakPay: 0,
      total: 58,
    });
  });
});

describe('isInPeakWindow and calculatePeakPay (Asia/Kolkata [start, end))', () => {
  it('treats start as inclusive and end as exclusive in IST (UTC+05:30)', () => {
    // 18:59 IST = 13:29 UTC -> before window
    expect(isInPeakWindow('2026-12-27T13:29:59.000Z', '19:00', '22:00')).toBe(false);
    // 19:00 IST = 13:30 UTC -> start inclusive
    expect(isInPeakWindow('2026-12-27T13:30:00.000Z', '19:00', '22:00')).toBe(true);
    // 21:59 IST = 16:29 UTC -> inside
    expect(isInPeakWindow('2026-12-27T16:29:00.000Z', '19:00', '22:00')).toBe(true);
    // 22:00 IST = 16:30 UTC -> end exclusive
    expect(isInPeakWindow('2026-12-27T16:30:00.000Z', '19:00', '22:00')).toBe(false);
    // Midnight rollover in IST: 00:00 IST = 18:30 UTC previous day
    expect(isInPeakWindow(new Date('2026-12-26T18:30:00.000Z'), '00:00', '02:00')).toBe(true);
    expect(isInPeakWindow(new Date('2026-12-26T20:30:00.000Z'), '00:00', '02:00')).toBe(false);
  });

  it('returns false for missing, malformed, or inverted windows and invalid timestamps', () => {
    expect(isInPeakWindow('2026-12-27T14:00:00.000Z', null, '22:00')).toBe(false);
    expect(isInPeakWindow('2026-12-27T14:00:00.000Z', '19:00', null)).toBe(false);
    expect(isInPeakWindow('2026-12-27T14:00:00.000Z', '22:00', '19:00')).toBe(false);
    expect(isInPeakWindow('2026-12-27T14:00:00.000Z', '19:00', '19:00')).toBe(false);
    expect(isInPeakWindow('not-a-date', '19:00', '22:00')).toBe(false);
  });

  it('computes peak bonus only when enabled, valid amount, and inside IST window', () => {
    const enabledCfg = {
      peakPayEnabled: true,
      peakPayStart: '19:00',
      peakPayEnd: '22:00',
      peakPayAmount: 30,
    };
    expect(calculatePeakPay(enabledCfg, '2026-12-27T14:00:00.000Z')).toBe(30);
    expect(calculatePeakPay(enabledCfg, '2026-12-27T17:00:00.000Z')).toBe(0);
    expect(calculatePeakPay({ ...enabledCfg, peakPayEnabled: false }, '2026-12-27T14:00:00.000Z')).toBe(0);
  });
});

describe('validatePeakPayConfig', () => {
  it('accepts valid enabled and disabled configs', () => {
    expect(
      validatePeakPayConfig({
        peakPayEnabled: false,
        peakPayStart: null,
        peakPayEnd: null,
        peakPayAmount: 0,
      }),
    ).toBeNull();
    expect(
      validatePeakPayConfig({
        peakPayEnabled: false,
        peakPayStart: '19:00',
        peakPayEnd: '22:00',
        peakPayAmount: 0,
      }),
    ).toBeNull();
    expect(
      validatePeakPayConfig({
        peakPayEnabled: true,
        peakPayStart: '19:00',
        peakPayEnd: '22:00',
        peakPayAmount: 1,
      }),
    ).toBeNull();
    expect(
      validatePeakPayConfig({
        peakPayEnabled: true,
        peakPayStart: '00:00',
        peakPayEnd: '23:59',
        peakPayAmount: 1000,
      }),
    ).toBeNull();
  });

  it('rejects missing times, bad 24h format, start >= end, and out-of-range amounts', () => {
    expect(
      validatePeakPayConfig({
        peakPayEnabled: true,
        peakPayStart: null,
        peakPayEnd: null,
        peakPayAmount: 20,
      }),
    ).toMatch(/required/i);
    expect(
      validatePeakPayConfig({
        peakPayEnabled: false,
        peakPayStart: '19:00',
        peakPayEnd: null,
        peakPayAmount: 0,
      }),
    ).toMatch(/together/i);
    expect(
      validatePeakPayConfig({
        peakPayEnabled: true,
        peakPayStart: '19:00',
        peakPayEnd: '24:00',
        peakPayAmount: 20,
      }),
    ).toMatch(/HH:MM/i);
    expect(
      validatePeakPayConfig({
        peakPayEnabled: true,
        peakPayStart: '22:00',
        peakPayEnd: '19:00',
        peakPayAmount: 20,
      }),
    ).toMatch(/after start time/i);
    expect(
      validatePeakPayConfig({
        peakPayEnabled: true,
        peakPayStart: '19:00',
        peakPayEnd: '19:00',
        peakPayAmount: 20,
      }),
    ).toMatch(/after start time/i);
    for (const bad of [0, -1, 10.5, 1001, Number.NaN]) {
      expect(
        validatePeakPayConfig({
          peakPayEnabled: true,
          peakPayStart: '19:00',
          peakPayEnd: '22:00',
          peakPayAmount: bad,
        }),
      ).toMatch(/between ₹1 and ₹1,?000/i);
    }
    expect(
      validatePeakPayConfig({
        peakPayEnabled: false,
        peakPayStart: null,
        peakPayEnd: null,
        peakPayAmount: 20,
      }),
    ).toMatch(/₹0 when peak pay is disabled/i);
    expect(
      validateRiderPayoutConfig({
        perKmRate: 12,
        peakPayEnabled: true,
        peakPayStart: '22:00',
        peakPayEnd: '19:00',
        peakPayAmount: 20,
      }),
    ).toMatch(/after start time/i);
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

  it('ignores return rows with no unapplied penalty (a return leg never pays)', () => {
    expect(hasSettlementActivity([], [], [
      { status: 'returned', penalty_amount: 0 },
    ])).toBe(false);
    expect(hasSettlementActivity([], [], [
      { status: 'force_closed', penalty_amount: 100 },
    ])).toBe(false);
  });

  it('is true for a penalty-only week with an unapplied penalty', () => {
    expect(
      hasSettlementActivity([], [], [], [{ penalty_amount: 100 }]),
    ).toBe(true);
    expect(
      hasSettlementActivity([], [], [], [{ penalty_amount: 0 }]),
    ).toBe(false);
  });

  it('is false when there are no rows at all', () => {
    expect(hasSettlementActivity([], [], [])).toBe(false);
    expect(hasSettlementActivity([], [], [], [])).toBe(false);
  });
});

describe('computeSettlementCarryForward (ADR 0002)', () => {
  it('floors cash paid at zero and carries the shortfall as positive debt', () => {
    // ₹216 earned against a ₹410 penalty: net -₹194, cash 0, debt ₹194.
    expect(
      computeSettlementCarryForward({ grossEarnings: 216, appliedPenalties: 410, carriedDebt: 0 }),
    ).toEqual({
      grossEarnings: 216,
      appliedPenalties: 410,
      carriedDebt: 0,
      net: -194,
      cashPaid: 0,
      outstandingDebt: 194,
    });
  });

  it('settles a penalty-only week as zero cash and positive debt', () => {
    expect(
      computeSettlementCarryForward({ grossEarnings: 0, appliedPenalties: 100, carriedDebt: 0 }),
    ).toMatchObject({ net: -100, cashPaid: 0, outstandingDebt: 100 });
  });

  it('absorbs prior debt from later earnings before paying cash', () => {
    // Next week: ₹300 earned, ₹194 debt carried -> cash ₹106, debt ₹0.
    expect(
      computeSettlementCarryForward({ grossEarnings: 300, appliedPenalties: 0, carriedDebt: 194 }),
    ).toMatchObject({ net: 106, cashPaid: 106, outstandingDebt: 0 });
  });

  it('adds new penalties to carried debt when earnings cannot absorb both', () => {
    expect(
      computeSettlementCarryForward({ grossEarnings: 100, appliedPenalties: 50, carriedDebt: 194 }),
    ).toMatchObject({ net: -144, cashPaid: 0, outstandingDebt: 144 });
  });

  it('never produces negative cash or negative debt', () => {
    const r = computeSettlementCarryForward({ grossEarnings: 500, appliedPenalties: 0, carriedDebt: 0 });
    expect(r.cashPaid).toBe(500);
    expect(r.outstandingDebt).toBe(0);
  });
});

describe('resolveOrderDisplayEarning', () => {
  const cfg: RiderPayoutConfig = {
    perKmRate: 15,
    returnPayEnabled: true,
    returnPayPerKm: 4,
    peakPayEnabled: true,
    peakPayStart: '18:00',
    peakPayEnd: '22:00',
    peakPayAmount: 25,
  };

  it('returns stored rider_earning directly without recomputing', () => {
    expect(
      resolveOrderDisplayEarning(
        { rider_earning: 52, distance_km: 3, created_at: '2026-12-27T14:00:00.000Z' },
        cfg,
      ),
    ).toBe(52);
    expect(resolveOrderDisplayEarning({ rider_earning: 0, distance_km: 3 }, cfg)).toBe(0);
  });

  it('falls back to calculateTripPayout using created_at when rider_earning is null', () => {
    // 3 km * 15 = 45 base + 3 * 4 = 12 return + 25 peak (19:30 IST) = 82
    expect(
      resolveOrderDisplayEarning(
        { rider_earning: null, distance_km: 3, created_at: '2026-12-27T14:00:00.000Z' },
        cfg,
      ),
    ).toBe(82);
  });

  it('returns 0 when both rider_earning and distance_km are null', () => {
    expect(resolveOrderDisplayEarning({ rider_earning: null, distance_km: null }, cfg)).toBe(0);
  });
});

describe('buildDissolvedSurvivorPayoutPatch', () => {
  const cfg: RiderPayoutConfig = {
    perKmRate: 15,
    returnPayEnabled: true,
    returnPayPerKm: 3,
    peakPayEnabled: true,
    peakPayStart: '19:00',
    peakPayEnd: '22:00',
    peakPayAmount: 30,
  };

  it('restores solo base, return, and frozen peak pay when distance_km is valid', () => {
    expect(
      buildDissolvedSurvivorPayoutPatch(
        { rider_base_pay: 36, rider_return_pay: 0, rider_peak_pay: 15, rider_earning: 51, distance_km: 3.4 },
        cfg,
      ),
    ).toEqual({
      rider_base_pay: 36,
      rider_return_pay: 10,
      rider_earning: 61,
    });
  });

  it('does not invent peak pay for null rider_peak_pay when distance_km is valid', () => {
    expect(
      buildDissolvedSurvivorPayoutPatch(
        { rider_base_pay: null, rider_peak_pay: null, rider_earning: null, distance_km: 3 },
        cfg,
      ),
    ).toEqual({
      rider_base_pay: 45,
      rider_return_pay: 9,
      rider_earning: 54,
    });
  });

  it('falls back to frozen base + stored return/peak when distance_km is missing', () => {
    expect(
      buildDissolvedSurvivorPayoutPatch(
        { rider_base_pay: 24, rider_return_pay: 6, rider_peak_pay: 10, distance_km: null },
        cfg,
      ),
    ).toEqual({ rider_earning: 40 });
  });

  it('returns empty patch when both distance_km and base/earning are missing', () => {
    expect(buildDissolvedSurvivorPayoutPatch({ distance_km: null }, cfg)).toEqual({});
  });
});

describe('buildStageCancelRiderPayPatch', () => {
  it('strips return and peak pay on stage-3 cancel with rider', async () => {
    const resolveConfig = vi.fn().mockResolvedValue({ perKmRate: 15 });
    await expect(
      buildStageCancelRiderPayPatch(
        { rider_id: 'r1', rider_base_pay: 45, rider_earning: 65, distance_km: 3 },
        3,
        resolveConfig,
      ),
    ).resolves.toEqual({
      rider_return_pay: 0,
      rider_peak_pay: 0,
      rider_earning: 45,
    });
    expect(resolveConfig).not.toHaveBeenCalled();
  });

  it('falls back to resolveConfig and distance_km on legacy stage-3 orders without stored pay', async () => {
    const resolveConfig = vi.fn().mockResolvedValue({ perKmRate: 15 });
    await expect(
      buildStageCancelRiderPayPatch(
        { rider_id: 'r1', rider_base_pay: null, rider_earning: null, distance_km: 3 },
        3,
        resolveConfig,
      ),
    ).resolves.toEqual({
      rider_return_pay: 0,
      rider_peak_pay: 0,
      rider_earning: 45,
    });
    expect(resolveConfig).toHaveBeenCalledOnce();
  });

  it('zeroes earning, return, and peak pay on stage-2 cancel with rider', async () => {
    const resolveConfig = vi.fn();
    await expect(
      buildStageCancelRiderPayPatch(
        { rider_id: 'r1', rider_base_pay: 45, rider_earning: 65 },
        2,
        resolveConfig,
      ),
    ).resolves.toEqual({
      rider_earning: 0,
      rider_return_pay: 0,
      rider_peak_pay: 0,
    });
    expect(resolveConfig).not.toHaveBeenCalled();
  });

  it('returns empty patch when no rider is assigned or stage is 0/1', async () => {
    const resolveConfig = vi.fn();
    await expect(buildStageCancelRiderPayPatch({ rider_id: null }, 3, resolveConfig)).resolves.toEqual({});
    await expect(buildStageCancelRiderPayPatch({ rider_id: 'r1' }, 1, resolveConfig)).resolves.toEqual({});
    expect(resolveConfig).not.toHaveBeenCalled();
  });
});
