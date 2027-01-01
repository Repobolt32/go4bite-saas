import { describe, it, expect } from 'vitest';
import {
  AUTOMATIC_BATCH_MAX_ORDERS,
  AUTOMATIC_BATCH_MAX_INTER_CUSTOMER_TRAVEL_MINUTES,
  AUTOMATIC_BATCH_MAX_ADDED_DELAY_MINUTES,
  AUTOMATIC_BATCH_FIRST_STOP_HANDOVER_MINUTES,
  AUTOMATIC_BATCH_DEADLINE_BUFFER_MINUTES,
  AUTOMATIC_BATCH_LOCATION_MAX_AGE_MS,
  isRiderLocationFresh,
  evaluateAutomaticBatch,
  selectBestSecondOrderOffer,
  type AutomaticBatchOrderSnapshot,
  type AutomaticBatchLegResolver,
  type LatLng,
  type RiderLocationSnapshot,
} from '@/lib/automaticBatch';
import type { RiderPayoutConfig } from '@/lib/riderPayout';

const NOW = Date.parse('2026-12-28T10:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();

const RESTAURANT: LatLng = { lat: 10, lng: 20 };
const RIDER_LOCATION: RiderLocationSnapshot = {
  lat: 10.001,
  lng: 20.001,
  updatedAt: new Date(NOW - 10_000).toISOString(),
};

// Saas payout config shape: per-started-km rate with a ₹20 floor under 2 km.
const PAYOUT_CONFIG: RiderPayoutConfig = {
  perKmRate: 12,
  returnPayEnabled: true,
  returnPayPerKm: 3,
  peakPayEnabled: false,
  peakPayStart: null,
  peakPayEnd: null,
  peakPayAmount: 0,
};

const ACTIVE_COORDS: LatLng = { lat: 10.02, lng: 20 };
const CANDIDATE_COORDS: LatLng = { lat: 10.03, lng: 20 };

interface LegFixture {
  distanceKm: number;
  durationSeconds: number;
}

function keyOf(from: LatLng, to: LatLng): string {
  return `${from.lat},${from.lng}->${to.lat},${to.lng}`;
}

function fixtureResolver(legs: Record<string, LegFixture | null>): AutomaticBatchLegResolver {
  return (from, to) => {
    const key = keyOf(from, to);
    return Object.prototype.hasOwnProperty.call(legs, key) ? legs[key] : null;
  };
}

function activeOrder(overrides: Partial<AutomaticBatchOrderSnapshot> = {}): AutomaticBatchOrderSnapshot {
  return {
    id: 'aaaaaaaa-0000-4000-8000-000000000001',
    restaurantId: 'restaurant-1',
    orderStatus: 'ready',
    lat: ACTIVE_COORDS.lat,
    lng: ACTIVE_COORDS.lng,
    distanceKm: 3,
    durationSeconds: 600,
    prepDeadline: '2026-12-28T10:30:00.000Z',
    acceptedAt: '2026-12-28T09:30:00.000Z',
    riderAcceptedAt: '2026-12-28T09:45:00.000Z',
    createdAt: '2026-12-28T09:20:00.000Z',
    etaMinutes: 30,
    riderEarning: 52,
    riderPeakPay: 7,
    ...overrides,
  };
}

function candidateOrder(overrides: Partial<AutomaticBatchOrderSnapshot> = {}): AutomaticBatchOrderSnapshot {
  return {
    id: 'bbbbbbbb-0000-4000-8000-000000000002',
    restaurantId: 'restaurant-1',
    orderStatus: 'ready',
    lat: CANDIDATE_COORDS.lat,
    lng: CANDIDATE_COORDS.lng,
    distanceKm: 1.5,
    durationSeconds: 480,
    prepDeadline: '2026-12-28T10:32:00.000Z',
    acceptedAt: '2026-12-28T09:35:00.000Z',
    riderAcceptedAt: null,
    createdAt: '2026-12-28T09:25:00.000Z',
    etaMinutes: 30,
    riderEarning: 36,
    riderPeakPay: 11,
    ...overrides,
  };
}

function standardLegs(): Record<string, LegFixture> {
  return {
    [keyOf({ lat: RIDER_LOCATION.lat, lng: RIDER_LOCATION.lng }, RESTAURANT)]: {
      distanceKm: 0.5,
      durationSeconds: 120,
    },
    [keyOf(RESTAURANT, ACTIVE_COORDS)]: { distanceKm: 3, durationSeconds: 600 },
    [keyOf(RESTAURANT, CANDIDATE_COORDS)]: { distanceKm: 1.5, durationSeconds: 480 },
    [keyOf(ACTIVE_COORDS, CANDIDATE_COORDS)]: { distanceKm: 1.2, durationSeconds: 60 },
    [keyOf(CANDIDATE_COORDS, ACTIVE_COORDS)]: { distanceKm: 1.2, durationSeconds: 240 },
  };
}

describe('automatic batch fixed constants', () => {
  it('uses the fixed ready-only batching constants', () => {
    expect(AUTOMATIC_BATCH_MAX_ORDERS).toBe(2);
    expect(AUTOMATIC_BATCH_MAX_INTER_CUSTOMER_TRAVEL_MINUTES).toBe(5);
    expect(AUTOMATIC_BATCH_MAX_ADDED_DELAY_MINUTES).toBe(5);
    expect(AUTOMATIC_BATCH_FIRST_STOP_HANDOVER_MINUTES).toBe(2);
    expect(AUTOMATIC_BATCH_DEADLINE_BUFFER_MINUTES).toBe(5);
    expect(AUTOMATIC_BATCH_LOCATION_MAX_AGE_MS).toBe(60_000);
  });

  it('treats rider location fresh within 60 seconds (inclusive) and stale beyond it', () => {
    expect(isRiderLocationFresh({ ...RIDER_LOCATION, updatedAt: NOW_ISO }, NOW)).toBe(true);
    expect(isRiderLocationFresh({ ...RIDER_LOCATION, updatedAt: new Date(NOW - 60_000).toISOString() }, NOW)).toBe(true);
    expect(isRiderLocationFresh({ ...RIDER_LOCATION, updatedAt: new Date(NOW - 60_001).toISOString() }, NOW)).toBe(false);
    expect(isRiderLocationFresh({ ...RIDER_LOCATION, updatedAt: new Date(NOW + 1).toISOString() }, NOW)).toBe(false);
    expect(isRiderLocationFresh({ ...RIDER_LOCATION, updatedAt: null }, NOW)).toBe(false);
    expect(isRiderLocationFresh(null, NOW)).toBe(false);
    expect(isRiderLocationFresh({ lat: Number.NaN, lng: 20, updatedAt: NOW_ISO }, NOW)).toBe(false);
  });
});

describe('automatic batch compatibility and offer quote', () => {
  it('evaluates both delivery sequences and picks the one that minimizes added customer delay', () => {
    const result = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });

    expect(result.compatible).toBe(true);
    if (!result.compatible) return;

    expect(result.evaluations).toHaveLength(2);
    const activeFirst = result.evaluations.find((e) => e.firstOrderId === activeOrder().id);
    const candidateFirst = result.evaluations.find((e) => e.firstOrderId === candidateOrder().id);
    expect(activeFirst?.compatible).toBe(true);
    expect(activeFirst?.addedDelaySecondMs).toBe(300_000);
    expect(candidateFirst?.compatible).toBe(true);
    expect(candidateFirst?.addedDelaySecondMs).toBe(240_000);

    expect(result.chosen.stopOrder).toEqual([candidateOrder().id, activeOrder().id]);
    expect(result.offer.stopOrder).toEqual([candidateOrder().id, activeOrder().id]);

    // Saas per-started-km pricing with ₹20 floor under 2 km:
    // stop 1 (candidate, 1.5 km): base 24 + peak 11 = 35 (no return pay).
    // stop 2 (active, 3 km): base 36 + return 9 + peak 7 = 52.
    expect(result.offer.firstStopPayout).toEqual({
      orderId: candidateOrder().id,
      basePay: 24,
      returnPay: 0,
      peakPay: 11,
      total: 35,
    });
    expect(result.offer.secondStopPayout).toEqual({
      orderId: activeOrder().id,
      basePay: 36,
      returnPay: 9,
      peakPay: 7,
      total: 52,
    });
    expect(result.offer.combinedPayout).toBe(87);
    expect(result.offer.currentEarning).toBe(52);
    expect(result.offer.additionalEarning).toBe(35);
    expect(result.offer.route.legs).toEqual({
      riderToRestaurant: { distanceKm: 0.5, durationSeconds: 120 },
      restaurantToFirstStop: { distanceKm: 1.5, durationSeconds: 480 },
      restaurantToSecondStop: { distanceKm: 3, durationSeconds: 600 },
      firstStopToSecondStop: { distanceKm: 1.2, durationSeconds: 240 },
    });
  });

  it('selects the best candidate deterministically when multiple candidates are compatible', () => {
    const secondCandidate = candidateOrder({
      id: 'cccccccc-0000-4000-8000-000000000003',
      prepDeadline: '2026-12-28T10:40:00.000Z',
    });
    const legs = standardLegs();
    legs[keyOf(RESTAURANT, { lat: 10.04, lng: 20 })] = { distanceKm: 2, durationSeconds: 720 };
    legs[keyOf(ACTIVE_COORDS, { lat: 10.04, lng: 20 })] = { distanceKm: 1, durationSeconds: 60 };
    legs[keyOf({ lat: 10.04, lng: 20 }, ACTIVE_COORDS)] = { distanceKm: 1, durationSeconds: 60 };
    legs[keyOf(CANDIDATE_COORDS, { lat: 10.04, lng: 20 })] = { distanceKm: 1, durationSeconds: 60 };
    legs[keyOf({ lat: 10.04, lng: 20 }, CANDIDATE_COORDS)] = { distanceKm: 1, durationSeconds: 60 };

    const later = { ...secondCandidate, lat: 10.04, lng: 20, durationSeconds: 720 };
    const offer = selectBestSecondOrderOffer({
      activeOrder: activeOrder(),
      candidateOrders: [candidateOrder(), later],
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(legs),
    });

    expect(offer?.candidateOrderId).toBe(later.id);
    expect(offer?.stopOrder).toEqual([activeOrder().id, later.id]);
  });
});

