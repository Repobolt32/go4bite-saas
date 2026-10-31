import { describe, it, expect } from 'vitest';
import { buildGoogleMapsDirUrl } from '@/lib/navigation';

describe('buildGoogleMapsDirUrl', () => {
  it('builds destination-only URL without waypoints', () => {
    const url = buildGoogleMapsDirUrl({ lat: 12.9716, lng: 77.5946 });
    expect(url).toBe('https://www.google.com/maps/dir/?api=1&destination=12.9716,77.5946&travelmode=driving');
  });

  it('joins waypoints with %7C and puts last destination last', () => {
    const url = buildGoogleMapsDirUrl(
      { lat: 12.9, lng: 77.6 },
      [{ lat: 12.91, lng: 77.61 }, { lat: 12.92, lng: 77.62 }]
    );
    expect(url).toContain('destination=12.9,77.6');
    expect(url).toContain('waypoints=12.91,77.61%7C12.92,77.62');
    expect(url).toContain('travelmode=driving');
  });

  it('filters null-coordinate waypoints and omits the param when none valid', () => {
    const url = buildGoogleMapsDirUrl({ lat: 1, lng: 2 }, [{ lat: null, lng: 3 }]);
    expect(url).not.toContain('waypoints');
  });
});
