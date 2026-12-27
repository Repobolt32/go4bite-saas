import { describe, it, expect, vi, afterEach } from 'vitest';
import { priceTrip } from '@/lib/batchPricing';
import type { RiderPayoutConfig } from '@/lib/riderPayout';

describe('priceTrip (#150 last-stop return pay + frozen peak)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it('pays base only on both stops when return pay is disabled', () => {
    const config: RiderPayoutConfig = {
      perKmRate: 12,
      returnPayEnabled: false,
      returnPayPerKm: 3,
    };
    expect(priceTrip(1.5, 3.4, config)).toEqual({
      feeA: 24,
      feeB: 48,
      basePayA: 24,
      returnPayA: 0,
      peakPayA: 0,
      basePayB: 48,
      returnPayB: 0,
      peakPayB: 0,
      tripDeadMiles: 0,
      tripEarning: 72,
    });
  });

  it('applies return pay to stop 2 (last stop) only when return pay is enabled', () => {
    const config: RiderPayoutConfig = {
      perKmRate: 12,
      returnPayEnabled: true,
      returnPayPerKm: 3,
    };
    // Stop 1 (1.5 km): base 24 + return 0 = 24
    // Stop 2 (3.4 km): base 48 + round(3.4 * 3) = 48 + 10 = 58
    expect(priceTrip(1.5, 3.4, config)).toEqual({
      feeA: 24,
      feeB: 58,
      basePayA: 24,
      returnPayA: 0,
      peakPayA: 0,
      basePayB: 48,
      returnPayB: 10,
      peakPayB: 0,
      tripDeadMiles: 0,
      tripEarning: 82,
    });
  });

  it('preserves each stop frozen peak pay and frozen base pay when provided', () => {
    const config: RiderPayoutConfig = {
      perKmRate: 12,
      returnPayEnabled: true,
      returnPayPerKm: 3,
    };
    expect(
      priceTrip(1.5, 3.4, config, {
        basePayA: 30,
        peakPayA: 25,
        peakPayB: 15,
      }),
    ).toEqual({
      feeA: 55, // 30 + 0 + 25
      feeB: 73, // 48 + 10 + 15
      basePayA: 30,
      returnPayA: 0,
      peakPayA: 25,
      basePayB: 48,
      returnPayB: 10,
      peakPayB: 15,
      tripDeadMiles: 0,
      tripEarning: 128,
    });
  });

  it('never invents peak pay from current clock when peakPayA/B are omitted or null', () => {
    vi.useFakeTimers();
    // 20:00 IST (14:30 UTC) — inside peak window
    vi.setSystemTime(new Date('2026-12-27T14:30:00.000Z'));
    const config: RiderPayoutConfig = {
      perKmRate: 12,
      returnPayEnabled: true,
      returnPayPerKm: 3,
      peakPayEnabled: true,
      peakPayStart: '19:00',
      peakPayEnd: '22:00',
      peakPayAmount: 25,
    };
    expect(priceTrip(1.5, 3.4, config)).toEqual({
      feeA: 24,
      feeB: 58,
      basePayA: 24,
      returnPayA: 0,
      peakPayA: 0,
      basePayB: 48,
      returnPayB: 10,
      peakPayB: 0,
      tripDeadMiles: 0,
      tripEarning: 82,
    });
    expect(priceTrip(1.5, 3.4, config, { peakPayA: null, peakPayB: 25 })).toEqual({
      feeA: 24,
      feeB: 83,
      basePayA: 24,
      returnPayA: 0,
      peakPayA: 0,
      basePayB: 48,
      returnPayB: 10,
      peakPayB: 25,
      tripDeadMiles: 0,
      tripEarning: 107,
    });
  });

  it('rejects invalid stop distances', () => {
    expect(() => priceTrip(-1, 2)).toThrow(RangeError);
    expect(() => priceTrip(2, Number.NaN)).toThrow(RangeError);
  });
});
