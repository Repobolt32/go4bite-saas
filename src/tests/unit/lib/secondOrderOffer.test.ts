import { describe, it, expect } from 'vitest';
import {
  activeTripStartIso,
  closedPickupCodeIds,
  isActiveOrderEligibleForSecondOrder,
  isCandidateOrderEligibleForSecondOrder,
  isCandidateRejectedForCurrentTrip,
  isValidSecondOrderOfferPayload,
  secondOrderOfferDeadlinesEqual,
  secondOrderOfferQuoteMatches,
  secondOrderOfferRouteEqual,
  toOrderSnapshot,
  toRiderLocationSnapshot,
  type SecondOrderOrderRow,
} from '@/lib/secondOrderOffer';
import type { SecondOrderOffer } from '@/lib/automaticBatch';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ACTIVE_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const CANDIDATE_ID = 'bbbbbbbb-0000-4000-8000-000000000002';
const isUuid = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

function activeRow(overrides: Partial<SecondOrderOrderRow> = {}): SecondOrderOrderRow {
  return {
    id: ACTIVE_ID,
    order_status: 'ready',
    rider_id: 'rider-1',
    restaurant_id: TENANT_A,
    batch_id: null,
    lat: 10.02,
    lng: 20,
    distance_km: 3,
    duration_seconds: 600,
    prep_deadline: '2026-12-28T10:30:00.000Z',
    accepted_at: '2026-12-28T09:30:00.000Z',
    rider_accepted_at: '2026-12-28T09:45:00.000Z',
    created_at: '2026-12-28T09:20:00.000Z',
    eta_minutes: 30,
    rider_earning: 52,
    rider_peak_pay: 7,
    rapido_booked_at: null,
    pickup_otp_verified_at: null,
    rider_started_at: null,
    food_ready_at: '2026-12-28T09:50:00.000Z',
    ...overrides,
  };
}

function candidateRow(overrides: Partial<SecondOrderOrderRow> = {}): SecondOrderOrderRow {
  return {
    id: CANDIDATE_ID,
    order_status: 'ready',
    rider_id: null,
    restaurant_id: TENANT_A,
    batch_id: null,
    lat: 10.03,
    lng: 20,
    distance_km: 1.5,
    duration_seconds: 480,
    prep_deadline: '2026-12-28T10:32:00.000Z',
    accepted_at: null,
    rider_accepted_at: null,
    created_at: '2026-12-28T09:25:00.000Z',
    eta_minutes: 30,
    rider_earning: null,
    rider_peak_pay: 11,
    rapido_booked_at: null,
    pickup_otp_verified_at: null,
    rider_started_at: null,
    food_ready_at: '2026-12-28T09:55:00.000Z',
    ...overrides,
  };
}

const offer: SecondOrderOffer = {
  activeOrderId: ACTIVE_ID,
  candidateOrderId: CANDIDATE_ID,
  stopOrder: [CANDIDATE_ID, ACTIVE_ID],
  firstOrderId: CANDIDATE_ID,
  secondOrderId: ACTIVE_ID,
  combinedPayout: 87,
  currentEarning: 52,
  additionalEarning: 35,
  firstStopPayout: { orderId: CANDIDATE_ID, basePay: 24, returnPay: 0, peakPay: 11, total: 35 },
  secondStopPayout: { orderId: ACTIVE_ID, basePay: 36, returnPay: 9, peakPay: 7, total: 52 },
  route: {
    riderLocation: { lat: 10.001, lng: 20.001, updatedAt: '2026-12-28T09:59:50.000Z' },
    restaurant: { lat: 10, lng: 20 },
    legs: {
      riderToRestaurant: { distanceKm: 0.5, durationSeconds: 120 },
      restaurantToFirstStop: { distanceKm: 1.5, durationSeconds: 480 },
      restaurantToSecondStop: { distanceKm: 3, durationSeconds: 600 },
      firstStopToSecondStop: { distanceKm: 1.2, durationSeconds: 240 },
    },
  },
  deadlines: {
    firstOrder: {
      orderId: CANDIDATE_ID,
      deadlineAtMs: 1,
      source: 'prep_deadline',
      soloTravelSeconds: 480,
      soloDistanceKm: 1.5,
    },
    secondOrder: {
      orderId: ACTIVE_ID,
      deadlineAtMs: 2,
      source: 'prep_deadline',
      soloTravelSeconds: 600,
      soloDistanceKm: 3,
    },
  },
  version: 'abc123',
};

