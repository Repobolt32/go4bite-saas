/**
 * Shared trip pricing for both combine paths (combineAndDispatch + combineHeldPair).
 *
 * #148: a batch pays each stop its own rider base pay (frozen on the order at
 * placement, or computed from the tenant's rider_base_rate_per_km for legacy
 * rows). There is no trip discount, no dead-mile term, and it never reads the
 * customer's delivery_fee.
 */
export interface TripPricing {
  feeA: number;
  feeB: number;
  tripDeadMiles: 0;
  tripEarning: number;
}

export function priceTrip(basePayA: number, basePayB: number): TripPricing {
  if (!Number.isFinite(basePayA) || !Number.isFinite(basePayB) || basePayA < 0 || basePayB < 0) {
    throw new RangeError(`Invalid stop rider payout: A=${basePayA}, B=${basePayB}`);
  }
  return { feeA: basePayA, feeB: basePayB, tripDeadMiles: 0, tripEarning: basePayA + basePayB };
}
