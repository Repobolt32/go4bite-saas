import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.9' }),
}));
const rateLimitState = vi.hoisted(() => ({ allow: true, deny: [] as string[] }));
vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn((key: string) => ({
    allowed: rateLimitState.allow && !rateLimitState.deny.includes(key),
    remaining: 59,
  })),
}));
// Coordinates now resolve DB-first (T-8); keep these tests focused on the
// distance/fee path by pinning the resolved origin to the env coords.
vi.mock('@/lib/restoLocation', () => ({
  getRestoCoordinatesFromDb: vi.fn(async () => ({
    lat: Number(process.env.NEXT_PUBLIC_RESTO_LAT),
    lng: Number(process.env.NEXT_PUBLIC_RESTO_LNG),
  })),
  getCachedRestoCoordinatesFromDb: vi.fn(async () => ({
    lat: Number(process.env.NEXT_PUBLIC_RESTO_LAT),
    lng: Number(process.env.NEXT_PUBLIC_RESTO_LNG),
  })),
}));
vi.mock('@/lib/deliveryFeeConfig', () => ({
  getDeliveryFeeConfig: vi.fn(async () => ({
    upTo2Km: 30, upTo3Km: 35, upTo5Km: 45, after5Base: 15, after5PerKm: 7,
  })),
  getCachedDeliveryFeeConfig: vi.fn(async () => ({
    upTo2Km: 30, upTo3Km: 35, upTo5Km: 45, after5Base: 15, after5PerKm: 7,
  })),
  getCachedMaxDeliveryRadiusKm: vi.fn(async () => null),
}));

let fetchMock: ReturnType<typeof vi.fn>;
import { getCachedDeliveryFeeConfig, getCachedMaxDeliveryRadiusKm } from '@/lib/deliveryFeeConfig';
import { quoteDeliveryFee } from '@/app/actions/distanceActions';
import { clearTripRouteCaches } from '@/lib/tripRouteCache';

// Real slab math is exercised (no pricing mock):
// calculateDeliveryFee(5.53) = 15 + ceil(5.53)*7 = 57; 0.01 km -> 30.
describe('quoteDeliveryFee (read-only distance+fee preview)', () => {
  beforeEach(() => {
    rateLimitState.allow = true;
    rateLimitState.deny = [];
    clearTripRouteCaches();
    process.env.NEXT_PUBLIC_RESTO_LAT = '24.797471691999753';
    process.env.NEXT_PUBLIC_RESTO_LNG = '85.0100327655486';
    process.env.GOOGLE_MAPS_API_KEY = 'mock-google-maps-api-key';
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ routes: [{ distanceMeters: 5530, duration: '300s' }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('returns the server road distance and the slab fee (VC-4 happy path)', async () => {
    const res = await quoteDeliveryFee(28.7041, 77.1025);
    expect(res).toEqual({ success: true, data: { distanceKm: 5.53, deliveryFee: 57 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('near-restaurant pin uses the proximity override (0.01 km -> lowest slab)', async () => {
    const res = await quoteDeliveryFee(24.79747, 85.01003);
    expect(res).toEqual({ success: true, data: { distanceKm: 0.01, deliveryFee: 30 } });
    expect(fetchMock).not.toHaveBeenCalled(); // proximity shortcut, no billable call
  });

  it('caches the leg so repeated identical quotes within TTL hit Google once', async () => {
    const first = await quoteDeliveryFee(28.7041, 77.1025);
    const second = await quoteDeliveryFee(28.7041, 77.1025);

    expect(first).toEqual({ success: true, data: { distanceKm: 5.53, deliveryFee: 57 } });
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shares the cache across coords that round to the same 4 decimals', async () => {
    await quoteDeliveryFee(28.70411, 77.10251);
    await quoteDeliveryFee(28.70414, 77.10254);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('absorbs coordinate jitter within the ~110 m quote grid', async () => {
    await quoteDeliveryFee(28.7041, 77.1021);
    await quoteDeliveryFee(28.7043, 77.1023);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a quote cached for 10 minutes, then refetches', async () => {
    vi.useFakeTimers();
    try {
      await quoteDeliveryFee(28.7041, 77.1025);
      vi.advanceTimersByTime(9 * 60 * 1000);
      await quoteDeliveryFee(28.7041, 77.1025);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2 * 60 * 1000);
      await quoteDeliveryFee(28.7041, 77.1025);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('custom fee config threads through the quote (5.53 km -> 74, not default 57)', async () => {
    vi.mocked(getCachedDeliveryFeeConfig).mockResolvedValueOnce({
      upTo2Km: 40, upTo3Km: 50, upTo5Km: 60, after5Base: 20, after5PerKm: 9,
    });
    const res = await quoteDeliveryFee(28.7041, 77.1025);
    expect(res).toEqual({ success: true, data: { distanceKm: 5.53, deliveryFee: 74 } });
  });

  it('rejects invalid coordinates before any route call', async () => {
    const res = await quoteDeliveryFee(Number.NaN, 77.2);
    expect(res).toEqual({ success: false, error: 'Invalid coordinates provided' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a pin outside the delivery radius without billing Google', async () => {
    vi.mocked(getCachedMaxDeliveryRadiusKm).mockResolvedValueOnce(3);
    const res = await quoteDeliveryFee(28.7041, 77.1025);
    expect(res).toEqual({ success: false, error: 'outside_delivery_area' });
    expect(getCachedDeliveryFeeConfig).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an exhausted per-IP quote budget before any billable work', async () => {
    rateLimitState.deny = ['quote_fee_ip_untrusted'];
    const res = await quoteDeliveryFee(28.7041, 77.1025);
    expect(res).toEqual({ success: false, error: 'rate_limited' });
    expect(getCachedDeliveryFeeConfig).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an exhausted per-instance quote budget even when the IP rotates', async () => {
    rateLimitState.deny = ['quote_fee_global'];
    const res = await quoteDeliveryFee(28.7041, 77.1025);
    expect(res).toEqual({ success: false, error: 'rate_limited' });
    expect(getCachedDeliveryFeeConfig).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports route_unavailable when Google rate-limits instead of throwing', async () => {
    rateLimitState.deny = ['gmaps_route_untrusted'];
    const res = await quoteDeliveryFee(28.7041, 77.1025);
    expect(res).toEqual({ success: false, error: 'route_unavailable' });
  });

  it('never writes to the database (surface check)', async () => {
    const res = await quoteDeliveryFee(28.7041, 77.1025);
    expect(res.success).toBe(true);
    // distanceActions.ts contains no supabase import — assert the source of truth:
    const src = await import('node:fs/promises');
    const code = await src.readFile('src/app/actions/distanceActions.ts', 'utf8');
    expect(code.includes('supabase')).toBe(false);
  });
});
