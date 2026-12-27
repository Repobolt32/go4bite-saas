import {
  DEFAULT_RIDER_PAYOUT,
  calculateTripPayout,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';

/**
 * Shared trip pricing for combine paths (combineAndDispatch + combineHeldPair)
 * and lost-batch advisories.
 *
 * #150: non-last stop (stop 1) earns base pay + own frozen peak pay (no return
 * pay); last stop (stop 2) earns base pay + return pay + own frozen peak pay.
 * Preserves each stop's frozen base pay when supplied, and never reads customer
 * delivery_fee.
 */
export interface TripPriceOptions {
  basePayA?: number | null;
  basePayB?: number | null;
  peakPayA?: number | null;
  peakPayB?: number | null;
}

export interface TripPricing {
  feeA: number;
  feeB: number;
  basePayA: number;
  returnPayA: number;
  peakPayA: number;
  basePayB: number;
  returnPayB: number;
  peakPayB: number;
  tripDeadMiles: 0;
  tripEarning: number;
}

function pickBasePay(override: number | null | undefined, fallback: number): number {
  if (override != null && Number.isFinite(override) && override >= 0) {
    return override;
  }
  return fallback;
}

export function priceTrip(
  distA: number,
  distB: number,
  config: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
  options?: TripPriceOptions,
): TripPricing {
  const stopA = calculateTripPayout(distA, config, {
    includeReturnPay: false,
    frozenPeakPay: options?.peakPayA ?? 0,
  });
  const stopB = calculateTripPayout(distB, config, {
    includeReturnPay: true,
    frozenPeakPay: options?.peakPayB ?? 0,
  });

  const basePayA = pickBasePay(options?.basePayA, stopA.basePay);
  const returnPayA = 0;
  const peakPayA = stopA.peakPay;
  const feeA = basePayA + returnPayA + peakPayA;

  const basePayB = pickBasePay(options?.basePayB, stopB.basePay);
  const returnPayB = stopB.returnPay;
  const peakPayB = stopB.peakPay;
  const feeB = basePayB + returnPayB + peakPayB;

  return {
    feeA,
    feeB,
    basePayA,
    returnPayA,
    peakPayA,
    basePayB,
    returnPayB,
    peakPayB,
    tripDeadMiles: 0,
    tripEarning: feeA + feeB,
  };
}
