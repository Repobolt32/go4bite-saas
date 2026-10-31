import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  resolveBatchGate, makeCachedMatrixFetch, clearBatchMatrixCaches,
  type GatePair, type MatrixFetch, type MatrixResult, type MatrixPoint,
} from '@/lib/batchMatrix';
import { clearTripRouteCaches, matrixLegKey, setCachedLegRoute } from '@/lib/tripRouteCache';

const RESTO: MatrixPoint = { lat: 24.79, lng: 79.35 };
const NEAR_A = { lat: 24.8, lng: 79.35 };        // ~1.1km N of resto
const NEAR_B = { lat: 24.805, lng: 79.35 };      // ~1.7km N, same direction
const FAR_OPPOSITE = { lat: 24.6, lng: 79.35 };  // ~21km S — opposite direction
const in30min = new Date(Date.now() + 30 * 60 * 1000).toISOString();

function pair(idA: string, a: MatrixPoint, idB: string, b: MatrixPoint): GatePair {
  return {
    key: `${idA}:${idB}`,
    orderA: { id: idA, lat: a.lat, lng: a.lng, distance_km: null, duration_seconds: null, prep_deadline: in30min, order_status: 'ready' },
    orderB: { id: idB, lat: b.lat, lng: b.lng, distance_km: null, duration_seconds: null, prep_deadline: in30min, order_status: 'ready' },
  };
}

const realFetchSpy: MatrixFetch = async (origins, destinations) => {
  const m: MatrixResult = new Map();
  for (const o of origins) {
    for (const d of destinations) {
      m.set(matrixLegKey(o, d), { distanceKm: 3.5, durationSeconds: Math.round(3.5 / 22 * 3600) });
    }
  }
  return m;
};

beforeEach(() => {
  clearBatchMatrixCaches();
  clearTripRouteCaches();
});
afterEach(() => { vi.useRealTimers(); });

describe('resolveBatchGate (BUG-061 Option A)', () => {
  it('makes 0 HTTP calls when the pre-filter kills every pair', async () => {
    const spy = vi.fn(realFetchSpy);
    const verdicts = await resolveBatchGate('t', RESTO, [pair('a', NEAR_B, 'b', FAR_OPPOSITE)], spy, { includeFirstPrep: true });
    expect(spy).not.toHaveBeenCalled();
    expect(verdicts.size).toBe(0);
  });

  it('issues exactly 1 matrix call for surviving pairs and returns verdicts', async () => {
    const spy = vi.fn(realFetchSpy);
    const verdicts = await resolveBatchGate('t', RESTO, [
      pair('a', NEAR_A, 'b', NEAR_B),
      pair('c', NEAR_B, 'd', NEAR_A),
    ], spy, { includeFirstPrep: true });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(verdicts.size).toBe(2);
    for (const v of verdicts.values()) {
      expect(v.feasible).toBe(true);
      expect(v.tripKm).toBeCloseTo(7, 0); // two mocked legs of 3.5km
    }
  });

  it('falls back to haversine verdicts when the matrix fetch fails', async () => {
    const verdicts = await resolveBatchGate('t', RESTO, [pair('a', NEAR_A, 'b', NEAR_B)],
      async () => null, { includeFirstPrep: true });
    expect(verdicts.size).toBe(1);
    expect(verdicts.values().next().value?.feasible).toBe(true);
  });

  it('20-pair burst within 60s -> <=1 matrix call total (debounce)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-11T12:00:00Z'));
    const spy = vi.fn(realFetchSpy);
    const many = Array.from({ length: 20 }, (_, i) => pair(`a${i}`, NEAR_A, `b${i}`, NEAR_B));
    await resolveBatchGate('t', RESTO, many, spy, { includeFirstPrep: true });
    expect(spy).toHaveBeenCalledTimes(1);
    // burst: state keeps changing, polls keep coming — all serve the snapshot
    for (let i = 0; i < 20; i++) {
      vi.setSystemTime(new Date(Date.now() + 3000));
      await resolveBatchGate('t', RESTO, many, spy, { includeFirstPrep: true });
    }
    expect(spy).toHaveBeenCalledTimes(1);
    // after the 60s window opens, exactly one recompute
    vi.setSystemTime(new Date(Date.now() + 61000));
    await resolveBatchGate('t', RESTO, many, spy, { includeFirstPrep: true });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('unchanged state within max TTL -> 0 additional calls', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-11T12:00:00Z'));
    const spy = vi.fn(realFetchSpy);
    const pairs = [pair('a', NEAR_A, 'b', NEAR_B)];
    await resolveBatchGate('t', RESTO, pairs, spy, { includeFirstPrep: true });
    vi.setSystemTime(new Date(Date.now() + 15000));
    await resolveBatchGate('t', RESTO, pairs, spy, { includeFirstPrep: true });
    vi.setSystemTime(new Date(Date.now() + 15000));
    await resolveBatchGate('t', RESTO, pairs, spy, { includeFirstPrep: true });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('changed stamp within 60s -> recompute immediately (fresh verdicts)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-11T12:00:00Z'));
    const spy = vi.fn(realFetchSpy);
    const first = await resolveBatchGate('t', RESTO, [pair('a', NEAR_A, 'b', NEAR_B)], spy, { includeFirstPrep: true });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(first.size).toBe(1);
    // 5s later the pair set changed (new order appeared) — the cached
    // snapshot must not be served; verdicts must reflect the new state.
    vi.setSystemTime(new Date(Date.now() + 5000));
    const verdicts = await resolveBatchGate('t', RESTO, [
      pair('a', NEAR_A, 'b', NEAR_B),
      pair('c', NEAR_B, 'd', NEAR_A),
    ], spy, { includeFirstPrep: true });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(verdicts.size).toBe(2);
  });
});

describe('makeCachedMatrixFetch (BUG-061 leg-cache reuse)', () => {
  it('serves cached elements without HTTP and fetches only misses in one call', async () => {
    setCachedLegRoute(matrixLegKey(RESTO, NEAR_A), { distanceKm: 1.4, durationSeconds: 300 });
    const spy = vi.fn(realFetchSpy);
    const cached = makeCachedMatrixFetch(spy);
    const result = await cached([RESTO, NEAR_A], [NEAR_A, NEAR_B]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result?.get(matrixLegKey(RESTO, NEAR_A))).toMatchObject({ distanceKm: 1.4 });
    expect(result?.get(matrixLegKey(RESTO, NEAR_B))).toMatchObject({ distanceKm: 3.5 });
  });

  it('full cache hit -> 0 HTTP calls', async () => {
    setCachedLegRoute(matrixLegKey(RESTO, NEAR_A), { distanceKm: 1.4, durationSeconds: 300 });
    setCachedLegRoute(matrixLegKey(RESTO, NEAR_B), { distanceKm: 2.1, durationSeconds: 420 });
    const spy = vi.fn(realFetchSpy);
    const cached = makeCachedMatrixFetch(spy);
    await cached([RESTO], [NEAR_A, NEAR_B]);
    expect(spy).not.toHaveBeenCalled();
  });
});
