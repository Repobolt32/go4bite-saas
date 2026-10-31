import { describe, it, expect } from 'vitest';
import {
  ASSUMED_TWO_WHEELER_KMPH,
  BATCH_MAX_SIZE,
  estimateRoadRoute,
  estimateTripRoute,
  findLostBatchPairs,
  haversineKm,
  isDelayBatchable,
  prepRemainingMinutes,
  PROMISE_BUFFER_MIN,
  ROAD_FACTOR_KM,
  suggestStops,
  type BatchableOrder,
  type LatLng,
} from '@/lib/batch';

const RESTO: LatLng = { lat: 24.79, lng: 79.35 };
const NORTH_FAR: LatLng = { lat: 24.81, lng: 79.35 };
const NORTH_NEAR: LatLng = { lat: 24.8, lng: 79.35 };

function makeOrder(overrides: Partial<BatchableOrder> & { id: string }): BatchableOrder {
  return {
    order_status: 'ready',
    rider_id: null,
    batch_id: null,
    lat: null,
    lng: null,
    distance_km: null,
    ...overrides,
  };
}

function makeHeld(
  id: string,
  riderId: string | null,
  stop: LatLng | null,
  status: string | null = 'preparing',
  batchId: string | null = null,
): BatchableOrder {
  return makeOrder({
    id,
    order_status: status,
    rider_id: riderId,
    batch_id: batchId,
    lat: stop?.lat ?? null,
    lng: stop?.lng ?? null,
  });
}

