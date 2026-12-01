import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockHeaders: vi.fn(),
  mockRateLimit: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: mocks.mockHeaders,
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: mocks.mockRateLimit,
}));

vi.stubGlobal('fetch', vi.fn());

import {
  getGoogleMapsRouteData,
  getGoogleMapsTripRouteData,
  getGoogleMapsRouteMatrixData,
} from '@/app/actions/distanceActions';
import { fetchRoutePolyline } from '@/lib/routePolyline';

describe('distanceActions', () => {
  let originalApiKey: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    originalApiKey = process.env.GOOGLE_MAPS_API_KEY;
    mocks.mockHeaders.mockResolvedValue({
      get: (name: string) => (name === 'x-real-ip' ? '203.0.113.9' : null),
    });
    mocks.mockRateLimit.mockReturnValue({ allowed: true, remaining: 59 });
  });

  afterEach(() => {
    if (originalApiKey !== undefined) {
      process.env.GOOGLE_MAPS_API_KEY = originalApiKey;
    } else {
      delete process.env.GOOGLE_MAPS_API_KEY;
    }
  });

  it('should return null when API key is missing', async () => {
    delete process.env.GOOGLE_MAPS_API_KEY;
    const result = await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);
    expect(result).toBeNull();
  });

  it('BUG-002: rate-limits getGoogleMapsRouteData per trusted IP and skips the billable call', async () => {
    process.env.VERCEL = '1';
    try {
      process.env.GOOGLE_MAPS_API_KEY = 'test-key';
      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);
      mocks.mockRateLimit.mockReturnValueOnce({ allowed: false, remaining: 0 });

      const result = await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);

      expect(result).toBeNull();
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mocks.mockRateLimit).toHaveBeenCalledWith('gmaps_route_203.0.113.9', 60);
    } finally {
      delete process.env.VERCEL;
    }
  });

  it('BUG-040: global backstop blocks the billable call when the shared bucket is exhausted', async () => {
    process.env.VERCEL = '1';
    try {
      process.env.GOOGLE_MAPS_API_KEY = 'test-key';
      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);
      mocks.mockRateLimit
        .mockReturnValueOnce({ allowed: true, remaining: 59 })
        .mockReturnValueOnce({ allowed: false, remaining: 0 });

      const result = await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);

      expect(result).toBeNull();
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mocks.mockRateLimit).toHaveBeenCalledWith('gmaps_route_global', 240);
    } finally {
      delete process.env.VERCEL;
    }
  });

  it('BUG-002: rate-limits getGoogleMapsTripRouteData per trusted IP and skips the billable call', async () => {
    process.env.VERCEL = '1';
    try {
      process.env.GOOGLE_MAPS_API_KEY = 'test-key';
      const mockFetch = vi.fn();
      vi.stubGlobal('fetch', mockFetch);
      mocks.mockRateLimit.mockReturnValueOnce({ allowed: false, remaining: 0 });

      const result = await getGoogleMapsTripRouteData(24.79, 85.01, 24.8, 85.02, 24.81, 85.03);

      expect(result).toBeNull();
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mocks.mockRateLimit).toHaveBeenCalledWith('gmaps_trip_203.0.113.9', 30);
    } finally {
      delete process.env.VERCEL;
    }
  });

  it('BUG-002: uses distinct rate-limit buckets for route and trip lookups', async () => {
    process.env.VERCEL = '1';
    try {
      process.env.GOOGLE_MAPS_API_KEY = 'test-key';
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        json: () => Promise.resolve({
          routes: [{ distanceMeters: 2500, duration: '180s' }],
        }),
      }));

      await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);
      await getGoogleMapsTripRouteData(24.79, 85.01, 24.8, 85.02, 24.81, 85.03);

      expect(mocks.mockRateLimit).toHaveBeenCalledWith('gmaps_route_203.0.113.9', 60);
      expect(mocks.mockRateLimit).toHaveBeenCalledWith('gmaps_trip_203.0.113.9', 30);
    } finally {
      delete process.env.VERCEL;
    }
  });

  it('should parse valid route response', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    const mockFetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({
        routes: [
          { distanceMeters: 2500, duration: '180s' },
          { distanceMeters: 3200, duration: '300s' },
        ],
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);

    expect(result).not.toBeNull();
    expect(result!.distanceKm).toBe(2.5);
    expect(result!.durationSeconds).toBe(180);
  });

  it('should choose shortest route when multiple exist', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    const mockFetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({
        routes: [
          { distanceMeters: 5000, duration: '600s' },
          { distanceMeters: 1200, duration: '200s' },
          { distanceMeters: 3500, duration: '450s' },
        ],
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);

    expect(result).not.toBeNull();
    expect(result!.distanceKm).toBe(1.2);
    expect(result!.durationSeconds).toBe(200);
  });

  it('should return null when routes array is empty', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    const mockFetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({ routes: [] }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);

    expect(result).toBeNull();
  });

  it('should return null when response has no routes', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    const mockFetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({}),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);

    expect(result).toBeNull();
  });

  it('should filter out routes with missing distanceMeters', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    const mockFetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({
        routes: [
          { duration: '180s' },
          { distanceMeters: 2500, duration: '300s' },
        ],
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);

    expect(result).not.toBeNull();
    expect(result!.distanceKm).toBe(2.5);
  });

  it('should return null on fetch failure', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    const mockFetch = vi.fn().mockRejectedValue(new Error('Network failure'));
    vi.stubGlobal('fetch', mockFetch);

    const result = await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);

    expect(result).toBeNull();
  });

  it('should handle missing duration field gracefully', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    const mockFetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({
        routes: [
          { distanceMeters: 2500, duration: 'invalid' },
        ],
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await getGoogleMapsRouteData(24.79, 85.01, 24.80, 85.02);

    expect(result).not.toBeNull();
    expect(result!.distanceKm).toBe(2.5);
    expect(result!.durationSeconds).toBe(0);
  });

  it('requests the polyline in the field mask and returns it (single-call route reuse)', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    const mockFetch = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({
        routes: [{ distanceMeters: 2500, duration: '180s', polyline: { encodedPolyline: 'enc_route' } }],
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await getGoogleMapsRouteData(24.79, 85.01, 24.8, 85.02);

    const [, init] = mockFetch.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(init.headers['X-Goog-FieldMask']).toBe(
      'routes.distanceMeters,routes.duration,routes.routeLabels,routes.polyline.encodedPolyline'
    );
    expect(result).toEqual({ distanceKm: 2.5, durationSeconds: 180, polyline: 'enc_route' });
  });

  it('proximity override returns polyline: null so the trip-start fallback still owns short hops', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const result = await getGoogleMapsRouteData(24.79, 85.01, 24.79, 85.01);

    expect(mockFetch).not.toHaveBeenCalled();
    expect(result).toEqual({ distanceKm: 0.01, durationSeconds: 60, polyline: null });
  });

  describe('getGoogleMapsTripRouteData', () => {
    it('should return null when API key is missing', async () => {
      delete process.env.GOOGLE_MAPS_API_KEY;
      const result = await getGoogleMapsTripRouteData(24.79, 85.01, 24.80, 85.02, 24.81, 85.03);
      expect(result).toBeNull();
    });

    it('should send the first stop as an intermediate waypoint and parse legs', async () => {
      process.env.GOOGLE_MAPS_API_KEY = 'test-key';
      const mockFetch = vi.fn().mockResolvedValue({
        json: () => Promise.resolve({
          routes: [
            {
              distanceMeters: 3200,
              duration: '600s',
              legs: [
                { distanceMeters: 1500, duration: '300s' },
                { distanceMeters: 1700, duration: '300s' },
              ],
            },
          ],
        }),
      });
      vi.stubGlobal('fetch', mockFetch);

      const result = await getGoogleMapsTripRouteData(24.79, 85.01, 24.80, 85.02, 24.81, 85.03);

      expect(mockFetch).toHaveBeenCalledOnce();
      const [, init] = mockFetch.mock.calls[0] as [string, { body: string }];
      const body = JSON.parse(init.body) as {
        intermediates: { vehicleStopover: boolean; location: { latLng: { latitude: number; longitude: number } } }[];
      };
      expect(body.intermediates).toHaveLength(1);
      expect(body.intermediates[0].vehicleStopover).toBe(true);
      expect(body.intermediates[0].location.latLng.latitude).toBe(24.80);
      expect(body.intermediates[0].location.latLng.longitude).toBe(85.02);

      expect(result).not.toBeNull();
      expect(result!.distanceKm).toBe(3.2);
      expect(result!.durationSeconds).toBe(600);
      expect(result!.legs).toHaveLength(2);
      expect(result!.legs[0]).toEqual({ distanceKm: 1.5, durationSeconds: 300 });
      expect(result!.legs[1]).toEqual({ distanceKm: 1.7, durationSeconds: 300 });
    });

    it('should fall back to a single leg when the response has no legs', async () => {
      process.env.GOOGLE_MAPS_API_KEY = 'test-key';
      const mockFetch = vi.fn().mockResolvedValue({
        json: () => Promise.resolve({
          routes: [{ distanceMeters: 2500, duration: '180s' }],
        }),
      });
      vi.stubGlobal('fetch', mockFetch);

      const result = await getGoogleMapsTripRouteData(24.79, 85.01, 24.80, 85.02, 24.81, 85.03);

      expect(result).not.toBeNull();
      expect(result!.distanceKm).toBe(2.5);
      expect(result!.legs).toEqual([{ distanceKm: 2.5, durationSeconds: 180 }]);
    });

    it('should choose the shortest route when multiple exist', async () => {
      process.env.GOOGLE_MAPS_API_KEY = 'test-key';
      const mockFetch = vi.fn().mockResolvedValue({
        json: () => Promise.resolve({
          routes: [
            { distanceMeters: 5000, duration: '600s' },
            { distanceMeters: 1200, duration: '200s' },
          ],
        }),
      });
      vi.stubGlobal('fetch', mockFetch);

      const result = await getGoogleMapsTripRouteData(24.79, 85.01, 24.80, 85.02, 24.81, 85.03);

      expect(result).not.toBeNull();
      expect(result!.distanceKm).toBe(1.2);
    });

    it('should return null when routes array is empty', async () => {
      process.env.GOOGLE_MAPS_API_KEY = 'test-key';
      const mockFetch = vi.fn().mockResolvedValue({
        json: () => Promise.resolve({ routes: [] }),
      });
      vi.stubGlobal('fetch', mockFetch);

      const result = await getGoogleMapsTripRouteData(24.79, 85.01, 24.80, 85.02, 24.81, 85.03);

      expect(result).toBeNull();
    });

    it('should return null on fetch failure', async () => {
      process.env.GOOGLE_MAPS_API_KEY = 'test-key';
      const mockFetch = vi.fn().mockRejectedValue(new Error('Network failure'));
      vi.stubGlobal('fetch', mockFetch);

      const result = await getGoogleMapsTripRouteData(24.79, 85.01, 24.8, 85.02, 24.81, 85.03);

      expect(result).toBeNull();
    });
  });

  describe('A4b — travelMode: DRIVE in every route variant (Essentials SKU)', () => {
    beforeEach(() => {
      process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    });

    it('getGoogleMapsRouteData sends travelMode: DRIVE', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ routes: [{ distanceMeters: 2500, duration: '180s' }] }),
      });
      vi.stubGlobal('fetch', mockFetch);
      await getGoogleMapsRouteData(24.79, 85.01, 24.8, 85.02);
      const [, init] = mockFetch.mock.calls[0] as [string, { body: string }];
      expect(JSON.parse(init.body).travelMode).toBe('DRIVE');
    });

    it('getGoogleMapsTripRouteData sends travelMode: DRIVE', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            routes: [
              {
                distanceMeters: 3000,
                duration: '400s',
                legs: [
                  { distanceMeters: 1500, duration: '200s' },
                  { distanceMeters: 1500, duration: '200s' },
                ],
              },
            ],
          }),
      });
      vi.stubGlobal('fetch', mockFetch);
      await getGoogleMapsTripRouteData(24.79, 85.01, 24.8, 85.02, 24.81, 85.03);
      const [, init] = mockFetch.mock.calls[0] as [string, { body: string }];
      expect(JSON.parse(init.body).travelMode).toBe('DRIVE');
    });

    it('getGoogleMapsRouteMatrixData sends travelMode: DRIVE', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve([
            { originIndex: 0, destinationIndex: 0, distanceMeters: 1200, duration: '150s' },
          ]),
      });
      vi.stubGlobal('fetch', mockFetch);
      await getGoogleMapsRouteMatrixData(
        [{ lat: 24.79, lng: 85.01 }],
        [{ lat: 24.8, lng: 85.02 }]
      );
      const [, init] = mockFetch.mock.calls[0] as [string, { body: string }];
      expect(JSON.parse(init.body).travelMode).toBe('DRIVE');
    });
  });
});

describe('fetchRoutePolyline', () => {
  it('returns the encoded polyline of the shortest route', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          routes: [
            { distanceMeters: 1200, duration: '300s', polyline: { encodedPolyline: 'encoded_route' } },
          ],
        }),
      }),
    );

    const result = await fetchRoutePolyline(24.79, 85.01, 24.8, 85.02);

    expect(result).toBe('encoded_route');
    vi.unstubAllGlobals();
  });

  it('returns null when the API key is missing', async () => {
    delete process.env.GOOGLE_MAPS_API_KEY;
    vi.stubGlobal('fetch', vi.fn());

    await expect(fetchRoutePolyline(24.79, 85.01, 24.8, 85.02)).resolves.toBeNull();
    vi.unstubAllGlobals();
  });

  it('returns null when no route is returned', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ routes: [] }) }));

    await expect(fetchRoutePolyline(24.79, 85.01, 24.8, 85.02)).resolves.toBeNull();
    vi.unstubAllGlobals();
  });
});
