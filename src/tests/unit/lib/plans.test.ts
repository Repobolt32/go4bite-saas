import { describe, it, expect } from 'vitest';
import {
  PLANS,
  resolvePlan,
  computeOverage,
  getIstBillingMonthStart,
  getIstDayOfMonth,
  getIstBillingMonthLabel,
  daysUntilPlanExpiry,
} from '@/lib/plans';

describe('plan catalog (final pricing 2026-09-27)', () => {
  it('matches owner-signed pricing', () => {
    expect(PLANS.starter).toMatchObject({ priceINR: 999, includedOrders: 250, overageRateINR: 2.5 });
    expect(PLANS.growth).toMatchObject({ priceINR: 2999, includedOrders: 1000, overageRateINR: 2.5 });
    expect(PLANS.pro).toMatchObject({ priceINR: 6999, includedOrders: null });
    expect(PLANS.enterprise).toMatchObject({ priceINR: null, includedOrders: null });
  });

  it('resolvePlan returns null for legacy/unknown ids', () => {
    expect(resolvePlan(null)).toBeNull();
    expect(resolvePlan(undefined)).toBeNull();
    expect(resolvePlan('nonsense')).toBeNull();
    expect(resolvePlan('starter')?.name).toBe('Starter');
  });
});

describe('computeOverage', () => {
  it('zero when under plan', () => {
    expect(computeOverage(42, 250, 2.5)).toEqual({ overageOrders: 0, chargeINR: 0 });
  });
  it('zero at exact limit', () => {
    expect(computeOverage(250, 250, 2.5)).toEqual({ overageOrders: 0, chargeINR: 0 });
  });
  it('312 used → 62 over → ₹155', () => {
    expect(computeOverage(312, 250, 2.5)).toEqual({ overageOrders: 62, chargeINR: 155 });
  });
  it('unlimited (null included) never accrues', () => {
    expect(computeOverage(99999, null, 2.5)).toEqual({ overageOrders: 0, chargeINR: 0 });
  });
});

describe('IST billing month', () => {
  it('month starts at IST midnight (18:30 UTC prior day)', () => {
    expect(getIstBillingMonthStart(Date.UTC(2026, 8, 15, 10, 0, 0))).toBe('2026-08-31T18:30:00.000Z');
  });

  it('rolls over exactly at 00:00 IST', () => {
    expect(getIstBillingMonthStart(Date.UTC(2026, 8, 30, 18, 29, 59))).toBe('2026-08-31T18:30:00.000Z');
    expect(getIstBillingMonthStart(Date.UTC(2026, 8, 30, 18, 30, 0))).toBe('2026-09-30T18:30:00.000Z');
  });

  it('label uses IST month/year', () => {
    expect(getIstBillingMonthLabel(Date.UTC(2026, 8, 30, 18, 29, 59))).toBe('September 2026');
    expect(getIstBillingMonthLabel(Date.UTC(2026, 8, 30, 18, 30, 0))).toBe('October 2026');
  });

  it('day of month computed in IST', () => {
    expect(getIstDayOfMonth(Date.UTC(2026, 8, 30, 18, 30, 0))).toEqual({ day: 1, daysInMonth: 31 });
    expect(getIstDayOfMonth(Date.UTC(2026, 8, 15, 10, 0, 0))).toEqual({ day: 15, daysInMonth: 30 });
  });
});

describe('daysUntilPlanExpiry', () => {
  it('null for missing or invalid dates', () => {
    expect(daysUntilPlanExpiry(null)).toBeNull();
    expect(daysUntilPlanExpiry(undefined)).toBeNull();
    expect(daysUntilPlanExpiry('not-a-date')).toBeNull();
  });

  it('counts up to 23:59:59 IST on the expiry date', () => {
    const now = Date.UTC(2026, 8, 28, 12, 0, 0); // Sep 28 17:30 IST → Sep 30 23:59:59 IST ≈ 2.27d → ceil 3
    expect(daysUntilPlanExpiry('2026-09-30', now)).toBe(3);
  });
});