describe('second-order eligibility', () => {
  it('active order must be ready, unbatched, tenant-owned, uncollected and not pickup-started', () => {
    expect(isActiveOrderEligibleForSecondOrder(activeRow(), new Set())).toBe(true);
    expect(isActiveOrderEligibleForSecondOrder(activeRow({ order_status: 'preparing' }), new Set())).toBe(false);
    expect(isActiveOrderEligibleForSecondOrder(activeRow({ batch_id: 'batch-1' }), new Set())).toBe(false);
    expect(isActiveOrderEligibleForSecondOrder(activeRow({ restaurant_id: null }), new Set())).toBe(false);
    expect(isActiveOrderEligibleForSecondOrder(activeRow({ restaurant_id: '  ' }), new Set())).toBe(false);
    expect(isActiveOrderEligibleForSecondOrder(activeRow({ pickup_otp_verified_at: '2026-12-28T09:59:00.000Z' }), new Set())).toBe(false);
    expect(isActiveOrderEligibleForSecondOrder(activeRow({ rider_started_at: '2026-12-28T09:59:00.000Z' }), new Set())).toBe(false);
    expect(isActiveOrderEligibleForSecondOrder(activeRow({ pickup_issue_at: '2026-12-28T09:59:00.000Z' }), new Set())).toBe(false);
    expect(isActiveOrderEligibleForSecondOrder(activeRow(), new Set([ACTIVE_ID]))).toBe(false);
  });

  it('candidate must be ready, unassigned, not Rapido-booked, same tenant and uncollected', () => {
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow(), TENANT_A, new Set())).toBe(true);
    // Tenant A's active order never pairs with tenant B's candidate.
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow({ restaurant_id: TENANT_B }), TENANT_A, new Set())).toBe(false);
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow({ restaurant_id: null }), TENANT_A, new Set())).toBe(false);
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow(), null, new Set())).toBe(false);
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow({ order_status: 'preparing' }), TENANT_A, new Set())).toBe(false);
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow({ rider_id: 'another-rider' }), TENANT_A, new Set())).toBe(false);
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow({ rapido_booked_at: '2026-12-28T09:50:00.000Z' }), TENANT_A, new Set())).toBe(false);
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow({ batch_id: 'batch-1' }), TENANT_A, new Set())).toBe(false);
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow({ pickup_otp_verified_at: '2026-12-28T09:59:00.000Z' }), TENANT_A, new Set())).toBe(false);
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow(), TENANT_A, new Set([CANDIDATE_ID]))).toBe(false);
  });

  it('closed pickup codes exclude both active and candidate orders', () => {
    const closed = closedPickupCodeIds([
      { order_id: ACTIVE_ID, closed_at: '2026-12-28T09:58:00.000Z' },
      { order_id: CANDIDATE_ID, closed_at: null },
    ]);
    expect(closed.has(ACTIVE_ID)).toBe(true);
    expect(closed.has(CANDIDATE_ID)).toBe(false);
    expect(isActiveOrderEligibleForSecondOrder(activeRow(), closed)).toBe(false);
    expect(isCandidateOrderEligibleForSecondOrder(candidateRow(), TENANT_A, closed)).toBe(true);
  });

  it('declining a candidate suppresses it only for the current active-order trip', () => {
    const tripStart = activeTripStartIso(activeRow());
    expect(tripStart).toBe('2026-12-28T09:45:00.000Z');
    // Rejected after trip started -> suppressed.
    expect(
      isCandidateRejectedForCurrentTrip(
        [{ order_id: CANDIDATE_ID, rejected_at: '2026-12-28T09:50:00.000Z' }],
        CANDIDATE_ID,
        tripStart,
      ),
    ).toBe(true);
    // Rejected before this trip started -> not suppressed on the new trip.
    expect(
      isCandidateRejectedForCurrentTrip(
        [{ order_id: CANDIDATE_ID, rejected_at: '2026-12-28T09:40:00.000Z' }],
        CANDIDATE_ID,
        tripStart,
      ),
    ).toBe(false);
    // Missing trip start fails closed.
    expect(
      isCandidateRejectedForCurrentTrip(
        [{ order_id: CANDIDATE_ID, rejected_at: '2026-12-28T09:40:00.000Z' }],
        CANDIDATE_ID,
        null,
      ),
    ).toBe(true);
    // Other candidates unaffected.
    expect(
      isCandidateRejectedForCurrentTrip(
        [{ order_id: CANDIDATE_ID, rejected_at: '2026-12-28T09:50:00.000Z' }],
        'cccccccc-0000-4000-8000-000000000003',
        tripStart,
      ),
    ).toBe(false);
  });
});

