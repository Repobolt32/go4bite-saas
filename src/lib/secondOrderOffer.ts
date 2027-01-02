import type {
  AutomaticBatchOrderSnapshot,
  RiderLocationSnapshot,
  SecondOrderOffer,
  SecondOrderOfferRoute,
} from '@/lib/automaticBatch';

export interface SecondOrderOrderRow {
  id: string;
  order_status: string | null;
  rider_id: string | null;
  restaurant_id: string | null;
  batch_id: string | null;
  lat: number | null;
  lng: number | null;
  distance_km: number | null;
  duration_seconds: number | null;
  prep_deadline: string | null;
  accepted_at?: string | null;
  rider_accepted_at?: string | null;
  created_at?: string | null;
  eta_minutes?: number | null;
  rider_earning?: number | null;
  rider_peak_pay?: number | null;
  rapido_booked_at?: string | null;
  pickup_otp_verified_at?: string | null;
  rider_started_at?: string | null;
  pickup_issue_at?: string | null;
  food_ready_at?: string | null;
}

export interface RiderOfferRejectionRow {
  order_id: string;
  rejected_at: string;
}

export interface ClosedPickupCodeRow {
  order_id: string;
  closed_at: string | null;
}

export function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

export function toOrderSnapshot(row: SecondOrderOrderRow): AutomaticBatchOrderSnapshot {
  return {
    id: row.id,
    restaurantId: row.restaurant_id ?? null,
    orderStatus: row.order_status ?? null,
    lat: toNumberOrNull(row.lat),
    lng: toNumberOrNull(row.lng),
    distanceKm: toNumberOrNull(row.distance_km),
    durationSeconds: toNumberOrNull(row.duration_seconds),
    prepDeadline: row.prep_deadline ?? null,
    acceptedAt: row.accepted_at ?? null,
    riderAcceptedAt: row.rider_accepted_at ?? null,
    createdAt: row.created_at ?? null,
    etaMinutes: toNumberOrNull(row.eta_minutes),
    riderEarning: toNumberOrNull(row.rider_earning),
    riderPeakPay: toNumberOrNull(row.rider_peak_pay),
    foodReadyAt: row.food_ready_at ?? null,
  };
}

export function toRiderLocationSnapshot(
  currentLocation: unknown,
  locationUpdatedAt: unknown,
): RiderLocationSnapshot {
  const loc =
    currentLocation && typeof currentLocation === 'object'
      ? (currentLocation as { lat?: unknown; lng?: unknown })
      : null;
  return {
    lat: toNumberOrNull(loc?.lat),
    lng: toNumberOrNull(loc?.lng),
    updatedAt: typeof locationUpdatedAt === 'string' ? locationUpdatedAt : null,
  };
}

export function closedPickupCodeIds(rows: ClosedPickupCodeRow[] | null | undefined): Set<string> {
  const closed = new Set<string>();
  for (const row of rows ?? []) {
    if (row && row.closed_at != null) closed.add(row.order_id);
  }
  return closed;
}

export function isPickupStarted(row: SecondOrderOrderRow): boolean {
  return row.pickup_otp_verified_at != null || row.rider_started_at != null;
}

export interface SecondOrderEligibilityOptions {
  allowBatched?: boolean;
  invalidPrePickupBatchIds?: ReadonlySet<string>;
}

function batchAllowsEligibility(
  row: SecondOrderOrderRow,
  options: SecondOrderEligibilityOptions,
): boolean {
  return (
    row.batch_id == null ||
    options.allowBatched === true ||
    options.invalidPrePickupBatchIds?.has(row.batch_id) === true
  );
}

export function isActiveOrderEligibleForSecondOrder(
  row: SecondOrderOrderRow,
  closedCodes: ReadonlySet<string>,
  options: SecondOrderEligibilityOptions = {},
): boolean {
  return (
    row.order_status === 'ready' &&
    batchAllowsEligibility(row, options) &&
    row.restaurant_id != null &&
    row.restaurant_id.trim() !== '' &&
    !isPickupStarted(row) &&
    row.pickup_issue_at == null &&
    !closedCodes.has(row.id)
  );
}

export function isCandidateOrderEligibleForSecondOrder(
  row: SecondOrderOrderRow,
  activeRestaurantId: string | null,
  closedCodes: ReadonlySet<string>,
  options: SecondOrderEligibilityOptions = {},
): boolean {
  return (
    row.order_status === 'ready' &&
    row.rider_id == null &&
    row.rapido_booked_at == null &&
    batchAllowsEligibility(row, options) &&
    row.restaurant_id != null &&
    activeRestaurantId != null &&
    row.restaurant_id === activeRestaurantId &&
    !isPickupStarted(row) &&
    row.pickup_issue_at == null &&
    !closedCodes.has(row.id)
  );
}

export function activeTripStartIso(row: SecondOrderOrderRow): string | null {
  return row.rider_accepted_at ?? row.created_at ?? null;
}

