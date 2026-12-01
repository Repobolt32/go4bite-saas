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

export interface SettlementReturnRow { status?: string | null; return_leg_earning?: number | null; penalty_amount?: number | null; }

export interface SettlementBreakdown {
  deliveredEarnings: number;
  cancelledLegEarnings: number;
  returnLegEarnings: number;
  penaltyTotal: number;
  netTotal: number;
}

export function computeSettlementBreakdown(
  delivered: Array<{ rider_earning?: number | null; distance_km?: number | null }>,
  cancelledAfterPickup: Array<{ rider_earning?: number | null }> = [],
  returns: SettlementReturnRow[] = [],
  payoutConfig: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): SettlementBreakdown {
  let deliveredEarnings = 0;
  for (const o of delivered) {
    deliveredEarnings +=
      o.rider_earning ?? (o.distance_km != null ? calculateRiderPayout(o.distance_km, payoutConfig) : 0);
  }

  const cancelledLegEarnings = cancelledAfterPickup.reduce(
    (sum, o) => sum + Number(o.rider_earning ?? 0),
    0,
  );

  let returnLegEarnings = 0;
  let penaltyTotal = 0;
  for (const r of returns) {
    if (r.status === 'returned') returnLegEarnings += Number(r.return_leg_earning ?? 0);
    penaltyTotal += Number(r.penalty_amount ?? 0);
  }

  return {
    deliveredEarnings,
    cancelledLegEarnings,
    returnLegEarnings,
    penaltyTotal,
    netTotal: deliveredEarnings + cancelledLegEarnings + returnLegEarnings - penaltyTotal,
  };
}

export function hasSettlementActivity(
  delivered: ReadonlyArray<{ rider_earning?: number | null; distance_km?: number | null }>,
  cancelledAfterPickup: ReadonlyArray<{ rider_earning?: number | null }> = [],
  returns: ReadonlyArray<SettlementReturnRow> = [],
): boolean {
  if (delivered.length > 0) return true;
  if (cancelledAfterPickup.some((o) => Number(o.rider_earning ?? 0) !== 0)) return true;
  return returns.some((r) => r.status === 'returned' && Number(r.return_leg_earning ?? 0) !== 0);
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
