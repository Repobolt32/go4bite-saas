/**
 * Tenant-configurable rider base payout math (#148).
 *
 * Customer delivery charge (`delivery_rate_per_km` in deliveryFee.ts) and
 * rider base payout (`rider_base_rate_per_km` here) are independent tenant
 * settings on `restaurant_settings_v2`, using the same per-started-km + ₹20
 * floor under 2 km formula.
 */

export const DEFAULT_RIDER_BASE_RATE_PER_KM = 12;
export const MIN_RIDER_BASE_RATE_PER_KM = 1;
export const MAX_RIDER_BASE_RATE_PER_KM = 1000;
export const MIN_RIDER_BASE_PAY_RUPEES = 20;
export const RIDER_BASE_FLOOR_KM = 2;

const STARTED_KM_EPSILON = 1e-9;

export interface RiderPayoutConfig {
  perKmRate: number;
}

export const DEFAULT_RIDER_PAYOUT: RiderPayoutConfig = {
  perKmRate: DEFAULT_RIDER_BASE_RATE_PER_KM,
};

function isWholeRupee(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= MIN_RIDER_BASE_RATE_PER_KM &&
    value <= MAX_RIDER_BASE_RATE_PER_KM
  );
}

/**
 * Computes a rider's base pay for a trip distance using the tenant's
 * `rider_base_rate_per_km` (per started km, ₹20 floor under 2 km).
 */
export function calculateRiderPayout(
  distanceKm: number,
  config: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): number {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError(
      `Invalid delivery distance: ${distanceKm}. Distance must be a non-negative finite number.`,
    );
  }
  const rate = Number(config?.perKmRate);
  if (!isWholeRupee(rate)) {
    throw new RangeError(
      `Invalid rider base rate: ${config?.perKmRate}. Rate must be a whole rupee between ₹${MIN_RIDER_BASE_RATE_PER_KM} and ₹${MAX_RIDER_BASE_RATE_PER_KM}.`,
    );
  }

  const startedKm = Math.ceil(distanceKm - STARTED_KM_EPSILON);
  const metered = startedKm * rate;
  return distanceKm < RIDER_BASE_FLOOR_KM
    ? Math.max(MIN_RIDER_BASE_PAY_RUPEES, metered)
    : metered;
}

/**
 * Resolves an order's rider base pay, preferring the placement-frozen
 * `rider_base_pay`, falling back to stored `rider_earning` for legacy rows,
 * and finally recomputing from `distance_km` + tenant config when both are null.
 */
export function resolveOrderBasePay(
  order: {
    rider_base_pay?: number | string | null;
    rider_earning?: number | string | null;
    distance_km?: number | string | null;
  },
  config: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): number | null {
  if (order.rider_base_pay != null) {
    const base = Number(order.rider_base_pay);
    if (Number.isFinite(base) && base >= 0) return base;
  }
  if (order.rider_earning != null) {
    const earning = Number(order.rider_earning);
    if (Number.isFinite(earning) && earning >= 0) return earning;
  }
  if (order.distance_km != null) {
    const dist = Number(order.distance_km);
    if (Number.isFinite(dist) && dist >= 0) {
      return calculateRiderPayout(dist, config);
    }
  }
  return null;
}

/**
 * A cancelled order line is payable only when the rider's trip was committed
 * to under the S2 rules:
 * - stage 3 (customer cancel after dispatch) pays the rider pay once;
 * - an owner Unable-to-Fulfil at stage 2 (`utf_at` stamped) pays the same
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

export interface SettlementDeliveredRow {
  rider_earning?: number | null;
  rider_base_pay?: number | null;
  rider_return_pay?: number | null;
  rider_peak_pay?: number | null;
  distance_km?: number | null;
}

export interface SettlementBreakdown {
  deliveredEarnings: number;
  deliveredBasePay: number;
  deliveredReturnPay: number;
  deliveredPeakPay: number;
  cancelledLegEarnings: number;
  penaltyTotal: number;
  netTotal: number;
}

export function computeSettlementBreakdown(
  delivered: SettlementDeliveredRow[],
  cancelledAfterPickup: SettlementCancelledRow[] = [],
  returns: SettlementReturnRow[] = [],
  payoutConfig: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): SettlementBreakdown {
  let deliveredEarnings = 0;
  let deliveredBasePay = 0;
  let deliveredReturnPay = 0;
  let deliveredPeakPay = 0;

  for (const o of delivered) {
    const orderTotal =
      o.rider_earning ?? (o.distance_km != null ? calculateRiderPayout(o.distance_km, payoutConfig) : 0);
    deliveredEarnings += orderTotal;

    const hasBreakdown =
      o.rider_base_pay != null || o.rider_return_pay != null || o.rider_peak_pay != null;
    if (hasBreakdown) {
      deliveredBasePay += Number(o.rider_base_pay ?? 0);
      deliveredReturnPay += Number(o.rider_return_pay ?? 0);
      deliveredPeakPay += Number(o.rider_peak_pay ?? 0);
    } else {
      deliveredBasePay += Number(orderTotal);
    }
  }

  const cancelledLegEarnings = cancelledAfterPickup
    .filter(isSettlementPayableCancellation)
    .reduce((sum, o) => sum + Number(o.rider_earning ?? 0), 0);

  // ADR-0003/0005: a return leg is never paid. The owner's capped, evidenced
  // penalty is the only return-related money line, and it is deducted.
  const penaltyTotal = returns.reduce((sum, r) => sum + Number(r.penalty_amount ?? 0), 0);

  return {
    deliveredEarnings,
    deliveredBasePay,
    deliveredReturnPay,
    deliveredPeakPay,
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
  const rate = Number(config?.perKmRate);
  if (!isWholeRupee(rate)) {
    return `Rider base rate must be a whole number between ₹${MIN_RIDER_BASE_RATE_PER_KM} and ₹${MAX_RIDER_BASE_RATE_PER_KM} per km.`;
  }
  return null;
}

export function payoutConfigFromRow(
  row: Record<string, unknown> | null | undefined,
): RiderPayoutConfig {
  const raw = row?.rider_base_rate_per_km;
  if (raw === null || raw === undefined || raw === '') {
    return { ...DEFAULT_RIDER_PAYOUT };
  }
  const config: RiderPayoutConfig = {
    perKmRate: Number(raw),
  };
  return validateRiderPayoutConfig(config) === null ? config : { ...DEFAULT_RIDER_PAYOUT };
}
