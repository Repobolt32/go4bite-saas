import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getCachedTripRoute, setCachedTripRoute, fetchTripRouteCached, fetchLegRouteCached, clearTripRouteCaches, legRouteKey, tripRouteKey } from '@/lib/tripRouteCache';

const trip = { distanceKm: 5, durationSeconds: 600, legs: [{ distanceKm: 5, durationSeconds: 600 }] };

describe('tripRouteCache (F1)', () => {
  let dates: number[] = [];

  beforeEach(() => {
    dates = [];
    vi.spyOn(Date, 'now').mockImplementation(() => dates.length ? dates.shift()! : 1_000_000);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('setCachedTripRoute then getCachedTripRoute returns the trip', () => {
    setCachedTripRoute('k1', trip);
    expect(getCachedTripRoute('k1')).toEqual(trip);
  });

  it('returns null for unknown key', () => {
    expect(getCachedTripRoute('nope')).toBeNull();
  });

  it('expires after 120s TTL', () => {
    setCachedTripRoute('k2', trip);
    dates = [1_000_000 + 120 * 1000 + 1];
    expect(getCachedTripRoute('k2')).toBeNull();
  });

  it('fetchTripRouteCached hits the cache and never calls the caller fn', async () => {
    setCachedTripRoute('k3', trip);
    const call = vi.fn();
    const result = await fetchTripRouteCached('k3', call);
    expect(result).toEqual(trip);
    expect(call).not.toHaveBeenCalled();
  });

  it('fetchTripRouteCached on miss calls fn, caches, and second call skips fn', async () => {
    const call = vi.fn(() => Promise.resolve(trip));
    const first = await fetchTripRouteCached('k4', call);
    expect(first).toEqual(trip);
    expect(call).toHaveBeenCalledTimes(1);
    const second = await fetchTripRouteCached('k4', call);
    expect(second).toEqual(trip);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('clearTripRouteCaches empties both caches (test/ops isolation)', async () => {
    setCachedTripRoute('k6', trip);
    await fetchLegRouteCached('k7', () => Promise.resolve({ distanceKm: 1, durationSeconds: 60 }));
    clearTripRouteCaches();
    expect(getCachedTripRoute('k6')).toBeNull();
    const call = vi.fn(() => Promise.resolve({ distanceKm: 2, durationSeconds: 120 }));
    await fetchLegRouteCached('k7', call);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('does not cache a null result (next call retries)', async () => {
    const call = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(trip);
    expect(await fetchTripRouteCached('k5', call)).toBeNull();
    expect(await fetchTripRouteCached('k5', call)).toEqual(trip);
  });

  it('builds directional keys rounded to 4 decimals', () => {
    expect(legRouteKey({ lat: 24.7974716, lng: 85.0100327 }, { lat: 28.70414, lng: 77.10254 }))
      .toBe('leg:24.7975,85.0100:28.7041,77.1025');
    expect(tripRouteKey(
      { lat: 24.7974716, lng: 85.0100327 },
      { lat: 28.70414, lng: 77.10254 },
      { lat: 28.70411, lng: 77.10251 },
    )).toBe('trip:24.7975,85.0100|28.7041,77.1025|28.7041,77.1025');
  });
});
