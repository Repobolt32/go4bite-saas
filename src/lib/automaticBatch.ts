import { estimateRoadRoute, type LatLng } from '@/lib/batch';
import { priceTrip } from '@/lib/batchPricing';
import {
  calculateTripPayout,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';
import { getCachedLegRoute, legRouteKey, matrixLegKey } from '@/lib/tripRouteCache';

export type { LatLng };

export const AUTOMATIC_BATCH_MAX_ORDERS = 2;
export const AUTOMATIC_BATCH_MAX_INTER_CUSTOMER_TRAVEL_MINUTES = 5;
export const AUTOMATIC_BATCH_MAX_ADDED_DELAY_MINUTES = 5;
export const AUTOMATIC_BATCH_FIRST_STOP_HANDOVER_MINUTES = 2;
export const AUTOMATIC_BATCH_DEADLINE_BUFFER_MINUTES = 5;
export const AUTOMATIC_BATCH_LOCATION_MAX_AGE_MS = 60_000;

export interface AutomaticBatchLeg {
  distanceKm: number;
  durationSeconds: number;
}

export type AutomaticBatchLegResolver = (from: LatLng, to: LatLng) => AutomaticBatchLeg | null;

export interface RiderLocationSnapshot {
  lat: number | null | undefined;
  lng: number | null | undefined;
  updatedAt: string | null | undefined;
}

export interface AutomaticBatchOrderSnapshot {
  id: string;
  restaurantId: string | null;
  orderStatus?: string | null;
  lat: number | null;
  lng: number | null;
  distanceKm: number | null;
  durationSeconds: number | null;
  prepDeadline: string | null;
  acceptedAt?: string | null;
  riderAcceptedAt?: string | null;
  createdAt?: string | null;
  etaMinutes?: number | null;
  riderEarning?: number | null;
  riderPeakPay?: number | null;
  foodReadyAt?: string | null;
}

export interface AutomaticBatchDeadlineSnapshot {
  orderId: string;
  deadlineAtMs: number;
  source: 'prep_deadline' | 'eta_fallback';
  soloTravelSeconds: number;
  soloDistanceKm: number;
}

export interface AutomaticBatchPayout {
  orderId: string;
  basePay: number;
  returnPay: number;
  peakPay: number;
  total: number;
}

export interface SecondOrderOfferRoute {
  riderLocation: { lat: number; lng: number; updatedAt: string };
  restaurant: { lat: number; lng: number };
  legs: {
    riderToRestaurant: AutomaticBatchLeg;
    restaurantToFirstStop: AutomaticBatchLeg;
    restaurantToSecondStop: AutomaticBatchLeg;
    firstStopToSecondStop: AutomaticBatchLeg;
  };
}

export interface SecondOrderOffer {
  activeOrderId: string;
  candidateOrderId: string;
  stopOrder: [string, string];
  firstOrderId: string;
  secondOrderId: string;
  combinedPayout: number;
  currentEarning: number;
  additionalEarning: number;
  firstStopPayout: AutomaticBatchPayout;
  secondStopPayout: AutomaticBatchPayout;
  route: SecondOrderOfferRoute;
  deadlines: {
    firstOrder: AutomaticBatchDeadlineSnapshot;
    secondOrder: AutomaticBatchDeadlineSnapshot;
  };
  version: string;
}

export interface SequenceEvaluation {
  stopOrder: [string, string];
  firstOrderId: string;
  secondOrderId: string;
  compatible: boolean;
  reasons: string[];
  interCustomerTravelSeconds: number | null;
  addedDelayFirstMs: number;
  addedDelaySecondMs: number | null;
  totalAddedDelayMs: number | null;
  maxAddedDelayMs: number | null;
  minDeadlineSlackMs: number | null;
}

export type AutomaticBatchSkipReason =
  | 'invalid_orders'
  | 'restaurant_mismatch'
  | 'invalid_restaurant'
  | 'invalid_order_coordinates'
  | 'missing_rider_location'
  | 'stale_rider_location'
  | 'unresolved_route'
  | 'unknown_deadline'
  | 'no_compatible_sequence';

export type AutomaticBatchEvaluationResult =
  | {
      compatible: false;
      reason: AutomaticBatchSkipReason;
      evaluations: SequenceEvaluation[];
      offer: null;
    }
  | {
      compatible: true;
      evaluations: [SequenceEvaluation, SequenceEvaluation];
      chosen: SequenceEvaluation;
      offer: SecondOrderOffer;
    };

export interface AutomaticBatchEvaluationInput {
  activeOrder: AutomaticBatchOrderSnapshot;
  candidateOrder: AutomaticBatchOrderSnapshot;
  riderLocation: RiderLocationSnapshot | null | undefined;
  restaurant: LatLng;
  nowMs: number;
  payoutConfig: RiderPayoutConfig;
  resolveLeg?: AutomaticBatchLegResolver;
}

export interface AutomaticBatchSelectionInput {
  activeOrder: AutomaticBatchOrderSnapshot;
  candidateOrders: AutomaticBatchOrderSnapshot[];
  riderLocation: RiderLocationSnapshot | null | undefined;
  restaurant: LatLng;
  nowMs: number;
  payoutConfig: RiderPayoutConfig;
  resolveLeg?: AutomaticBatchLegResolver;
}

function isValidCoordinate(
  point: { lat: number | null | undefined; lng: number | null | undefined } | null | undefined,
): point is LatLng {
  return Boolean(
    point &&
      typeof point.lat === 'number' &&
      typeof point.lng === 'number' &&
      Number.isFinite(point.lat) &&
      Number.isFinite(point.lng) &&
      Math.abs(point.lat) <= 90 &&
      Math.abs(point.lng) <= 180,
  );
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function normalizeLeg(leg: AutomaticBatchLeg | null | undefined): AutomaticBatchLeg | null {
  if (!leg) return null;
  if (!isFiniteNonNegative(leg.distanceKm) || !isFiniteNonNegative(leg.durationSeconds)) {
    return null;
  }
  return { distanceKm: leg.distanceKm, durationSeconds: leg.durationSeconds };
}

/**
 * Route resolution for automatic batching: reuse cached leg/matrix routes when
 * present, otherwise the existing pure road estimate. Never issues a billable
 * external route call from the offer/accept path.
 */
export const resolveCachedOrEstimatedLeg: AutomaticBatchLegResolver = (from, to) => {
  if (!isValidCoordinate(from) || !isValidCoordinate(to)) return null;
  const cached =
    getCachedLegRoute(matrixLegKey(from, to)) ??
    getCachedLegRoute(legRouteKey(from, to));
  const normalized = normalizeLeg(cached as AutomaticBatchLeg | null);
  if (normalized) return normalized;
  return normalizeLeg(estimateRoadRoute(from, to));
};

export function isRiderLocationFresh(
  location: RiderLocationSnapshot | null | undefined,
  nowMs: number,
): boolean {
  if (!location) return false;
  if (!isValidCoordinate({ lat: location.lat as number, lng: location.lng as number })) {
    return false;
  }
  if (typeof location.updatedAt !== 'string') return false;
  const updatedMs = Date.parse(location.updatedAt);
  if (!Number.isFinite(updatedMs) || !Number.isFinite(nowMs)) return false;
  const ageMs = nowMs - updatedMs;
  return ageMs >= 0 && ageMs <= AUTOMATIC_BATCH_LOCATION_MAX_AGE_MS;
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function orderLabel(order: AutomaticBatchOrderSnapshot): string {
  return order.id;
}

function deriveDeadline(
  order: AutomaticBatchOrderSnapshot,
  solo: AutomaticBatchLeg,
): AutomaticBatchDeadlineSnapshot | null {
  const soloTravelMs = solo.durationSeconds * 1000;
  const bufferMs = AUTOMATIC_BATCH_DEADLINE_BUFFER_MINUTES * 60_000;
  const prepMs = parseTimestamp(order.prepDeadline);
  if (prepMs !== null) {
    return {
      orderId: order.id,
      deadlineAtMs: prepMs + soloTravelMs + bufferMs,
      source: 'prep_deadline',
      soloTravelSeconds: solo.durationSeconds,
      soloDistanceKm: solo.distanceKm,
    };
  }
  const etaMinutes = order.etaMinutes;
  if (!isFiniteNonNegative(etaMinutes)) return null;
  const baseMs = parseTimestamp(order.acceptedAt) ?? parseTimestamp(order.createdAt);
  if (baseMs === null) return null;
  return {
    orderId: order.id,
    deadlineAtMs: baseMs + etaMinutes * 60_000,
    source: 'eta_fallback',
    soloTravelSeconds: solo.durationSeconds,
    soloDistanceKm: solo.distanceKm,
  };
}

function resolveSoloLeg(
  order: AutomaticBatchOrderSnapshot,
  restaurant: LatLng,
  resolver: AutomaticBatchLegResolver,
): AutomaticBatchLeg | null {
  let durationSeconds: number | null = isFiniteNonNegative(order.durationSeconds)
    ? order.durationSeconds
    : null;
  let distanceKm: number | null = isFiniteNonNegative(order.distanceKm)
    ? order.distanceKm
    : null;
  if (durationSeconds === null || distanceKm === null) {
    const dest = { lat: order.lat, lng: order.lng };
    if (!isValidCoordinate(dest)) return null;
    const resolved = normalizeLeg(resolver(restaurant, dest));
    if (!resolved) return null;
    if (durationSeconds === null) durationSeconds = resolved.durationSeconds;
    if (distanceKm === null) distanceKm = resolved.distanceKm;
  }
  return { distanceKm, durationSeconds };
}

function currentAssignmentEarning(
  activeOrder: AutomaticBatchOrderSnapshot,
  solo: AutomaticBatchLeg,
  payoutConfig: RiderPayoutConfig,
): number {
  if (isFiniteNonNegative(activeOrder.riderEarning)) {
    return activeOrder.riderEarning;
  }
  return calculateTripPayout(solo.distanceKm, payoutConfig, {
    placedAt: activeOrder.createdAt ?? undefined,
    frozenPeakPay: activeOrder.riderPeakPay ?? 0,
  }).total;
}

function priceStops(
  activeOrder: AutomaticBatchOrderSnapshot,
  candidateOrder: AutomaticBatchOrderSnapshot,
  activeSolo: AutomaticBatchLeg,
  candidateSolo: AutomaticBatchLeg,
  firstOrder: AutomaticBatchOrderSnapshot,
  secondOrder: AutomaticBatchOrderSnapshot,
  payoutConfig: RiderPayoutConfig,
): {
  firstStopPayout: AutomaticBatchPayout;
  secondStopPayout: AutomaticBatchPayout;
  combinedPayout: number;
  currentEarning: number;
  additionalEarning: number;
} {
  const firstDistance = firstOrder.id === activeOrder.id ? activeSolo.distanceKm : candidateSolo.distanceKm;
  const secondDistance = secondOrder.id === activeOrder.id ? activeSolo.distanceKm : candidateSolo.distanceKm;
  const price = priceTrip(firstDistance, secondDistance, payoutConfig, {
    peakPayA: firstOrder.riderPeakPay ?? null,
    peakPayB: secondOrder.riderPeakPay ?? null,
  });
  const firstStopPayout: AutomaticBatchPayout = {
    orderId: firstOrder.id,
    basePay: price.basePayA,
    returnPay: price.returnPayA,
    peakPay: price.peakPayA,
    total: price.feeA,
  };
  const secondStopPayout: AutomaticBatchPayout = {
    orderId: secondOrder.id,
    basePay: price.basePayB,
    returnPay: price.returnPayB,
    peakPay: price.peakPayB,
    total: price.feeB,
  };
  const combinedPayout = price.tripEarning;
  const currentEarning = currentAssignmentEarning(activeOrder, activeSolo, payoutConfig);
  return {
    firstStopPayout,
    secondStopPayout,
    combinedPayout,
    currentEarning,
    additionalEarning: combinedPayout - currentEarning,
  };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
    .join(',')}}`;
}

function fingerprint(value: unknown): string {
  const input = stableStringify(value);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const lo = (h1 >>> 0).toString(16).padStart(8, '0');
  const hi = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${hi}${lo}`;
}

function orderSnapshotForVersion(order: AutomaticBatchOrderSnapshot) {
  return {
    id: order.id,
    restaurantId: order.restaurantId ?? null,
    orderStatus: order.orderStatus ?? null,
    lat: order.lat ?? null,
    lng: order.lng ?? null,
    distanceKm: order.distanceKm ?? null,
    durationSeconds: order.durationSeconds ?? null,
    prepDeadline: order.prepDeadline ?? null,
    acceptedAt: order.acceptedAt ?? null,
    riderAcceptedAt: order.riderAcceptedAt ?? null,
    createdAt: order.createdAt ?? null,
    etaMinutes: order.etaMinutes ?? null,
    riderEarning: order.riderEarning ?? null,
    riderPeakPay: order.riderPeakPay ?? null,
  };
}

function buildVersion(input: {
  activeOrder: AutomaticBatchOrderSnapshot;
  candidateOrder: AutomaticBatchOrderSnapshot;
  stopOrder: [string, string];
  route: SecondOrderOfferRoute;
  deadlines: { firstOrder: AutomaticBatchDeadlineSnapshot; secondOrder: AutomaticBatchDeadlineSnapshot };
}): string {
  return fingerprint({
    activeOrder: orderSnapshotForVersion(input.activeOrder),
    candidateOrder: orderSnapshotForVersion(input.candidateOrder),
    stopOrder: input.stopOrder,
    route: input.route,
    deadlines: input.deadlines,
  });
}

function evaluateSequence(params: {
  first: AutomaticBatchOrderSnapshot;
  second: AutomaticBatchOrderSnapshot;
  firstSolo: AutomaticBatchLeg;
  secondSolo: AutomaticBatchLeg;
  firstDeadline: AutomaticBatchDeadlineSnapshot;
  secondDeadline: AutomaticBatchDeadlineSnapshot;
  riderToRestaurant: AutomaticBatchLeg;
  nowMs: number;
  resolver: AutomaticBatchLegResolver;
}): { evaluation: SequenceEvaluation; crossLeg: AutomaticBatchLeg | null } {
  const {
    first,
    second,
    firstSolo,
    secondSolo,
    firstDeadline,
    secondDeadline,
    riderToRestaurant,
    nowMs,
    resolver,
  } = params;
  const firstPoint = { lat: first.lat, lng: first.lng };
  const secondPoint = { lat: second.lat, lng: second.lng };
  const crossLeg = isValidCoordinate(firstPoint) && isValidCoordinate(secondPoint)
    ? normalizeLeg(resolver(firstPoint, secondPoint))
    : null;
  if (!crossLeg) {
    return {
      crossLeg: null,
      evaluation: {
        stopOrder: [orderLabel(first), orderLabel(second)],
        firstOrderId: first.id,
        secondOrderId: second.id,
        compatible: false,
        reasons: ['unresolved_route'],
        interCustomerTravelSeconds: null,
        addedDelayFirstMs: 0,
        addedDelaySecondMs: null,
        totalAddedDelayMs: null,
        maxAddedDelayMs: null,
        minDeadlineSlackMs: null,
      },
    };
  }

  const riderToRestaurantMs = riderToRestaurant.durationSeconds * 1000;
  const handoverMs = AUTOMATIC_BATCH_FIRST_STOP_HANDOVER_MINUTES * 60_000;
  const soloFirstArrivalMs = nowMs + riderToRestaurantMs + firstSolo.durationSeconds * 1000;
  const soloSecondArrivalMs = nowMs + riderToRestaurantMs + secondSolo.durationSeconds * 1000;
  const batchedFirstArrivalMs = soloFirstArrivalMs;
  const batchedSecondArrivalMs = batchedFirstArrivalMs + handoverMs + crossLeg.durationSeconds * 1000;
  const addedDelayFirstMs = batchedFirstArrivalMs - soloFirstArrivalMs;
  const addedDelaySecondMs = batchedSecondArrivalMs - soloSecondArrivalMs;
  const totalAddedDelayMs = addedDelayFirstMs + addedDelaySecondMs;
  const maxAddedDelayMs = Math.max(addedDelayFirstMs, addedDelaySecondMs);
  const firstSlackMs = firstDeadline.deadlineAtMs - batchedFirstArrivalMs;
  const secondSlackMs = secondDeadline.deadlineAtMs - batchedSecondArrivalMs;
  const minDeadlineSlackMs = Math.min(firstSlackMs, secondSlackMs);

  const maxInterCustomerMs = AUTOMATIC_BATCH_MAX_INTER_CUSTOMER_TRAVEL_MINUTES * 60_000;
  const maxAddedDelayLimitMs = AUTOMATIC_BATCH_MAX_ADDED_DELAY_MINUTES * 60_000;
  const reasons: string[] = [];
  if (crossLeg.durationSeconds * 1000 > maxInterCustomerMs) {
    reasons.push('inter_customer_travel');
  }
  if (addedDelayFirstMs > maxAddedDelayLimitMs || addedDelaySecondMs > maxAddedDelayLimitMs) {
    reasons.push('added_delay');
  }
  if (firstSlackMs < 0 || secondSlackMs < 0) {
    reasons.push('deadline');
  }

  return {
    crossLeg,
    evaluation: {
      stopOrder: [first.id, second.id],
      firstOrderId: first.id,
      secondOrderId: second.id,
      compatible: reasons.length === 0,
      reasons,
      interCustomerTravelSeconds: crossLeg.durationSeconds,
      addedDelayFirstMs,
      addedDelaySecondMs,
      totalAddedDelayMs,
      maxAddedDelayMs,
      minDeadlineSlackMs,
    },
  };
}

function compareEvaluations(a: SequenceEvaluation, b: SequenceEvaluation): number {
  const aTotal = a.totalAddedDelayMs ?? Number.POSITIVE_INFINITY;
  const bTotal = b.totalAddedDelayMs ?? Number.POSITIVE_INFINITY;
  if (aTotal !== bTotal) return aTotal - bTotal;
  const aMax = a.maxAddedDelayMs ?? Number.POSITIVE_INFINITY;
  const bMax = b.maxAddedDelayMs ?? Number.POSITIVE_INFINITY;
  if (aMax !== bMax) return aMax - bMax;
  const aSlack = a.minDeadlineSlackMs ?? Number.NEGATIVE_INFINITY;
  const bSlack = b.minDeadlineSlackMs ?? Number.NEGATIVE_INFINITY;
  if (aSlack !== bSlack) return bSlack - aSlack;
  if (a.firstOrderId !== b.firstOrderId) return a.firstOrderId < b.firstOrderId ? -1 : 1;
  if (a.secondOrderId !== b.secondOrderId) return a.secondOrderId < b.secondOrderId ? -1 : 1;
  return 0;
}

export function evaluateAutomaticBatch(
  input: AutomaticBatchEvaluationInput,
): AutomaticBatchEvaluationResult {
  const { activeOrder, candidateOrder, restaurant } = input;
  const resolver = input.resolveLeg ?? resolveCachedOrEstimatedLeg;

  if (
    !activeOrder.id ||
    !candidateOrder.id ||
    activeOrder.id === candidateOrder.id
  ) {
    return { compatible: false, reason: 'invalid_orders', evaluations: [], offer: null };
  }
  if (
    !activeOrder.restaurantId ||
    !candidateOrder.restaurantId ||
    activeOrder.restaurantId !== candidateOrder.restaurantId
  ) {
    return { compatible: false, reason: 'restaurant_mismatch', evaluations: [], offer: null };
  }
  if (!isValidCoordinate(restaurant)) {
    return { compatible: false, reason: 'invalid_restaurant', evaluations: [], offer: null };
  }
  const activePoint = { lat: activeOrder.lat, lng: activeOrder.lng };
  const candidatePoint = { lat: candidateOrder.lat, lng: candidateOrder.lng };
  if (!isValidCoordinate(activePoint) || !isValidCoordinate(candidatePoint)) {
    return { compatible: false, reason: 'invalid_order_coordinates', evaluations: [], offer: null };
  }

  const loc = input.riderLocation;
  const riderPoint = loc ? { lat: loc.lat as number, lng: loc.lng as number } : null;
  if (!riderPoint || !isValidCoordinate(riderPoint)) {
    return { compatible: false, reason: 'missing_rider_location', evaluations: [], offer: null };
  }
  if (!isRiderLocationFresh(loc, input.nowMs)) {
    return { compatible: false, reason: 'stale_rider_location', evaluations: [], offer: null };
  }

  const riderToRestaurant = normalizeLeg(resolver(riderPoint, restaurant));
  if (!riderToRestaurant) {
    return { compatible: false, reason: 'unresolved_route', evaluations: [], offer: null };
  }

  const activeSolo = resolveSoloLeg(activeOrder, restaurant, resolver);
  const candidateSolo = resolveSoloLeg(candidateOrder, restaurant, resolver);
  if (!activeSolo || !candidateSolo) {
    return { compatible: false, reason: 'unresolved_route', evaluations: [], offer: null };
  }

  const activeDeadline = deriveDeadline(activeOrder, activeSolo);
  const candidateDeadline = deriveDeadline(candidateOrder, candidateSolo);
  if (!activeDeadline || !candidateDeadline) {
    return { compatible: false, reason: 'unknown_deadline', evaluations: [], offer: null };
  }

  const activeFirst = evaluateSequence({
    first: activeOrder,
    second: candidateOrder,
    firstSolo: activeSolo,
    secondSolo: candidateSolo,
    firstDeadline: activeDeadline,
    secondDeadline: candidateDeadline,
    riderToRestaurant,
    nowMs: input.nowMs,
    resolver,
  });
  const candidateFirst = evaluateSequence({
    first: candidateOrder,
    second: activeOrder,
    firstSolo: candidateSolo,
    secondSolo: activeSolo,
    firstDeadline: candidateDeadline,
    secondDeadline: activeDeadline,
    riderToRestaurant,
    nowMs: input.nowMs,
    resolver,
  });
  const evaluations: [SequenceEvaluation, SequenceEvaluation] = [
    activeFirst.evaluation,
    candidateFirst.evaluation,
  ];
  const compatibleSequences = [
    { evaluation: activeFirst.evaluation, crossLeg: activeFirst.crossLeg },
    { evaluation: candidateFirst.evaluation, crossLeg: candidateFirst.crossLeg },
  ].filter((entry) => entry.evaluation.compatible && entry.crossLeg !== null);

  if (compatibleSequences.length === 0) {
    return { compatible: false, reason: 'no_compatible_sequence', evaluations, offer: null };
  }

  compatibleSequences.sort((a, b) => compareEvaluations(a.evaluation, b.evaluation));
  const best = compatibleSequences[0];
  const chosen = best.evaluation;
  const isActiveFirst = chosen.firstOrderId === activeOrder.id;
  const firstOrder = isActiveFirst ? activeOrder : candidateOrder;
  const secondOrder = isActiveFirst ? candidateOrder : activeOrder;
  const firstSolo = isActiveFirst ? activeSolo : candidateSolo;
  const secondSolo = isActiveFirst ? candidateSolo : activeSolo;
  const firstDeadline = isActiveFirst ? activeDeadline : candidateDeadline;
  const secondDeadline = isActiveFirst ? candidateDeadline : activeDeadline;

  const priced = priceStops(
    activeOrder,
    candidateOrder,
    activeSolo,
    candidateSolo,
    firstOrder,
    secondOrder,
    input.payoutConfig,
  );
  const deadlineSnapshots = {
    firstOrder: {
      orderId: firstDeadline.orderId,
      deadlineAtMs: firstDeadline.deadlineAtMs,
      source: firstDeadline.source,
      soloTravelSeconds: firstDeadline.soloTravelSeconds,
      soloDistanceKm: firstDeadline.soloDistanceKm,
    },
    secondOrder: {
      orderId: secondDeadline.orderId,
      deadlineAtMs: secondDeadline.deadlineAtMs,
      source: secondDeadline.source,
      soloTravelSeconds: secondDeadline.soloTravelSeconds,
      soloDistanceKm: secondDeadline.soloDistanceKm,
    },
  };
  const route: SecondOrderOfferRoute = {
    riderLocation: {
      lat: riderPoint.lat,
      lng: riderPoint.lng,
      updatedAt: String(loc?.updatedAt),
    },
    restaurant: { lat: restaurant.lat, lng: restaurant.lng },
    legs: {
      riderToRestaurant: { ...riderToRestaurant },
      restaurantToFirstStop: { ...firstSolo },
      restaurantToSecondStop: { ...secondSolo },
      firstStopToSecondStop: { ...(best.crossLeg as AutomaticBatchLeg) },
    },
  };
  const stopOrder: [string, string] = [firstOrder.id, secondOrder.id];
  const version = buildVersion({
    activeOrder,
    candidateOrder,
    stopOrder,
    route,
    deadlines: deadlineSnapshots,
  });

  const offer: SecondOrderOffer = {
    activeOrderId: activeOrder.id,
    candidateOrderId: candidateOrder.id,
    stopOrder,
    firstOrderId: firstOrder.id,
    secondOrderId: secondOrder.id,
    combinedPayout: priced.combinedPayout,
    currentEarning: priced.currentEarning,
    additionalEarning: priced.additionalEarning,
    firstStopPayout: priced.firstStopPayout,
    secondStopPayout: priced.secondStopPayout,
    route,
    deadlines: deadlineSnapshots,
    version,
  };

  return { compatible: true, evaluations, chosen, offer };
}

export function selectBestSecondOrderOffer(
  input: AutomaticBatchSelectionInput,
): SecondOrderOffer | null {
  const candidates: Array<{ offer: SecondOrderOffer; chosen: SequenceEvaluation }> = [];
  for (const candidateOrder of input.candidateOrders) {
    if (candidateOrder.id === input.activeOrder.id) continue;
    const result = evaluateAutomaticBatch({
      activeOrder: input.activeOrder,
      candidateOrder,
      riderLocation: input.riderLocation,
      restaurant: input.restaurant,
      nowMs: input.nowMs,
      payoutConfig: input.payoutConfig,
      resolveLeg: input.resolveLeg,
    });
    if (result.compatible) {
      candidates.push({ offer: result.offer, chosen: result.chosen });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const evaluationOrder = compareEvaluations(a.chosen, b.chosen);
    if (evaluationOrder !== 0) return evaluationOrder;
    if (a.offer.candidateOrderId === b.offer.candidateOrderId) return 0;
    return a.offer.candidateOrderId < b.offer.candidateOrderId ? -1 : 1;
  });
  return candidates[0].offer;
}