describe('second-order quote payload validation and comparison', () => {
  it('converts DB rows into snapshots and handles invalid json', () => {
    expect(toOrderSnapshot(activeRow())).toMatchObject({
      id: ACTIVE_ID,
      restaurantId: TENANT_A,
      orderStatus: 'ready',
      lat: 10.02,
      lng: 20,
      distanceKm: 3,
      durationSeconds: 600,
      riderPeakPay: 7,
    });
    expect(toRiderLocationSnapshot({ lat: 10.1, lng: 20.2 }, '2026-12-28T09:59:50.000Z')).toEqual({
      lat: 10.1,
      lng: 20.2,
      updatedAt: '2026-12-28T09:59:50.000Z',
    });
    expect(toRiderLocationSnapshot('bad', 123)).toEqual({ lat: null, lng: null, updatedAt: null });
  });

  it('validates the untrusted client offer payload shape before acceptance', () => {
    expect(isValidSecondOrderOfferPayload(offer, isUuid)).toBe(true);
    expect(isValidSecondOrderOfferPayload(null, isUuid)).toBe(false);
    expect(isValidSecondOrderOfferPayload({ ...offer, activeOrderId: 'not-a-uuid' }, isUuid)).toBe(false);
    expect(isValidSecondOrderOfferPayload({ ...offer, candidateOrderId: offer.activeOrderId }, isUuid)).toBe(false);
    expect(isValidSecondOrderOfferPayload({ ...offer, stopOrder: [offer.activeOrderId] }, isUuid)).toBe(false);
    expect(isValidSecondOrderOfferPayload({ ...offer, version: '' }, isUuid)).toBe(false);
    expect(isValidSecondOrderOfferPayload({ ...offer, combinedPayout: Number.NaN }, isUuid)).toBe(false);
    expect(isValidSecondOrderOfferPayload({ ...offer, route: null }, isUuid)).toBe(false);
    expect(isValidSecondOrderOfferPayload({ ...offer, deadlines: null }, isUuid)).toBe(false);
  });

  it('compares quoted route, deadlines, and payout against the recomputed offer', () => {
    expect(secondOrderOfferRouteEqual(offer.route, offer.route)).toBe(true);
    expect(secondOrderOfferRouteEqual({ ...offer.route, restaurant: { lat: 0, lng: 0 } }, offer.route)).toBe(false);
    expect(secondOrderOfferDeadlinesEqual(offer, offer)).toBe(true);
    expect(secondOrderOfferQuoteMatches(offer, offer)).toBe(true);
    expect(
      secondOrderOfferQuoteMatches(offer, { ...offer, additionalEarning: offer.additionalEarning + 1 }),
    ).toBe(false);
    expect(
      secondOrderOfferRouteEqual({ ...offer.route, legs: undefined }, offer.route),
    ).toBe(false);
  });
});
