import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getGoogleMapsRouteMatrixData } from '@/app/actions/distanceActions';
import { matrixLegKey } from '@/lib/tripRouteCache';
import type { LatLng } from '@/lib/batch';

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

const ORIGINS: LatLng[] = [
  { lat: 24.79, lng: 79.35 },
  { lat: 24.8, lng: 79.35 },
];
const DESTS: LatLng[] = [
  { lat: 24.81, lng: 79.36 },
  { lat: 24.82, lng: 79.37 },
];

function matrixResponseJson(): string {
  const elements = [];
  for (let oi = 0; oi < 2; oi++) {
    for (let di = 0; di < 2; di++) {
      elements.push({ originIndex: oi, destinationIndex: di, distanceMeters: 3500, duration: '700s', status: {} });
    }
  }
  return JSON.stringify({ elements });
}

describe('getGoogleMapsRouteMatrixData (BUG-061)', () => {
  beforeEach(() => {
    process.env.GOOGLE_MAPS_API_KEY = 'test-key';
  });
  afterEach(() => {
    delete process.env.GOOGLE_MAPS_API_KEY;
    vi.unstubAllGlobals();
  });

  it('POSTs one computeRouteMatrix call and parses the element grid', async () => {
    const fetchMock = vi.fn(async () => new Response(matrixResponseJson(), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await getGoogleMapsRouteMatrixData(ORIGINS, DESTS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('distanceMatrix/v2:computeRouteMatrix');
    expect(result).not.toBeNull();
    expect(result!.size).toBe(4);
    expect(result!.get(matrixLegKey(ORIGINS[0], DESTS[0]))).toEqual({ distanceKm: 3.5, durationSeconds: 700 });
  });

  it('also parses a bare JSON-array response body', async () => {
    const envelope = JSON.parse(matrixResponseJson());
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(envelope.elements), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await getGoogleMapsRouteMatrixData(ORIGINS, DESTS);
    expect(result!.size).toBe(4);
  });

  it('refuses requests above the 625-element cap without any HTTP', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const big = Array.from({ length: 26 }, (_, i) => ({ lat: 24 + i / 100, lng: 79.35 }));
    const result = await getGoogleMapsRouteMatrixData(big, big);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it('returns null (does not throw) on HTTP 500', async () => {
    const fetchMock = vi.fn(async () => new Response('err', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await getGoogleMapsRouteMatrixData(ORIGINS, DESTS);
    expect(result).toBeNull();
  });
});
