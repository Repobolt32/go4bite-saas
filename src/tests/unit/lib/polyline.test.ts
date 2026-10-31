import { describe, it, expect } from 'vitest';
import { decodePolyline, encodePolyline, remainingRouteKm, remainingEtaMinutes } from '@/lib/polyline';

describe('decodePolyline', () => {
  it('decodes the reference polyline from the Google docs example', () => {
    const points = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    expect(points).toHaveLength(3);
    expect(points[0].lat).toBeCloseTo(38.5, 5);
    expect(points[0].lng).toBeCloseTo(-120.2, 5);
    expect(points[1].lat).toBeCloseTo(40.7, 5);
    expect(points[1].lng).toBeCloseTo(-120.95, 5);
    expect(points[2].lat).toBeCloseTo(43.252, 5);
    expect(points[2].lng).toBeCloseTo(-126.453, 5);
  });
});

describe('encodePolyline', () => {
  it('round-trips through decode', () => {
    const points = [
      { lat: 24.79123, lng: 85.01123 },
      { lat: 24.795, lng: 85.015 },
      { lat: 24.8, lng: 85.02 },
    ];
    const decoded = decodePolyline(encodePolyline(points));
    expect(decoded).toHaveLength(3);
    for (let i = 0; i < points.length; i++) {
      expect(decoded[i].lat).toBeCloseTo(points[i].lat, 5);
      expect(decoded[i].lng).toBeCloseTo(points[i].lng, 5);
    }
  });
});

describe('remainingRouteKm', () => {
  const route = [
    { lat: 0, lng: 0 },
    { lat: 0, lng: 0.01 },
    { lat: 0, lng: 0.02 },
  ];

  it('returns the whole line when the rider is at the start', () => {
    expect(remainingRouteKm(route, { lat: 0, lng: 0 })).toBeCloseTo(2.22, 1);
  });

  it('returns the tail of the line from the nearest projection', () => {
    const remaining = remainingRouteKm(route, { lat: 0, lng: 0.005 });
    expect(remaining).toBeCloseTo(1.67, 1);
  });
});

describe('remainingEtaMinutes', () => {
  const route = [
    { lat: 0, lng: 0 },
    { lat: 0, lng: 0.01 },
    { lat: 0, lng: 0.02 },
  ];

  it('converts remaining km to minutes at the given speed (min 1)', () => {
    const eta = remainingEtaMinutes(route, { lat: 0, lng: 0 }, 22);
    expect(eta).toBe(7);
  });

  it('never returns less than 1', () => {
    const eta = remainingEtaMinutes(route, { lat: 0, lng: 0.01999 }, 22);
    expect(eta).toBe(1);
  });
});
