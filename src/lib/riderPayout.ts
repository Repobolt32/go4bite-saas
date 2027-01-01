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

export const DEFAULT_PEAK_PAY_ENABLED = false;
export const DEFAULT_PEAK_PAY_START: string | null = null;
export const DEFAULT_PEAK_PAY_END: string | null = null;
export const DEFAULT_PEAK_PAY_AMOUNT = 0;
export const MIN_PEAK_PAY_AMOUNT = 1;
export const MAX_PEAK_PAY_AMOUNT = 1000;

const STARTED_KM_EPSILON = 1e-9;
const IST_OFFSET_MS = 330 * 60 * 1000;
const TIME_24H_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export interface RiderPayoutConfig {
  perKmRate: number;
  returnPayEnabled?: boolean;
  returnPayPerKm?: number;
  peakPayEnabled?: boolean;
  peakPayStart?: string | null;
  peakPayEnd?: string | null;
  peakPayAmount?: number;
}

export const DEFAULT_RIDER_PAYOUT: Required<RiderPayoutConfig> = {
  perKmRate: DEFAULT_RIDER_BASE_RATE_PER_KM,
  returnPayEnabled: DEFAULT_RETURN_PAY_ENABLED,
  returnPayPerKm: DEFAULT_RETURN_PAY_PER_KM,
  peakPayEnabled: DEFAULT_PEAK_PAY_ENABLED,
  peakPayStart: DEFAULT_PEAK_PAY_START,
  peakPayEnd: DEFAULT_PEAK_PAY_END,
  peakPayAmount: DEFAULT_PEAK_PAY_AMOUNT,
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

function parseTimeMinutes(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null;
  const match = TIME_24H_RE.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Checks whether `placedAt` falls inside the single daily IST peak window
 * (`[start, end)`, start inclusive, end exclusive) using UTC+05:30 minutes-of-day.
 */
export function isInPeakWindow(
  placedAt: Date | string,
  start: string | null,
  end: string | null,
): boolean {
  const startMin = parseTimeMinutes(start);
  const endMin = parseTimeMinutes(end);
  if (startMin === null || endMin === null || startMin >= endMin) return false;

  const date = placedAt instanceof Date ? placedAt : new Date(placedAt);
  const utcMs = date.getTime();
  if (!Number.isFinite(utcMs)) return false;

  const ist = new Date(utcMs + IST_OFFSET_MS);
  const minuteOfDay = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return minuteOfDay >= startMin && minuteOfDay < endMin;
}

/**
 * Fixed per-order peak bonus when peak pay is enabled and `placedAt` falls
 * inside the configured IST peak window.
 */
export function calculatePeakPay(
  config: Pick<
    RiderPayoutConfig,
    'peakPayEnabled' | 'peakPayStart' | 'peakPayEnd' | 'peakPayAmount'
  >,
  placedAt: Date | string = new Date(),
): number {
  if (config?.peakPayEnabled !== true) return 0;
  const amount = Number(config.peakPayAmount);
  if (
    !Number.isInteger(amount) ||
    amount < MIN_PEAK_PAY_AMOUNT ||
    amount > MAX_PEAK_PAY_AMOUNT
  ) {
    return 0;
  }
  return isInPeakWindow(placedAt, config.peakPayStart ?? null, config.peakPayEnd ?? null)
    ? amount
    : 0;
}

export interface TripPayoutBreakdown {
  basePay: number;
  returnPay: number;
  peakPay: number;
  total: number;
}

export interface CalculateTripPayoutOptions {
  includeReturnPay?: boolean;
  placedAt?: Date | string;
  frozenPeakPay?: number | string | null;
}

/**
 * Computes trip payout breakdown: base pay + return pay (unless suppressed) +
 * peak pay (frozen override when supplied, else evaluated from placedAt in IST).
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
      : calculatePeakPay(config, options?.placedAt);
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
 * Resolves the display earning for an order: returns stored `rider_earning`
 * when present, otherwise computes trip payout from `distance_km` +
 * `payoutConfig` (using `created_at` for IST peak window evaluation), or `0`
 * if distance is absent.
 */
export function resolveOrderDisplayEarning(
  order: {
    rider_earning?: number | null;
    distance_km?: number | null;
    created_at?: string | null;
  },
  payoutConfig: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): number {
  if (order.rider_earning != null) {
    return order.rider_earning;
  }
  if (order.distance_km != null) {
    return calculateTripPayout(order.distance_km, payoutConfig, {
      placedAt: order.created_at ?? undefined,
    }).total;
  }
  return 0;
}

export interface DissolvedSurvivorOrder {
  rider_base_pay?: number | string | null;
  rider_return_pay?: number | string | null;
  rider_peak_pay?: number | string | null;
  rider_earning?: number | string | null;
  distance_km?: number | string | null;
}

export interface DissolvedSurvivorPayoutPatch {
  rider_base_pay?: number;
  rider_return_pay?: number;
  rider_earning?: number;
}

/**
 * Builds the payout columns patch for a surviving batch stop when its paired
 * order is cancelled pre-dispatch and the batch dissolves back to solo.
 */
export function buildDissolvedSurvivorPayoutPatch(
  survivor: DissolvedSurvivorOrder,
  payoutConfig: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): DissolvedSurvivorPayoutPatch {
  const frozenBase = resolveOrderBasePay({
    rider_base_pay: survivor.rider_base_pay,
    rider_earning: survivor.rider_earning,
  });
  const dist = survivor.distance_km != null ? Number(survivor.distance_km) : Number.NaN;
  if (Number.isFinite(dist) && dist >= 0) {
    const trip = calculateTripPayout(dist, payoutConfig, {
      frozenPeakPay: survivor.rider_peak_pay ?? 0,
    });
    const basePay = frozenBase ?? trip.basePay;
    return {
      rider_base_pay: basePay,
      rider_return_pay: trip.returnPay,
      rider_earning: basePay + trip.returnPay + trip.peakPay,
    };
  }
  if (frozenBase !== null) {
    const returnPay =
      survivor.rider_return_pay != null && Number.isFinite(Number(survivor.rider_return_pay))
        ? Number(survivor.rider_return_pay)
        : 0;
    const peakPay =
      survivor.rider_peak_pay != null && Number.isFinite(Number(survivor.rider_peak_pay))
        ? Number(survivor.rider_peak_pay)
        : 0;
    return {
      rider_earning: frozenBase + returnPay + peakPay,
    };
  }
  return {};
}

export interface StageCancelOrderPayFields {
  rider_id?: string | null;
  rider_base_pay?: number | string | null;
  rider_earning?: number | string | null;
  distance_km?: number | string | null;
}

export interface StageCancelRiderPayPatch {
  rider_return_pay?: 0;
  rider_peak_pay?: 0;
  rider_earning?: number;
}

/**
 * Builds the rider payout columns patch for stage-2/stage-3 cancellations
 * when a rider is assigned. Stage 3 strips return/peak pay and retains frozen
 * base pay (falling back to `resolveConfig` + `distance_km` on legacy rows);
 * stage 2 zeroes earning, return, and peak pay.
 */
export async function buildStageCancelRiderPayPatch(
  order: StageCancelOrderPayFields,
  stage: number,
  resolveConfig: () => Promise<RiderPayoutConfig>,
): Promise<StageCancelRiderPayPatch> {
  if (!order.rider_id) return {};
  if (stage === 3) {
    const stripped = stripReturnPayOnCancel({
      rider_base_pay: order.rider_base_pay,
      rider_earning: order.rider_earning,
    });
    const patch: StageCancelRiderPayPatch = { ...stripped };
    if (patch.rider_earning === undefined && order.distance_km != null) {
      const payoutConfig = await resolveConfig();
      const computed = calculateRiderPayout(Number(order.distance_km), payoutConfig);
      if (computed > 0) {
        patch.rider_earning = computed;
      }
    }
    return patch;
  }
  if (stage === 2) {
    return {
      rider_earning: 0,
      rider_return_pay: 0,
      rider_peak_pay: 0,
    };
  }
  return {};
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

/** A return penalty not yet applied by any settlement. */
export interface UnappliedPenaltyRow { id?: string; penalty_amount?: number | null; }

export interface SettlementCarryForwardInput {
  /** Gross weekly earnings (delivered + payable cancelled legs), before penalties/debt. */
  grossEarnings: number;
  /** Sum of penalties being applied by this settlement. */
  appliedPenalties: number;
  /** Positive outstanding penalty debt carried into this settlement. */
  carriedDebt: number;
}

export interface SettlementCarryForwardResult extends Required<SettlementCarryForwardInput> {
  /** grossEarnings - appliedPenalties - carriedDebt (may be negative). */
  net: number;
  /** Cash actually paid: max(0, net). Never negative. */
  cashPaid: number;
  /** Positive outstanding debt after this settlement: max(0, -net). */
  outstandingDebt: number;
}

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

/**
 * ADR 0002: settlement amount is cash actually paid = max(0, net) and any
 * unabsorbed penalty becomes positive carried debt. Pure arithmetic shared by
 * previews and tests; the SQL RPC is the authoritative writer.
 */
export function computeSettlementCarryForward(
  input: SettlementCarryForwardInput,
): SettlementCarryForwardResult {
  const grossEarnings = Math.max(0, Number(input.grossEarnings) || 0);
  const appliedPenalties = Math.max(0, Number(input.appliedPenalties) || 0);
  const carriedDebt = Math.max(0, Number(input.carriedDebt) || 0);
  const net = grossEarnings - appliedPenalties - carriedDebt;
  return {
    grossEarnings,
    appliedPenalties,
    carriedDebt,
    net,
    cashPaid: Math.max(0, net),
    outstandingDebt: Math.max(0, -net),
  };
}

export function hasSettlementActivity(
  delivered: ReadonlyArray<{ rider_earning?: number | null; distance_km?: number | null }>,
  cancelledAfterPickup: ReadonlyArray<SettlementCancelledRow> = [],
  _returns: ReadonlyArray<SettlementReturnRow> = [],
  unappliedPenalties: ReadonlyArray<UnappliedPenaltyRow> = [],
): boolean {
  if (delivered.length > 0) return true;
  if (
    cancelledAfterPickup.some(
      (o) => isSettlementPayableCancellation(o) && Number(o.rider_earning ?? 0) !== 0,
    )
  ) {
    return true;
  }
  // ADR 0002: penalties are rider-wide, not week-scoped. A penalty-only week
  // (even with zero deliveries) is settleable so the debt can be recorded.
  return unappliedPenalties.some((p) => Number(p.penalty_amount ?? 0) > 0);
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

export function validatePeakPayConfig(config: {
  peakPayEnabled?: unknown;
  peakPayStart?: unknown;
  peakPayEnd?: unknown;
  peakPayAmount?: unknown;
}): string | null {
  if (typeof config?.peakPayEnabled !== 'boolean') {
    return 'Peak pay toggle must be enabled or disabled.';
  }

  const start =
    config.peakPayStart === '' || config.peakPayStart === undefined
      ? null
      : config.peakPayStart;
  const end =
    config.peakPayEnd === '' || config.peakPayEnd === undefined
      ? null
      : config.peakPayEnd;
  const hasStart = start !== null;
  const hasEnd = end !== null;

  if ((hasStart && typeof start !== 'string') || (hasEnd && typeof end !== 'string')) {
    return 'Peak pay times must use the 24-hour HH:MM format.';
  }

  if (hasStart !== hasEnd) {
    return 'Both peak pay start and end times are required together.';
  }

  if (config.peakPayEnabled && (!hasStart || !hasEnd)) {
    return 'Peak pay start and end times are required when peak pay is enabled.';
  }

  if (hasStart && hasEnd) {
    const startMin = parseTimeMinutes(start as string);
    const endMin = parseTimeMinutes(end as string);
    if (startMin === null || endMin === null) {
      return 'Peak pay times must use the 24-hour HH:MM format.';
    }
    if (endMin <= startMin) {
      return 'Peak pay end time must be after start time.';
    }
  }

  const rawAmount = config.peakPayAmount;
  const amount =
    rawAmount === undefined ||
    rawAmount === null ||
    rawAmount === '' ||
    typeof rawAmount === 'boolean'
      ? Number.NaN
      : Number(rawAmount);

  if (config.peakPayEnabled) {
    if (!Number.isInteger(amount) || amount < MIN_PEAK_PAY_AMOUNT || amount > MAX_PEAK_PAY_AMOUNT) {
      return `Peak pay amount must be a whole number between ₹${MIN_PEAK_PAY_AMOUNT} and ₹1,000 when peak pay is enabled.`;
    }
  } else if (!Number.isInteger(amount) || amount !== 0) {
    return 'Peak pay amount must be ₹0 when peak pay is disabled.';
  }

  return null;
}

export function validateRiderPayoutConfig(config: RiderPayoutConfig): string | null {
  const rate = Number(config?.perKmRate);
  if (!isWholeRupee(rate)) {
    return `Rider base rate must be a whole number between ₹${MIN_RIDER_BASE_RATE_PER_KM} and ₹${MAX_RIDER_BASE_RATE_PER_KM} per km.`;
  }
  if (config?.returnPayEnabled !== undefined || config?.returnPayPerKm !== undefined) {
    const returnErr = validateReturnPayConfig({
      returnPayEnabled: config.returnPayEnabled ?? DEFAULT_RETURN_PAY_ENABLED,
      returnPayPerKm: config.returnPayPerKm ?? DEFAULT_RETURN_PAY_PER_KM,
    });
    if (returnErr) return returnErr;
  }
  if (
    config?.peakPayEnabled !== undefined ||
    config?.peakPayStart !== undefined ||
    config?.peakPayEnd !== undefined ||
    config?.peakPayAmount !== undefined
  ) {
    const peakErr = validatePeakPayConfig({
      peakPayEnabled: config.peakPayEnabled ?? DEFAULT_PEAK_PAY_ENABLED,
      peakPayStart: config.peakPayStart ?? DEFAULT_PEAK_PAY_START,
      peakPayEnd: config.peakPayEnd ?? DEFAULT_PEAK_PAY_END,
      peakPayAmount: config.peakPayAmount ?? DEFAULT_PEAK_PAY_AMOUNT,
    });
    if (peakErr) return peakErr;
  }
  return null;
}

const DEFAULT_RETURN_FIELDS = {
  returnPayEnabled: DEFAULT_RETURN_PAY_ENABLED,
  returnPayPerKm: DEFAULT_RETURN_PAY_PER_KM,
};

const DEFAULT_PEAK_FIELDS = {
  peakPayEnabled: DEFAULT_PEAK_PAY_ENABLED,
  peakPayStart: DEFAULT_PEAK_PAY_START,
  peakPayEnd: DEFAULT_PEAK_PAY_END,
  peakPayAmount: DEFAULT_PEAK_PAY_AMOUNT,
};

function parseReturnPayFromRow(row: Record<string, unknown>) {
  const rawEnabled = row.return_pay_enabled;
  const rawReturnRate = row.return_pay_per_km;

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
      return {
        returnPayEnabled: rawEnabled === true,
        returnPayPerKm: parsedReturnRate,
      };
    }
  }

  return { ...DEFAULT_RETURN_FIELDS };
}

function parsePeakPayFromRow(row: Record<string, unknown>) {
  const rawEnabled = row.peak_pay_enabled;
  if (rawEnabled !== undefined && rawEnabled !== null && typeof rawEnabled !== 'boolean') {
    return { ...DEFAULT_PEAK_FIELDS };
  }
  const enabled = rawEnabled === true;

  const rawStart = row.peak_pay_start;
  const rawEnd = row.peak_pay_end;
  const start = rawStart === undefined || rawStart === null || rawStart === '' ? null : rawStart;
  const end = rawEnd === undefined || rawEnd === null || rawEnd === '' ? null : rawEnd;

  if (start !== null && typeof start !== 'string') return { ...DEFAULT_PEAK_FIELDS };
  if (end !== null && typeof end !== 'string') return { ...DEFAULT_PEAK_FIELDS };
  if ((start === null) !== (end === null)) return { ...DEFAULT_PEAK_FIELDS };

  if (start !== null && end !== null) {
    const startMin = parseTimeMinutes(start);
    const endMin = parseTimeMinutes(end);
    if (startMin === null || endMin === null || startMin >= endMin) {
      return { ...DEFAULT_PEAK_FIELDS };
    }
  }

  const rawAmount = row.peak_pay_amount;
  const amount =
    rawAmount === undefined || rawAmount === null || rawAmount === ''
      ? 0
      : typeof rawAmount === 'boolean'
        ? Number.NaN
        : Number(rawAmount);
  if (!Number.isInteger(amount) || amount < 0 || amount > MAX_PEAK_PAY_AMOUNT) {
    return { ...DEFAULT_PEAK_FIELDS };
  }

  if (enabled && (start === null || end === null || amount < MIN_PEAK_PAY_AMOUNT)) {
    return { ...DEFAULT_PEAK_FIELDS };
  }
  if (!enabled && amount !== 0) {
    return { ...DEFAULT_PEAK_FIELDS };
  }

  return {
    peakPayEnabled: enabled,
    peakPayStart: start,
    peakPayEnd: end,
    peakPayAmount: amount,
  };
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

  return {
    perKmRate,
    ...parseReturnPayFromRow(row),
    ...parsePeakPayFromRow(row),
  };
}
