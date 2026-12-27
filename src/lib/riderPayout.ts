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

export const DEFAULT_RETURN_PAY_ENABLED = false;
export const DEFAULT_RETURN_PAY_PER_KM = 3;
export const MIN_RETURN_PAY_PER_KM = 1;
export const MAX_RETURN_PAY_PER_KM = 1000;

const STARTED_KM_EPSILON = 1e-9;

export interface RiderPayoutConfig {
  perKmRate: number;
  returnPayEnabled?: boolean;
  returnPayPerKm?: number;
}

export const DEFAULT_RIDER_PAYOUT: Required<RiderPayoutConfig> = {
  perKmRate: DEFAULT_RIDER_BASE_RATE_PER_KM,
  returnPayEnabled: DEFAULT_RETURN_PAY_ENABLED,
  returnPayPerKm: DEFAULT_RETURN_PAY_PER_KM,
};

function isWholeRupee(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= MIN_RIDER_BASE_RATE_PER_KM &&
    value <= MAX_RIDER_BASE_RATE_PER_KM
  );
}

function assertValidDistance(distanceKm: number): void {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError(
      `Invalid delivery distance: ${distanceKm}. Distance must be a non-negative finite number.`,
    );
  }
}

/**
 * Computes a rider's base pay for a trip distance using the tenant's
 * `rider_base_rate_per_km` (per started km, ₹20 floor under 2 km).
 */
export function calculateRiderPayout(
  distanceKm: number,
  config: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): number {
  assertValidDistance(distanceKm);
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
 * Computes return pay for the symmetric return distance from the final drop
 * point back to the restaurant (`round(distanceKm * returnPayPerKm)` when enabled).
 */
export function calculateReturnPay(
  distanceKm: number,
  config: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): number {
  assertValidDistance(distanceKm);
  if (config?.returnPayEnabled !== true) return 0;
  const rate = Number(config.returnPayPerKm);
  if (!isWholeRupee(rate)) {
    throw new RangeError(
      `Invalid return pay rate: ${config?.returnPayPerKm}. Rate must be a whole rupee between ₹${MIN_RETURN_PAY_PER_KM} and ₹${MAX_RETURN_PAY_PER_KM}.`,
    );
  }
  return Math.round(distanceKm * rate);
}

export interface TripPayoutBreakdown {
  basePay: number;
  returnPay: number;
  peakPay: number;
  total: number;
}

export interface CalculateTripPayoutOptions {
  includeReturnPay?: boolean;
  frozenPeakPay?: number | string | null;
}

/**
 * Computes trip payout breakdown: base pay + return pay + frozen peak pay (0 until peak lands).
 */
export function calculateTripPayout(
  distanceKm: number,
  config: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
  options?: CalculateTripPayoutOptions,
): TripPayoutBreakdown {
  const basePay = calculateRiderPayout(distanceKm, config);
  const returnPay =
    options?.includeReturnPay === false ? 0 : calculateReturnPay(distanceKm, config);
  const rawFrozen = options?.frozenPeakPay;
  const peakPay =
    rawFrozen != null && Number.isFinite(Number(rawFrozen)) && Number(rawFrozen) >= 0
      ? Number(rawFrozen)
      : 0;
  return {
    basePay,
    returnPay,
    peakPay,
    total: basePay + returnPay + peakPay,
  };
}

/**
 * Strips return and peak pay on stage-3 post-pickup cancellation so the order
 * pays frozen base pay only. Legacy orders without `rider_base_pay` keep stored
 * `rider_earning` as base pay.
 */
export function stripReturnPayOnCancel(order: {
  rider_base_pay?: number | string | null;
  rider_earning?: number | string | null;
}): { rider_return_pay: 0; rider_peak_pay: 0; rider_earning?: number } {
  if (order.rider_base_pay != null) {
    const base = Number(order.rider_base_pay);
    if (Number.isFinite(base) && base >= 0) {
      return {
        rider_return_pay: 0,
        rider_peak_pay: 0,
        rider_earning: base,
      };
    }
  }
  if (order.rider_earning != null) {
    const earning = Number(order.rider_earning);
    if (Number.isFinite(earning) && earning >= 0) {
      return {
        rider_return_pay: 0,
        rider_peak_pay: 0,
        rider_earning: earning,
      };
    }
  }
  return { rider_return_pay: 0, rider_peak_pay: 0 };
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

export function validateReturnPayConfig(config: {
  returnPayEnabled?: unknown;
  returnPayPerKm?: unknown;
}): string | null {
  if (typeof config?.returnPayEnabled !== 'boolean') {
    return 'Return pay toggle must be enabled or disabled.';
  }
  const rawRate = config.returnPayPerKm;
  const rate = typeof rawRate === 'boolean' ? Number.NaN : Number(rawRate);
  if (
    !Number.isInteger(rate) ||
    rate < MIN_RETURN_PAY_PER_KM ||
    rate > MAX_RETURN_PAY_PER_KM
  ) {
    return `Return pay rate must be a whole number between ₹${MIN_RETURN_PAY_PER_KM} and ₹${MAX_RETURN_PAY_PER_KM}/km.`;
  }
  return null;
}

export function validateRiderPayoutConfig(config: RiderPayoutConfig): string | null {
  const rate = Number(config?.perKmRate);
  if (!isWholeRupee(rate)) {
    return `Rider base rate must be a whole number between ₹${MIN_RIDER_BASE_RATE_PER_KM} and ₹${MAX_RIDER_BASE_RATE_PER_KM} per km.`;
  }
  if (config?.returnPayEnabled !== undefined || config?.returnPayPerKm !== undefined) {
    return validateReturnPayConfig({
      returnPayEnabled: config.returnPayEnabled ?? DEFAULT_RETURN_PAY_ENABLED,
      returnPayPerKm: config.returnPayPerKm ?? DEFAULT_RETURN_PAY_PER_KM,
    });
  }
  return null;
}

export function payoutConfigFromRow(
  row: Record<string, unknown> | null | undefined,
): Required<RiderPayoutConfig> {
  if (!row) {
    return { ...DEFAULT_RIDER_PAYOUT };
  }

  const rawBase = row.rider_base_rate_per_km;
  const baseRate =
    rawBase === null || rawBase === undefined || rawBase === '' || typeof rawBase === 'boolean'
      ? DEFAULT_RIDER_BASE_RATE_PER_KM
      : Number(rawBase);
  const perKmRate = isWholeRupee(baseRate) ? baseRate : DEFAULT_RIDER_BASE_RATE_PER_KM;

  const rawEnabled = row.return_pay_enabled;
  const rawReturnRate = row.return_pay_per_km;
  let returnPayEnabled = DEFAULT_RETURN_PAY_ENABLED;
  let returnPayPerKm = DEFAULT_RETURN_PAY_PER_KM;

  if (
    (rawEnabled === undefined || rawEnabled === null || typeof rawEnabled === 'boolean') &&
    rawReturnRate !== undefined &&
    rawReturnRate !== null &&
    rawReturnRate !== '' &&
    typeof rawReturnRate !== 'boolean'
  ) {
    const parsedReturnRate = Number(rawReturnRate);
    if (
      Number.isInteger(parsedReturnRate) &&
      parsedReturnRate >= MIN_RETURN_PAY_PER_KM &&
      parsedReturnRate <= MAX_RETURN_PAY_PER_KM
    ) {
      returnPayEnabled = rawEnabled === true;
      returnPayPerKm = parsedReturnRate;
    }
  }

  return {
    perKmRate,
    returnPayEnabled,
    returnPayPerKm,
  };
}
