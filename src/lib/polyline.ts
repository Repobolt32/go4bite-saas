import { haversineKm } from '@/lib/batch';

export interface PolylinePoint {
  lat: number;
  lng: number;
}

export function decodePolyline(encoded: string): PolylinePoint[] {
  const points: PolylinePoint[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;

    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }

  return points;
}

export function encodePolyline(points: PolylinePoint[]): string {
  const encodeValue = (value: number): string => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    let out = '';
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
    return out;
  };

  let lastLat = 0;
  let lastLng = 0;
  let out = '';
  for (const p of points) {
    const lat = Math.round(p.lat * 1e5);
    const lng = Math.round(p.lng * 1e5);
    out += encodeValue(lat - lastLat);
    out += encodeValue(lng - lastLng);
    lastLat = lat;
    lastLng = lng;
  }
  return out;
}

const KM_PER_DEG_LAT = 111.32;

function projectOnSegment(from: PolylinePoint, a: PolylinePoint, b: PolylinePoint): PolylinePoint {
  const lngScale = KM_PER_DEG_LAT * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  const ax = a.lng * lngScale;
  const ay = a.lat * KM_PER_DEG_LAT;
  const bx = b.lng * lngScale;
  const by = b.lat * KM_PER_DEG_LAT;
  const px = from.lng * lngScale;
  const py = from.lat * KM_PER_DEG_LAT;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

export function remainingRouteKm(points: PolylinePoint[], from: PolylinePoint): number {
  if (points.length < 2) return 0;

  let best = Infinity;
  let bestIndex = 0;
  let bestPoint: PolylinePoint = points[0];
  for (let i = 0; i < points.length - 1; i++) {
    const proj = projectOnSegment(from, points[i], points[i + 1]);
    const d = haversineKm(from, proj);
    if (d < best) {
      best = d;
      bestIndex = i;
      bestPoint = proj;
    }
  }

  let remaining = haversineKm(bestPoint, points[bestIndex + 1]);
  for (let i = bestIndex + 1; i < points.length - 1; i++) {
    remaining += haversineKm(points[i], points[i + 1]);
  }
  return remaining;
}

export function remainingEtaMinutes(
  points: PolylinePoint[],
  from: PolylinePoint,
  avgSpeedKmh: number,
): number {
  const km = remainingRouteKm(points, from);
  const speed = avgSpeedKmh > 0 ? avgSpeedKmh : 22;
  return Math.max(1, Math.ceil((km / speed) * 60));
}
