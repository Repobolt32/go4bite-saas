import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import LiveRiderMap from '@/components/LiveRiderMap';
import { encodePolyline } from '@/lib/polyline';

const hoisted = vi.hoisted(() => ({ loadGoogleMaps: vi.fn() }));

vi.mock('@/lib/googleMapsLoader', () => ({ loadGoogleMaps: hoisted.loadGoogleMaps }));

interface PolylineOpts {
  path: { lat: number; lng: number }[];
  icons?: unknown[];
  strokeColor?: string;
}

const createdPolylines: PolylineOpts[] = [];
const directionsServiceMock = vi.fn();
const directionsRendererMock = vi.fn();

class FakeMap {
  fitBounds = vi.fn();
}

class FakeMarker {
  setPosition = vi.fn();
  setMap = vi.fn();
}

class FakePolyline {
  setPath = vi.fn();
  setMap = vi.fn();
  constructor(opts: PolylineOpts) {
    createdPolylines.push(opts);
  }
}

beforeEach(() => {
  createdPolylines.length = 0;
  directionsServiceMock.mockClear();
  directionsRendererMock.mockClear();
  hoisted.loadGoogleMaps.mockResolvedValue(undefined);
  (window as unknown as { google: unknown }).google = {
    maps: {
      Map: vi.fn(function () { return new FakeMap(); }),
      Marker: vi.fn(function () { return new FakeMarker(); }),
      Polyline: FakePolyline,
      DirectionsService: vi.fn(function () { directionsServiceMock(); return { route: vi.fn() }; }),
      DirectionsRenderer: vi.fn(function () { directionsRendererMock(); return { setDirections: vi.fn() }; }),
      SymbolPath: { DASHED: 'dashed' },
    },
  };
});

afterEach(() => {
  delete (window as unknown as { google?: unknown }).google;
});

describe('LiveRiderMap road route rendering', () => {
  it('never constructs DirectionsService (zero billable calls)', async () => {
    await act(async () => {
      render(<LiveRiderMap riderLat={24.77} riderLng={85.0} orderLat={24.75} orderLng={85.02} />);
    });
    await vi.waitFor(() => expect(createdPolylines.length).toBeGreaterThan(0));
    expect(directionsServiceMock).not.toHaveBeenCalled();
    expect(directionsRendererMock).not.toHaveBeenCalled();
  });

  it('draws the decoded road polyline (solid, no dash icons) when a route is stored', async () => {
    const routePolyline = encodePolyline([
      { lat: 24.79, lng: 85.01 },
      { lat: 24.795, lng: 85.015 },
      { lat: 24.8, lng: 85.02 },
    ]);

    await act(async () => {
      render(
        <LiveRiderMap
          riderLat={24.79}
          riderLng={85.01}
          orderLat={24.8}
          orderLng={85.02}
          routePolyline={routePolyline}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(createdPolylines.filter((p) => !p.icons)).toHaveLength(1);
    });
    const route = createdPolylines.find((p) => !p.icons);
    expect(route?.path).toHaveLength(3);
    expect(route?.path[1]).toEqual({ lat: 24.795, lng: 85.015 });
    expect(route?.strokeColor).toBe('#F59E0B');
  });

  it('falls back to the straight dashed line when no route is stored', async () => {
    await act(async () => {
      render(
        <LiveRiderMap
          riderLat={24.79}
          riderLng={85.01}
          orderLat={24.8}
          orderLng={85.02}
          routePolyline={null}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(createdPolylines).toHaveLength(1);
    });
    expect(createdPolylines[0].icons).toBeDefined();
    expect(createdPolylines[0].path).toEqual([
      { lat: 24.79, lng: 85.01 },
      { lat: 24.8, lng: 85.02 },
    ]);
  });
});

describe('LiveRiderMap destination-only mode', () => {
  it('creates only the destination marker when no rider fix exists', async () => {
    await act(async () => {
      render(<LiveRiderMap orderLat={24.8} orderLng={85.02} />);
    });
    await vi.waitFor(() => expect(createdPolylines).toHaveLength(0));
    expect((window as unknown as { google: { maps: { Marker: { mock: { calls: unknown[][] } } } } }).google.maps.Marker.mock.calls)
      .toHaveLength(1);
  });

  it('lazily creates the rider marker and line when a fix arrives after mount', async () => {
    const markerCtor = (window as unknown as { google: { maps: { Marker: { mock: { calls: unknown[][] } } } } }).google.maps.Marker;
    const { rerender } = render(<LiveRiderMap orderLat={24.8} orderLng={85.02} />);
    await vi.waitFor(() => expect(markerCtor.mock.calls).toHaveLength(1));

    await act(async () => {
      rerender(<LiveRiderMap riderLat={24.79} riderLng={85.01} orderLat={24.8} orderLng={85.02} />);
    });

    await vi.waitFor(() => expect(markerCtor.mock.calls).toHaveLength(2));
    await vi.waitFor(() => expect(createdPolylines).toHaveLength(1));
    expect(createdPolylines[0].path).toEqual([
      { lat: 24.79, lng: 85.01 },
      { lat: 24.8, lng: 85.02 },
    ]);
  });

  it('re-fits bounds when recenterSignal increments', async () => {
    let mapInstance: FakeMap | null = null;
    const mapCtor = vi.fn(function () {
      mapInstance = new FakeMap();
      return mapInstance;
    });
    (window as unknown as { google: { maps: { Map: unknown } } }).google.maps.Map = mapCtor as unknown as typeof mapCtor;

    const { rerender } = render(<LiveRiderMap orderLat={24.8} orderLng={85.02} />);
    await vi.waitFor(() => expect(mapInstance?.fitBounds).toHaveBeenCalledTimes(1));

    await act(async () => {
      rerender(<LiveRiderMap orderLat={24.8} orderLng={85.02} recenterSignal={1} />);
    });
    await vi.waitFor(() => expect(mapInstance?.fitBounds).toHaveBeenCalledTimes(2));
  });
});