export function isCandidateRejectedForCurrentTrip(
  rejections: RiderOfferRejectionRow[] | null | undefined,
  candidateId: string,
  tripStartIso: string | null,
): boolean {
  if (!rejections || rejections.length === 0) return false;
  const rejection = rejections.find((r) => r.order_id === candidateId);
  if (!rejection) return false;
  const rejectedMs = Date.parse(rejection.rejected_at);
  if (!Number.isFinite(rejectedMs)) return false;
  if (!tripStartIso) return true;
  const startMs = Date.parse(tripStartIso);
  if (!Number.isFinite(startMs)) return true;
  return rejectedMs >= startMs;
}

function legEqual(
  actual: unknown,
  expected: { distanceKm: number; durationSeconds: number },
): boolean {
  if (!actual || typeof actual !== 'object') return false;
  const leg = actual as { distanceKm?: unknown; durationSeconds?: unknown };
  return leg.distanceKm === expected.distanceKm && leg.durationSeconds === expected.durationSeconds;
}

export function secondOrderOfferRouteEqual(
  actual: unknown,
  expected: SecondOrderOfferRoute,
): boolean {
  if (!actual || typeof actual !== 'object') return false;
  const route = actual as Record<string, unknown>;
  const riderLocation = route.riderLocation as Record<string, unknown> | undefined;
  const restaurant = route.restaurant as Record<string, unknown> | undefined;
  const legs = route.legs as Record<string, unknown> | undefined;
  if (!riderLocation || !restaurant || !legs) return false;
  if (
    riderLocation.lat !== expected.riderLocation.lat ||
    riderLocation.lng !== expected.riderLocation.lng ||
    riderLocation.updatedAt !== expected.riderLocation.updatedAt ||
    restaurant.lat !== expected.restaurant.lat ||
    restaurant.lng !== expected.restaurant.lng
  ) {
    return false;
  }
  return (
    legEqual(legs.riderToRestaurant, expected.legs.riderToRestaurant) &&
    legEqual(legs.restaurantToFirstStop, expected.legs.restaurantToFirstStop) &&
    legEqual(legs.restaurantToSecondStop, expected.legs.restaurantToSecondStop) &&
    legEqual(legs.firstStopToSecondStop, expected.legs.firstStopToSecondStop)
  );
}

function payoutEqual(
  actual: unknown,
  expected: SecondOrderOffer['firstStopPayout'],
): boolean {
  if (!actual || typeof actual !== 'object') return false;
  const payout = actual as Record<string, unknown>;
  return (
    payout.orderId === expected.orderId &&
    payout.basePay === expected.basePay &&
    payout.returnPay === expected.returnPay &&
    payout.peakPay === expected.peakPay &&
    payout.total === expected.total
  );
}

export function secondOrderOfferQuoteMatches(
  offered: SecondOrderOffer,
  recomputed: SecondOrderOffer,
): boolean {
  return (
    offered.combinedPayout === recomputed.combinedPayout &&
    offered.currentEarning === recomputed.currentEarning &&
    offered.additionalEarning === recomputed.additionalEarning &&
    payoutEqual(offered.firstStopPayout, recomputed.firstStopPayout) &&
    payoutEqual(offered.secondStopPayout, recomputed.secondStopPayout)
  );
}

function isStopOrder(value: unknown): value is [string, string] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string' &&
    typeof value[1] === 'string'
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isValidSecondOrderOfferPayload(
  value: unknown,
  isValidUuid: (id: string) => boolean,
): value is SecondOrderOffer {
  if (!value || typeof value !== 'object') return false;
  const offer = value as Partial<SecondOrderOffer> & Record<string, unknown>;
  if (
    typeof offer.activeOrderId !== 'string' ||
    !isValidUuid(offer.activeOrderId) ||
    typeof offer.candidateOrderId !== 'string' ||
    !isValidUuid(offer.candidateOrderId) ||
    offer.activeOrderId === offer.candidateOrderId
  ) {
    return false;
  }
  if (!isStopOrder(offer.stopOrder)) return false;
  if (
    ![offer.activeOrderId, offer.candidateOrderId].every((id) => offer.stopOrder?.includes(id))
  ) {
    return false;
  }
  if (typeof offer.version !== 'string' || offer.version.length === 0) return false;
  if (
    !isFiniteNumber(offer.combinedPayout) ||
    !isFiniteNumber(offer.currentEarning) ||
    !isFiniteNumber(offer.additionalEarning)
  ) {
    return false;
  }
  if (!offer.firstStopPayout || !offer.secondStopPayout) return false;
  if (!offer.route || typeof offer.route !== 'object') return false;
  if (!offer.deadlines || typeof offer.deadlines !== 'object') return false;
  return true;
}

export function secondOrderOfferDeadlinesEqual(
  offered: SecondOrderOffer,
  recomputed: SecondOrderOffer,
): boolean {
  const pairs: Array<[unknown, unknown]> = [
    [offered.deadlines?.firstOrder, recomputed.deadlines.firstOrder],
    [offered.deadlines?.secondOrder, recomputed.deadlines.secondOrder],
  ];
  return pairs.every(([a, b]) => {
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    const left = a as Record<string, unknown>;
    const right = b as unknown as Record<string, unknown>;
    return (
      left.orderId === right.orderId &&
      left.deadlineAtMs === right.deadlineAtMs &&
      left.source === right.source &&
      left.soloTravelSeconds === right.soloTravelSeconds &&
      left.soloDistanceKm === right.soloDistanceKm
    );
  });
}