describe('automatic batch route limits, deadlines, and failure modes', () => {
  it('rejects both sequences when inter-customer travel exceeds 5 minutes', () => {
    const legs = standardLegs();
    legs[keyOf(ACTIVE_COORDS, CANDIDATE_COORDS)] = { distanceKm: 3, durationSeconds: 301 };
    legs[keyOf(CANDIDATE_COORDS, ACTIVE_COORDS)] = { distanceKm: 3, durationSeconds: 301 };
    const result = evaluateAutomaticBatch({
      activeOrder: activeOrder({ durationSeconds: 900, distanceKm: 2 }),
      candidateOrder: candidateOrder({ durationSeconds: 900, distanceKm: 2 }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(legs),
    });

    expect(result.compatible).toBe(false);
    if (result.compatible) return;
    expect(result.reason).toBe('no_compatible_sequence');
    expect(result.evaluations).toHaveLength(2);
    for (const evaluation of result.evaluations) {
      expect(evaluation.compatible).toBe(false);
      expect(evaluation.reasons).toContain('inter_customer_travel');
    }
  });

  it('enforces the 5-minute per-customer added delay limit on both boundaries', () => {
    const baseLegs = standardLegs();
    baseLegs[keyOf(RESTAURANT, ACTIVE_COORDS)] = { distanceKm: 1, durationSeconds: 60 };
    baseLegs[keyOf(RESTAURANT, CANDIDATE_COORDS)] = { distanceKm: 1, durationSeconds: 60 };
    baseLegs[keyOf(ACTIVE_COORDS, CANDIDATE_COORDS)] = { distanceKm: 1, durationSeconds: 180 };
    baseLegs[keyOf(CANDIDATE_COORDS, ACTIVE_COORDS)] = { distanceKm: 1, durationSeconds: 180 };
    const boundary = evaluateAutomaticBatch({
      activeOrder: activeOrder({ durationSeconds: 60, distanceKm: 1, prepDeadline: '2026-12-28T11:00:00.000Z' }),
      candidateOrder: candidateOrder({ durationSeconds: 60, distanceKm: 1, prepDeadline: '2026-12-28T11:00:00.000Z' }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(baseLegs),
    });
    expect(boundary.compatible).toBe(true);
    if (boundary.compatible) {
      expect(boundary.chosen.addedDelayFirstMs).toBe(0);
      expect(boundary.chosen.addedDelaySecondMs).toBe(300_000);
    }

    const failingLegs = {
      ...baseLegs,
      [keyOf(ACTIVE_COORDS, CANDIDATE_COORDS)]: { distanceKm: 1, durationSeconds: 181 },
      [keyOf(CANDIDATE_COORDS, ACTIVE_COORDS)]: { distanceKm: 1, durationSeconds: 181 },
    };
    const failing = evaluateAutomaticBatch({
      activeOrder: activeOrder({ durationSeconds: 60, distanceKm: 1, prepDeadline: '2026-12-28T11:00:00.000Z' }),
      candidateOrder: candidateOrder({ durationSeconds: 60, distanceKm: 1, prepDeadline: '2026-12-28T11:00:00.000Z' }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(failingLegs),
    });
    expect(failing.compatible).toBe(false);
    if (failing.compatible) return;
    for (const evaluation of failing.evaluations) {
      expect(evaluation.reasons).toContain('added_delay');
      expect(evaluation.reasons).not.toContain('inter_customer_travel');
    }
  });

  it('uses the compatible sequence when only one delivery order passes limits', () => {
    const legs = standardLegs();
    legs[keyOf(RESTAURANT, ACTIVE_COORDS)] = { distanceKm: 1, durationSeconds: 60 };
    legs[keyOf(RESTAURANT, CANDIDATE_COORDS)] = { distanceKm: 1, durationSeconds: 60 };
    legs[keyOf(ACTIVE_COORDS, CANDIDATE_COORDS)] = { distanceKm: 4, durationSeconds: 360 };
    legs[keyOf(CANDIDATE_COORDS, ACTIVE_COORDS)] = { distanceKm: 1, durationSeconds: 100 };
    const result = evaluateAutomaticBatch({
      activeOrder: activeOrder({ durationSeconds: 60, distanceKm: 1, prepDeadline: '2026-12-28T11:00:00.000Z' }),
      candidateOrder: candidateOrder({ durationSeconds: 60, distanceKm: 1, prepDeadline: '2026-12-28T11:00:00.000Z' }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(legs),
    });

    expect(result.compatible).toBe(true);
    if (!result.compatible) return;
    const activeFirst = result.evaluations.find((e) => e.firstOrderId === activeOrder().id);
    expect(activeFirst?.compatible).toBe(false);
    expect(activeFirst?.reasons).toContain('inter_customer_travel');
    expect(result.chosen.stopOrder).toEqual([candidateOrder().id, activeOrder().id]);
  });

  it('derives deadlines from original prep_deadline + solo travel + 5 minutes and never from food_ready_at', () => {
    const standard = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(standard.compatible).toBe(true);
    if (!standard.compatible) return;
    expect(standard.offer.deadlines.firstOrder).toMatchObject({
      orderId: candidateOrder().id,
      deadlineAtMs: Date.parse('2026-12-28T10:45:00.000Z'),
      source: 'prep_deadline',
      soloTravelSeconds: 480,
    });
    expect(standard.offer.deadlines.secondOrder).toMatchObject({
      orderId: activeOrder().id,
      deadlineAtMs: Date.parse('2026-12-28T10:45:00.000Z'),
      source: 'prep_deadline',
      soloTravelSeconds: 600,
    });

    const lateReady = evaluateAutomaticBatch({
      activeOrder: activeOrder({
        foodReadyAt: '2026-12-28T10:50:00.000Z',
        prepDeadline: '2026-12-28T10:30:00.000Z',
      }),
      candidateOrder: candidateOrder({ foodReadyAt: '2026-12-28T10:55:00.000Z' }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: Date.parse('2026-12-28T10:36:00.000Z'),
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(lateReady.compatible).toBe(false);
    if (lateReady.compatible) return;
    expect(lateReady.evaluations.every((e) => e.reasons.includes('deadline'))).toBe(true);
  });

  it('falls back to accepted/created time + stored ETA and skips batching when deadline is unknown', () => {
    const fallback = evaluateAutomaticBatch({
      activeOrder: activeOrder({ prepDeadline: null, acceptedAt: '2026-12-28T09:40:00.000Z', etaMinutes: 40 }),
      candidateOrder: candidateOrder({
        prepDeadline: null,
        acceptedAt: null,
        createdAt: '2026-12-28T09:45:00.000Z',
        etaMinutes: 35,
      }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(fallback.compatible).toBe(true);
    if (!fallback.compatible) return;
    expect(fallback.offer.deadlines.firstOrder).toMatchObject({
      orderId: candidateOrder().id,
      deadlineAtMs: Date.parse('2026-12-28T10:20:00.000Z'),
      source: 'eta_fallback',
    });
    expect(fallback.offer.deadlines.secondOrder).toMatchObject({
      orderId: activeOrder().id,
      deadlineAtMs: Date.parse('2026-12-28T10:20:00.000Z'),
      source: 'eta_fallback',
    });

    const unknown = evaluateAutomaticBatch({
      activeOrder: activeOrder({ prepDeadline: null, etaMinutes: null }),
      candidateOrder: candidateOrder({ prepDeadline: null, etaMinutes: null }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(unknown.compatible).toBe(false);
    if (!unknown.compatible) expect(unknown.reason).toBe('unknown_deadline');
  });

  it('skips batching on missing or stale rider location', () => {
    const stale = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: { ...RIDER_LOCATION, updatedAt: new Date(NOW - 60_001).toISOString() },
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(stale.compatible).toBe(false);
    if (!stale.compatible) expect(stale.reason).toBe('stale_rider_location');

    const missing = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: null,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(missing.compatible).toBe(false);
    if (!missing.compatible) expect(missing.reason).toBe('missing_rider_location');

    const freshBoundary = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: { ...RIDER_LOCATION, updatedAt: new Date(NOW - 60_000).toISOString() },
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(freshBoundary.compatible).toBe(true);
  });

  it('skips batching when the rider-to-restaurant or solo leg route cannot be resolved', () => {
    const legs = standardLegs();
    const riderPoint = { lat: RIDER_LOCATION.lat, lng: RIDER_LOCATION.lng };
    delete legs[keyOf(riderPoint, RESTAURANT)];
    const result = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(legs),
    });
    expect(result.compatible).toBe(false);
    if (!result.compatible) expect(result.reason).toBe('unresolved_route');

    const resolvedSolo = evaluateAutomaticBatch({
      activeOrder: activeOrder({ distanceKm: null, durationSeconds: null }),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(resolvedSolo.compatible).toBe(true);

    const missingSolo = standardLegs();
    delete missingSolo[keyOf(RESTAURANT, ACTIVE_COORDS)];
    const unresolvedSolo = evaluateAutomaticBatch({
      activeOrder: activeOrder({ distanceKm: null, durationSeconds: null }),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(missingSolo),
    });
    expect(unresolvedSolo.compatible).toBe(false);
    if (!unresolvedSolo.compatible) expect(unresolvedSolo.reason).toBe('unresolved_route');
  });

  it('treats one unresolved cross-route sequence as ineligible while keeping the other', () => {
    const legs = standardLegs();
    delete legs[keyOf(ACTIVE_COORDS, CANDIDATE_COORDS)];
    legs[keyOf(CANDIDATE_COORDS, ACTIVE_COORDS)] = { distanceKm: 1.2, durationSeconds: 60 };
    const result = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(legs),
    });
    expect(result.compatible).toBe(true);
    if (!result.compatible) return;
    const activeFirst = result.evaluations.find((e) => e.firstOrderId === activeOrder().id);
    expect(activeFirst?.compatible).toBe(false);
    expect(activeFirst?.reasons).toContain('unresolved_route');
    expect(result.chosen.stopOrder).toEqual([candidateOrder().id, activeOrder().id]);
  });

  it('requires matching non-null restaurant ids and valid order coordinates', () => {
    const mismatch = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder({ restaurantId: 'restaurant-2' }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(mismatch.compatible).toBe(false);
    if (!mismatch.compatible) expect(mismatch.reason).toBe('restaurant_mismatch');

    const nullRestaurant = evaluateAutomaticBatch({
      activeOrder: activeOrder({ restaurantId: null }),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(nullRestaurant.compatible).toBe(false);
    if (!nullRestaurant.compatible) expect(nullRestaurant.reason).toBe('restaurant_mismatch');

    const badCoords = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder({ lat: null }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(badCoords.compatible).toBe(false);
    if (!badCoords.compatible) expect(badCoords.reason).toBe('invalid_order_coordinates');
  });
});

describe('automatic batch pricing and versioning', () => {
  it('pays return pay on stop 2 only and preserves each order frozen peak pay regardless of live peak config', () => {
    const config: RiderPayoutConfig = {
      ...PAYOUT_CONFIG,
      returnPayEnabled: true,
      returnPayPerKm: 3,
      peakPayEnabled: true,
      peakPayStart: '00:00',
      peakPayEnd: '23:59',
      peakPayAmount: 50,
    };
    const result = evaluateAutomaticBatch({
      activeOrder: activeOrder({ riderPeakPay: 7, riderEarning: null }),
      candidateOrder: candidateOrder({ riderPeakPay: 11 }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: config,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(result.compatible).toBe(true);
    if (!result.compatible) return;
    expect(result.offer.firstStopPayout).toMatchObject({ basePay: 24, returnPay: 0, peakPay: 11, total: 35 });
    expect(result.offer.secondStopPayout).toMatchObject({ basePay: 36, returnPay: 9, peakPay: 7, total: 52 });
    expect(result.offer.combinedPayout).toBe(87);
    expect(result.offer.currentEarning).toBe(52);
    expect(result.offer.additionalEarning).toBe(35);

    const disabled = evaluateAutomaticBatch({
      activeOrder: activeOrder({ riderEarning: 43 }),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: { ...PAYOUT_CONFIG, returnPayEnabled: false },
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(disabled.compatible).toBe(true);
    if (!disabled.compatible) return;
    expect(disabled.offer.firstStopPayout).toMatchObject({ basePay: 24, returnPay: 0, peakPay: 11, total: 35 });
    expect(disabled.offer.secondStopPayout).toMatchObject({ basePay: 36, returnPay: 0, peakPay: 7, total: 43 });
    expect(disabled.offer.combinedPayout).toBe(78);
    expect(disabled.offer.currentEarning).toBe(43);
    expect(disabled.offer.additionalEarning).toBe(35);
  });

  it('treats a legacy null frozen peak as zero for current earning instead of recomputing live peak', () => {
    const config: RiderPayoutConfig = {
      ...PAYOUT_CONFIG,
      returnPayEnabled: true,
      returnPayPerKm: 3,
      peakPayEnabled: true,
      peakPayStart: '00:00',
      peakPayEnd: '23:59',
      peakPayAmount: 50,
    };
    const result = evaluateAutomaticBatch({
      activeOrder: activeOrder({ riderEarning: null, riderPeakPay: null }),
      candidateOrder: candidateOrder({ riderPeakPay: 11 }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: config,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(result.compatible).toBe(true);
    if (!result.compatible) return;

    expect(result.offer.firstStopPayout.total).toBe(35);
    expect(result.offer.secondStopPayout.total).toBe(45);
    expect(result.offer.combinedPayout).toBe(80);
    expect(result.offer.currentEarning).toBe(45);
    expect(result.offer.additionalEarning).toBe(35);
  });

  it('keeps quoted payout and stop order identical to the recomputed offer for the same state', () => {
    const first = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    const second = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW + 30_000,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(first.compatible).toBe(true);
    expect(second.compatible).toBe(true);
    if (!first.compatible || !second.compatible) return;
    expect(second.offer.stopOrder).toEqual(first.offer.stopOrder);
    expect(second.offer.combinedPayout).toBe(first.offer.combinedPayout);
    expect(second.offer.additionalEarning).toBe(first.offer.additionalEarning);
    expect(second.offer.version).toBe(first.offer.version);
  });

  it('changes the offer version when state, route, or rider location changes', () => {
    const base = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(base.compatible).toBe(true);
    if (!base.compatible) return;

    const movedRouteLegs = standardLegs();
    movedRouteLegs[keyOf(CANDIDATE_COORDS, ACTIVE_COORDS)] = { distanceKm: 1.4, durationSeconds: 90 };
    const movedRoute = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(movedRouteLegs),
    });
    expect(movedRoute.compatible).toBe(true);
    if (movedRoute.compatible) expect(movedRoute.offer.version).not.toBe(base.offer.version);

    const changedCandidate = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder({ durationSeconds: 481 }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(changedCandidate.compatible).toBe(true);
    if (changedCandidate.compatible) expect(changedCandidate.offer.version).not.toBe(base.offer.version);

    const movedRider = evaluateAutomaticBatch({
      activeOrder: activeOrder(),
      candidateOrder: candidateOrder(),
      riderLocation: { ...RIDER_LOCATION, updatedAt: new Date(NOW - 5_000).toISOString() },
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(standardLegs()),
    });
    expect(movedRider.compatible).toBe(true);
    if (movedRider.compatible) expect(movedRider.offer.version).not.toBe(base.offer.version);
  });

  it('breaks sequence ties deterministically by stop-order id', () => {
    const legs = standardLegs();
    legs[keyOf(RESTAURANT, ACTIVE_COORDS)] = { distanceKm: 1, durationSeconds: 60 };
    legs[keyOf(RESTAURANT, CANDIDATE_COORDS)] = { distanceKm: 1, durationSeconds: 60 };
    legs[keyOf(ACTIVE_COORDS, CANDIDATE_COORDS)] = { distanceKm: 1, durationSeconds: 180 };
    legs[keyOf(CANDIDATE_COORDS, ACTIVE_COORDS)] = { distanceKm: 1, durationSeconds: 180 };
    const tied = evaluateAutomaticBatch({
      activeOrder: activeOrder({ id: '00000000-0000-4000-8000-000000000001', durationSeconds: 60, distanceKm: 1, prepDeadline: '2026-12-28T11:00:00.000Z' }),
      candidateOrder: candidateOrder({ id: 'ffffffff-0000-4000-8000-000000000002', durationSeconds: 60, distanceKm: 1, prepDeadline: '2026-12-28T11:00:00.000Z' }),
      riderLocation: RIDER_LOCATION,
      restaurant: RESTAURANT,
      nowMs: NOW,
      payoutConfig: PAYOUT_CONFIG,
      resolveLeg: fixtureResolver(legs),
    });
    expect(tied.compatible).toBe(true);
    if (!tied.compatible) return;
    expect(tied.evaluations[0].totalAddedDelayMs).toBe(tied.evaluations[1].totalAddedDelayMs);
    expect(tied.chosen.stopOrder).toEqual([
      '00000000-0000-4000-8000-000000000001',
      'ffffffff-0000-4000-8000-000000000002',
    ]);
  });
});
