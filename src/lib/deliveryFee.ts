/**
 * S2-02: the customer's delivery fee and the rider's pay are the same number.
 *
 * The owner sets one per-started-kilometre rate on the tenant's settings row.
 * Under 2 km the fee never drops below the ₹20 floor; at 2 km or more it is
 * exactly the start-of-kilometre ceiling times the rate. The old
 * deployment-global slab ladder is retired — there is no second formula.
 */

/** Proposed default for a fresh tenant (confirmed in the S2 spec notes). */
export const DEFAULT_DELIVERY_RATE_PER_KM = 12;

/** Whole-rupee sanity bounds for a tenant-configured rate. */
export const MIN_DELIVERY_RATE_PER_KM = 1;
export const MAX_DELIVERY_RATE_PER_KM = 1000;

/** Short trips are floored so the rider still covers the trip. */
export const MIN_DELIVERY_FEE_RUPEES = 20;
export const DELIVERY_FLOOR_KM = 2;

export interface DeliveryFeeConfig {
  perKmRate: number;
}

export const DEFAULT_DELIVERY_FEE_CONFIG: DeliveryFeeConfig = {
  perKmRate: DEFAULT_DELIVERY_RATE_PER_KM,
};

// Distances arrive as floats (road distance in km). A value a hair over a whole
// kilometre is the same started kilometre, not the next one.
const STARTED_KM_EPSILON = 1e-9;

export function calculateDeliveryFee(
  distanceKm: number,
  config: DeliveryFeeConfig = DEFAULT_DELIVERY_FEE_CONFIG,
): number {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError(
      `Invalid delivery distance: ${distanceKm}. Distance must be a non-negative finite number.`,
    );
  }
  const rate = Number(config?.perKmRate);
  if (!Number.isInteger(rate) || rate < MIN_DELIVERY_RATE_PER_KM || rate > MAX_DELIVERY_RATE_PER_KM) {
    throw new RangeError(
      `Invalid delivery rate: ${config?.perKmRate}. Rate must be a whole rupee between ₹${MIN_DELIVERY_RATE_PER_KM} and ₹${MAX_DELIVERY_RATE_PER_KM}.`,
    );
  }

  const startedKm = Math.ceil(distanceKm - STARTED_KM_EPSILON);
  const meteredFee = startedKm * rate;
  return distanceKm < DELIVERY_FLOOR_KM
    ? Math.max(MIN_DELIVERY_FEE_RUPEES, meteredFee)
    : meteredFee;
}

export function validateDeliveryFeeConfig(config: DeliveryFeeConfig): string | null {
  const rate = Number(config?.perKmRate);
  if (
    !Number.isInteger(rate) ||
    rate < MIN_DELIVERY_RATE_PER_KM ||
    rate > MAX_DELIVERY_RATE_PER_KM
  ) {
    return `Delivery rate must be a whole rupee between ₹${MIN_DELIVERY_RATE_PER_KM} and ₹${MAX_DELIVERY_RATE_PER_KM} per km.`;
  }
  return null;
}

function pick(rowValue: unknown, fallback: number): number {
  if (rowValue === null || rowValue === undefined || rowValue === '') return fallback;
  const n = Number(rowValue);
  return Number.isFinite(n) && n >= MIN_DELIVERY_RATE_PER_KM && n <= MAX_DELIVERY_RATE_PER_KM
    ? Math.trunc(n)
    : fallback;
}

export function deliveryFeeConfigFromRow(
  row: Record<string, unknown> | null | undefined,
): DeliveryFeeConfig {
  return {
    perKmRate: pick(row?.delivery_rate_per_km, DEFAULT_DELIVERY_RATE_PER_KM),
  };
}
