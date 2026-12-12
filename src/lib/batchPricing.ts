/**
 * Shared trip pricing for both combine paths (combineAndDispatch + combineHeldPair).
 *
 * S2-10 / ADR-0005: a batch pays EACH stop its own delivery fee — the same
 * number checkout charged that order. There is no trip discount, no dead-mile
 * term, and no second payout formula: the customer's fee is the rider's pay.
 */
export interface TripPricing {
  feeA: number;
  feeB: number;
  tripDeadMiles: 0;
  tripEarning: number;
}

export function priceTrip(feeA: number, feeB: number): TripPricing {
  if (!Number.isFinite(feeA) || !Number.isFinite(feeB) || feeA < 0 || feeB < 0) {
    throw new RangeError(`Invalid stop delivery fee: A=${feeA}, B=${feeB}`);
  }
  return { feeA, feeB, tripDeadMiles: 0, tripEarning: feeA + feeB };
}
