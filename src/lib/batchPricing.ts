import {
  DEFAULT_RIDER_PAYOUT,
  calculateRiderPayout,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';

/**
 * Shared trip pricing for both combine paths (combineAndDispatch + combineHeldPair).
 * A batch pays each stop its own slab payout; there is no trip discount and no
 * dead-mile term. Live in a non-'use server' module so the sync export is legal.
 */
export function priceTrip(
  distA: number,
  distB: number,
  config: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
) {
  const feeA = calculateRiderPayout(distA, config);
  const feeB = calculateRiderPayout(distB, config);
  const tripEarning = feeA + feeB;
  return { feeA, feeB, tripDeadMiles: 0, tripEarning, ownerSaving: 0 };
}
