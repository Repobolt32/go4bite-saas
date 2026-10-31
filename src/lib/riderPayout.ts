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
