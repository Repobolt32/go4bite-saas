export interface RiderPayoutConfig {
  upTo2Km: number;
  upTo3_5Km: number;
  perKmRate: number;
}

export const DEFAULT_RIDER_PAYOUT: RiderPayoutConfig = {
  upTo2Km: 30,
  upTo3_5Km: 40,
  perKmRate: 12,
};

const MIN_RUPEE = 1;
const MAX_RUPEE = 1000;

function isWholeRupee(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_RUPEE && value <= MAX_RUPEE;
}

export function calculateRiderPayout(
  distanceKm: number,
  config: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): number {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError(
      `Invalid delivery distance: ${distanceKm}. Distance must be a non-negative finite number.`,
    );
  }
  if (distanceKm <= 2) return config.upTo2Km;
  if (distanceKm <= 3.5) return config.upTo3_5Km;
  return Math.ceil(config.perKmRate * distanceKm - 1e-9);
}

/**
 * A cancelled order line is payable only when the rider's trip was committed
 * to under the S2 rules:
 * - stage 3 (customer cancel after dispatch) pays the delivery fee once;
 * - an owner Unable-to-Fulfil at stage 2 (`utf_at` stamped) pays the same fee
 *   at the owner's expense;
 * - customer stage 0/1/2 cancellations pay nothing.
 */
export interface SettlementCancelledRow {
  rider_earning?: number | null;
  cancellation_stage?: number | string | null;
  utf_at?: string | null;
}

export function isSettlementPayableCancellation(row: SettlementCancelledRow): boolean {
  const stage = Number(row.cancellation_stage);
  if (stage === 3) return true;
  return stage === 2 && row.utf_at != null;
}

/** A return leg is never paid; only its capped penalty is deducted. */
export interface SettlementReturnRow { status?: string | null; penalty_amount?: number | null; }

export interface SettlementBreakdown {
  deliveredEarnings: number;
  cancelledLegEarnings: number;
  penaltyTotal: number;
  netTotal: number;
}

export function computeSettlementBreakdown(
  delivered: Array<{ rider_earning?: number | null; distance_km?: number | null }>,
  cancelledAfterPickup: SettlementCancelledRow[] = [],
  returns: SettlementReturnRow[] = [],
  payoutConfig: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): SettlementBreakdown {
  let deliveredEarnings = 0;
  for (const o of delivered) {
    deliveredEarnings +=
      o.rider_earning ?? (o.distance_km != null ? calculateRiderPayout(o.distance_km, payoutConfig) : 0);
  }

  const cancelledLegEarnings = cancelledAfterPickup
    .filter(isSettlementPayableCancellation)
    .reduce((sum, o) => sum + Number(o.rider_earning ?? 0), 0);

  // ADR-0003/0005: a return leg is never paid. The owner's capped, evidenced
  // penalty is the only return-related money line, and it is deducted.
  const penaltyTotal = returns.reduce((sum, r) => sum + Number(r.penalty_amount ?? 0), 0);

  return {
    deliveredEarnings,
    cancelledLegEarnings,
    penaltyTotal,
    netTotal: deliveredEarnings + cancelledLegEarnings - penaltyTotal,
  };
}

export function hasSettlementActivity(
  delivered: ReadonlyArray<{ rider_earning?: number | null; distance_km?: number | null }>,
  cancelledAfterPickup: ReadonlyArray<SettlementCancelledRow> = [],
  _returns: ReadonlyArray<SettlementReturnRow> = [],
): boolean {
  if (delivered.length > 0) return true;
  // Penalties alone do not create a payable week; they are deducted from a
  // week that already earned something.
  return cancelledAfterPickup.some(
    (o) => isSettlementPayableCancellation(o) && Number(o.rider_earning ?? 0) !== 0,
  );
}

export function validateRiderPayoutConfig(config: RiderPayoutConfig): string | null {
  if (!isWholeRupee(config.upTo2Km)) {
    return 'Up-to-2 km payout must be a whole number between ₹1 and ₹1,000.';
  }
  if (!isWholeRupee(config.upTo3_5Km)) {
    return '2–3.5 km payout must be a whole number between ₹1 and ₹1,000.';
  }
  if (!isWholeRupee(config.perKmRate)) {
    return 'Per-km rate must be a whole number between ₹1 and ₹1,000.';
  }
  if (config.perKmRate * 3.5 < config.upTo3_5Km) {
    const minRate = Math.ceil(config.upTo3_5Km / 3.5);
    return `Per-km rate must be at least ₹${minRate}/km so a 3.5 km trip never pays less than ₹${config.upTo3_5Km}.`;
  }
  return null;
}

export function payoutConfigFromRow(
  row: Record<string, unknown> | null | undefined,
): RiderPayoutConfig {
  const config: RiderPayoutConfig = {
    upTo2Km: Number(row?.rider_pay_up_to_2_km ?? DEFAULT_RIDER_PAYOUT.upTo2Km),
    upTo3_5Km: Number(row?.rider_pay_up_to_3_5_km ?? DEFAULT_RIDER_PAYOUT.upTo3_5Km),
    perKmRate: Number(row?.rider_pay_per_km ?? DEFAULT_RIDER_PAYOUT.perKmRate),
  };
  return validateRiderPayoutConfig(config) === null ? config : DEFAULT_RIDER_PAYOUT;
}
