import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => ({
    get: (key: string) => (key === 'x-real-ip' ? '198.51.100.7' : null),
  })),
}));

import * as actions from '@/app/actions/distanceActions';
import * as routes from '@/lib/distanceRoutes';
import { fetchRoutePolyline } from '@/lib/routePolyline';
import { _store } from '@/lib/rateLimit';

const routeResponse = () => ({
  ok: true,
  json: async () => ({
    routes: [{ distanceMeters: 1234, duration: '100s', polyline: { encodedPolyline: 'ENCODED' } }],
  }),
}) as unknown as Response;

describe('route polyline exposure — trip-line after fix', () => {
  beforeEach(() => {
    _store.clear();
    vi.restoreAllMocks();
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    process.env.VERCEL = '1';
  });

  afterEach(() => {
    delete process.env.VERCEL;
  });

  it('is not exported from the public server-action module', () => {
    expect('fetchRoutePolyline' in actions).toBe(false);
  });

  it('exposes only the delivery-fee quote as a public server action', () => {
    expect('quoteDeliveryFee' in actions).toBe(true);
    expect('getGoogleMapsRouteData' in actions).toBe(false);
    expect('getGoogleMapsRouteDataForAddress' in actions).toBe(false);
    expect('getGoogleMapsTripRouteData' in actions).toBe(false);
    expect('getGoogleMapsRouteMatrixData' in actions).toBe(false);
  });

  it('still works as an internal lib function', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(routeResponse());
    await expect(fetchRoutePolyline(24.79, 85.01, 24.8, 85.02)).resolves.toBe('ENCODED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the per-IP throttle on the internal route helper', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(routeResponse());
    await Promise.all(
      Array.from({ length: 65 }, () => routes.getGoogleMapsRouteData(24.79, 85.01, 24.8, 85.02))
    );
    expect(fetchMock).toHaveBeenCalledTimes(60);
  });

  it('caps the internal matrix helper at 625 billed elements', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      ({
        ok: true,
        json: async () => [{ originIndex: 0, destinationIndex: 0, distanceMeters: 1000, duration: '60s' }],
      }) as unknown as Response,
    );
    const points = Array.from({ length: 26 }, (_, i) => ({ lat: 24.8 + i * 0.01, lng: 85.02 }));
    const res = await routes.getGoogleMapsRouteMatrixData(points, points);
    expect(res).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