describe('batch — simplified rule tripKm <= distA + distB', () => {
  describe('haversineKm', () => {
    it('returns 0 for identical points', () => {
      expect(haversineKm(RESTO, { ...RESTO })).toBe(0);
    });

    it('measures 1 degree of latitude as ~111.19 km', () => {
      expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 1);
    });
  });

  describe('isDelayBatchable', () => {
    it('allows batched ETA within both buffer and promise', () => {
      // 15 <= solo(10)+10 AND 15 <= promise(30)
      expect(isDelayBatchable(15, 10, 30)).toBe(true);
    });

    it('blocks when delay exceeds the 10-min buffer over solo ETA', () => {
      expect(isDelayBatchable(21, 10, 999)).toBe(false);
    });

    it('blocks when batched ETA misses the promise', () => {
      expect(isDelayBatchable(10, 5, 9)).toBe(false);
    });

    it('allows exact boundary equality on both conditions', () => {
      expect(isDelayBatchable(20, 10, 20)).toBe(true);
    });

    it('fails closed on non-finite inputs', () => {
      expect(isDelayBatchable(NaN, 10, 30)).toBe(false);
      expect(isDelayBatchable(10, Infinity, 30)).toBe(false);
      expect(isDelayBatchable(10, 10, NaN)).toBe(false);
    });

    it('fails closed on negative inputs', () => {
      expect(isDelayBatchable(-1, 10, 30)).toBe(false);
      expect(isDelayBatchable(10, -1, 30)).toBe(false);
    });
  });

  describe('prepRemainingMinutes', () => {
    const NOW = new Date('2026-09-23T00:04:00.000Z');

    it('returns 0 for ready orders regardless of deadline', () => {
      expect(prepRemainingMinutes('2099-01-01T00:00:00.000Z', 'ready', NOW)).toBe(0);
    });

    it('returns remaining minutes for a preparing order', () => {
      // deadline 00:10 minus now 00:04 = 6 min
      expect(prepRemainingMinutes('2026-09-23T00:10:00.000Z', 'preparing', NOW)).toBeCloseTo(6, 6);
    });

    it('clamps expired deadlines to 0', () => {
      expect(prepRemainingMinutes('2026-09-23T00:00:00.000Z', 'preparing', NOW)).toBe(0);
    });

    it('returns 0 for missing or invalid deadlines', () => {
      expect(prepRemainingMinutes(null, 'preparing', NOW)).toBe(0);
      expect(prepRemainingMinutes(undefined, 'preparing', NOW)).toBe(0);
      expect(prepRemainingMinutes('not-a-date', 'preparing', NOW)).toBe(0);
    });
  });

  describe('PROMISE_BUFFER_MIN', () => {
    it('is 10 minutes', () => {
      expect(PROMISE_BUFFER_MIN).toBe(10);
    });
  });

  describe('suggestStops', () => {
    it('puts the nearer order first', () => {
      const far = makeHeld('a', 'rider-1', NORTH_FAR, 'preparing');
      const near = makeHeld('b', 'rider-1', NORTH_NEAR, 'preparing');
      // resto -> near is shorter, so near (b) should be first regardless of arg order
      expect(suggestStops(far, near, RESTO)).toEqual(['b', 'a']);
      expect(suggestStops(near, far, RESTO)).toEqual(['b', 'a']);
    });

    it('keeps orderA first on an exact distance tie', () => {
      const first = makeHeld('a', 'rider-1', NORTH_FAR, 'preparing');
      const second = makeHeld('b', 'rider-1', { ...NORTH_FAR }, 'preparing');
      expect(suggestStops(first, second, RESTO)).toEqual(['a', 'b']);
    });

    it('falls back to [orderA.id, orderB.id] when a stop has no coordinates', () => {
      const withCoords = makeHeld('a', 'rider-1', NORTH_FAR, 'preparing');
      const withoutCoords = makeOrder({ id: 'b', order_status: 'ready', rider_id: 'rider-1' });
      expect(suggestStops(withCoords, withoutCoords, RESTO)).toEqual(['a', 'b']);
      expect(suggestStops(withoutCoords, withCoords, RESTO)).toEqual(['b', 'a']);
    });
  });

  describe('findLostBatchPairs', () => {
    it('groups solo orders by rider and skips batched', () => {
      const a1 = makeHeld('a1', 'rider-1', NORTH_FAR, 'preparing', null);
      const a2 = makeHeld('a2', 'rider-1', NORTH_NEAR, 'ready', null);
      const batched = makeHeld('a3', 'rider-1', NORTH_FAR, 'ready', 'batch-1');
      const otherRider = makeHeld('b1', 'rider-2', NORTH_FAR, 'preparing', null);
      const otherRider2 = makeHeld('b2', 'rider-2', NORTH_NEAR, 'ready', null);

      const pairs = findLostBatchPairs([a1, a2, batched, otherRider, otherRider2]);

      // rider-1: one pair (a1,a2) — batched excluded
      // rider-2: one pair (b1,b2)
      expect(pairs).toHaveLength(2);
      const rider1Pairs = pairs.filter((p) => p.riderId === 'rider-1');
      const rider2Pairs = pairs.filter((p) => p.riderId === 'rider-2');
      expect(rider1Pairs).toHaveLength(1);
      expect(rider1Pairs[0].orderA.id).toBe('a1');
      expect(rider1Pairs[0].orderB.id).toBe('a2');
      expect(rider2Pairs).toHaveLength(1);
      expect(rider2Pairs[0].orderA.id).toBe('b1');
      expect(rider2Pairs[0].orderB.id).toBe('b2');
    });

    it('skips orders without rider_id, without lat/lng, or with non-held status', () => {
      const noRider = makeHeld('x1', null, NORTH_FAR, 'preparing', null);
      const noCoords = makeOrder({ id: 'x2', order_status: 'ready', rider_id: 'rider-1' });
      const outForDelivery = makeHeld('x3', 'rider-1', NORTH_FAR, 'out_for_delivery', null);
      const delivered = makeHeld('x4', 'rider-1', NORTH_FAR, 'delivered', null);
      const solo1 = makeHeld('a1', 'rider-1', NORTH_FAR, 'preparing', null);
      // Only solo1 qualifies; no pair can be formed
      expect(findLostBatchPairs([noRider, noCoords, outForDelivery, delivered, solo1])).toHaveLength(0);
    });

    it('returns all unique pair combinations per rider (n choose 2)', () => {
      const o1 = makeHeld('o1', 'rider-1', NORTH_FAR, 'preparing', null);
      const o2 = makeHeld('o2', 'rider-1', NORTH_NEAR, 'ready', null);
      const o3 = makeHeld('o3', 'rider-1', { lat: 24.805, lng: 79.35 }, 'ready', null);
      const pairs = findLostBatchPairs([o1, o2, o3]);
      expect(pairs).toHaveLength(3); // 3 choose 2
      const ids = pairs.map((p) => [p.orderA.id, p.orderB.id].sort().join('+')).sort();
      expect(ids).toEqual(['o1+o2', 'o1+o3', 'o2+o3'].sort());
    });

    it('does not pair orders across different riders', () => {
      const a = makeHeld('a1', 'rider-1', NORTH_FAR, 'preparing', null);
      const b = makeHeld('b1', 'rider-2', NORTH_NEAR, 'preparing', null);
      expect(findLostBatchPairs([a, b])).toHaveLength(0);
    });

    it('returns empty array when no rider has at least two qualifying orders', () => {
      const solo = makeHeld('solo', 'rider-1', NORTH_FAR, 'ready', null);
      expect(findLostBatchPairs([solo])).toHaveLength(0);
      expect(findLostBatchPairs([])).toHaveLength(0);
    });

    it('accepts only preparing and ready statuses (both allowed)', () => {
      const prep = makeHeld('p1', 'rider-1', NORTH_FAR, 'preparing', null);
      const ready = makeHeld('r1', 'rider-1', NORTH_NEAR, 'ready', null);
      expect(findLostBatchPairs([prep, ready])).toHaveLength(1);
    });
  });

  describe('BATCH_MAX_SIZE', () => {
    it('caps MVP batches at 2 stops', () => {
      expect(BATCH_MAX_SIZE).toBe(2);
    });
  });

  describe('road/trip estimators (BUG-060 accept-time fallback)', () => {
    it('estimateRoadRoute scales haversine by ROAD_FACTOR_KM and derives duration at 22 km/h', () => {
      const km = haversineKm(RESTO, NORTH_FAR);
      const est = estimateRoadRoute(RESTO, NORTH_FAR);
      expect(est.distanceKm).toBeCloseTo(km * ROAD_FACTOR_KM, 6);
      expect(est.durationSeconds).toBeCloseTo(((km * ROAD_FACTOR_KM) / ASSUMED_TWO_WHEELER_KMPH) * 3600, 6);
    });

    it('estimateRoadRoute fails closed to 0 on invalid or identical input', () => {
      expect(estimateRoadRoute(RESTO, { lat: NaN, lng: 79.35 }).distanceKm).toBe(0);
      expect(estimateRoadRoute(RESTO, { lat: NaN, lng: 79.35 }).durationSeconds).toBe(0);
      expect(estimateRoadRoute(RESTO, { ...RESTO }).distanceKm).toBe(0);
      expect(estimateRoadRoute(RESTO, { ...RESTO }).durationSeconds).toBe(0);
    });

    it('estimateTripRoute adds the resto→first and first→second road legs', () => {
      const est = estimateTripRoute(RESTO, NORTH_NEAR, NORTH_FAR);
      expect(est.distanceKm).toBeCloseTo(
        estimateRoadRoute(RESTO, NORTH_NEAR).distanceKm +
          estimateRoadRoute(NORTH_NEAR, NORTH_FAR).distanceKm,
        6,
      );
      expect(est.durationSeconds).toBeCloseTo(
        estimateRoadRoute(RESTO, NORTH_NEAR).durationSeconds +
          estimateRoadRoute(NORTH_NEAR, NORTH_FAR).durationSeconds,
        6,
      );
    });

    it('estimateTripRoute fails closed to 0 on invalid input', () => {
      expect(estimateTripRoute(RESTO, { lat: Infinity, lng: 0 }, NORTH_FAR).distanceKm).toBe(0);
      expect(estimateTripRoute(RESTO, { lat: Infinity, lng: 0 }, NORTH_FAR).durationSeconds).toBe(0);
    });
  });
});
