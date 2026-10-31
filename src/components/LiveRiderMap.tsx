'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { loadGoogleMaps } from '@/lib/googleMapsLoader';
import { decodePolyline } from '@/lib/polyline';

interface MapObj {
  fitBounds: (bounds: { east: number; north: number; south: number; west: number }) => void;
}
interface MarkerObj {
  setPosition: (pos: { lat: number; lng: number }) => void;
}
interface PolylineObj {
  setMap: (m: unknown) => void;
  setPath: (p: { lat: number; lng: number }[]) => void;
}
type MapsApi = {
  Map: new (el: HTMLElement, opts: Record<string, unknown>) => MapObj;
  Marker: new (opts: Record<string, unknown>) => MarkerObj;
  Polyline: new (opts: {
    path: { lat: number; lng: number }[];
    strokeColor: string;
    strokeOpacity: number;
    strokeWeight: number;
    map: unknown;
    icons?: { icon: { path: string; strokeOpacity: number; repeat: string } }[];
  }) => PolylineObj;
  SymbolPath: { DASHED: string };
};

function mapsApi(): MapsApi | undefined {
  const w = window as unknown as { google?: { maps?: MapsApi } | undefined };
  return w.google?.maps;
}

/**
 * Live rider map on the Google Maps JS API. The rider marker slides in place
 * on every accepted fix — no document reload, no white flash.
 *
 * Rider coords are OPTIONAL: with no live fix the map renders destination-only
 * (keeps the delivery map visible behind the tracker sheet for the whole order
 * lifecycle, incl. Rapido deliveries and pre-dispatch statuses). A fix that
 * arrives after mount lazily creates the rider marker and route line.
 * `recenterSignal` counts up to force a bounds re-fit.
 */
export default function LiveRiderMap({
  riderLat = null,
  riderLng = null,
  orderLat,
  orderLng,
  routePolyline = null,
  recenterSignal = 0,
}: {
  riderLat?: number | null;
  riderLng?: number | null;
  orderLat: number;
  orderLng: number;
  routePolyline?: string | null;
  recenterSignal?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapObj | null>(null);
  const riderRef = useRef<MarkerObj | null>(null);
  const destRef = useRef<MarkerObj | null>(null);
  const lineRef = useRef<PolylineObj | null>(null);
  const routeRef = useRef<PolylineObj | null>(null);
  const coordsRef = useRef({ riderLat, riderLng, orderLat, orderLng });
  const [failed, setFailed] = useState(false);
  const [mapReady, setMapReady] = useState(false);

  const routePoints = useMemo(
    () => (routePolyline ? decodePolyline(routePolyline) : null),
    [routePolyline],
  );

  useEffect(() => {
    coordsRef.current = { riderLat, riderLng, orderLat, orderLng };
  });

  // Mount-only init. Later coordinate changes flow through the update effect
  // below — marker positions and the route mutate in place.
  useEffect(() => {
    let cancelled = false;
    loadGoogleMaps(process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || '')
      .then(() => {
        if (cancelled || !containerRef.current) return;
        const g = mapsApi();
        if (!g) {
          setFailed(true);
          return;
        }
        const hasFix = riderLat != null && riderLng != null;
        const map = new g.Map(containerRef.current, {
          center: hasFix
            ? { lat: (riderLat + orderLat) / 2, lng: (riderLng + orderLng) / 2 }
            : { lat: orderLat, lng: orderLng },
          zoom: hasFix ? 14 : 15,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
        });
        mapRef.current = map;
        if (hasFix) {
          riderRef.current = new g.Marker({
            map,
            position: { lat: riderLat, lng: riderLng },
            title: 'Your rider',
          });
          lineRef.current = new g.Polyline({
            path: [{ lat: riderLat, lng: riderLng }, { lat: orderLat, lng: orderLng }],
            strokeColor: '#F59E0B',
            strokeOpacity: 0.9,
            strokeWeight: 3,
            map,
            icons: [{ icon: { path: g.SymbolPath.DASHED, strokeOpacity: 0, repeat: '12px' } }],
          });
        }
        destRef.current = new g.Marker({
          map,
          position: { lat: orderLat, lng: orderLng },
          title: 'Delivery location',
        });
        setMapReady(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const g = mapsApi();
    if (!g || !mapRef.current) return;
    destRef.current?.setPosition({ lat: orderLat, lng: orderLng });

    if (riderLat != null && riderLng != null) {
      if (!riderRef.current) {
        riderRef.current = new g.Marker({
          map: mapRef.current,
          position: { lat: riderLat, lng: riderLng },
          title: 'Your rider',
        });
      } else {
        riderRef.current.setPosition({ lat: riderLat, lng: riderLng });
      }

      if (routePoints && routePoints.length >= 2) {
        lineRef.current?.setMap(null);
        if (!routeRef.current) {
          routeRef.current = new g.Polyline({
            path: routePoints,
            strokeColor: '#F59E0B',
            strokeOpacity: 0.9,
            strokeWeight: 4,
            map: mapRef.current,
          });
        } else {
          routeRef.current.setMap(mapRef.current);
          routeRef.current.setPath(routePoints);
        }
      } else {
        routeRef.current?.setMap(null);
        if (!lineRef.current) {
          lineRef.current = new g.Polyline({
            path: [{ lat: riderLat, lng: riderLng }, { lat: orderLat, lng: orderLng }],
            strokeColor: '#F59E0B',
            strokeOpacity: 0.9,
            strokeWeight: 3,
            map: mapRef.current,
            icons: [{ icon: { path: g.SymbolPath.DASHED, strokeOpacity: 0, repeat: '12px' } }],
          });
        } else {
          lineRef.current.setMap(mapRef.current);
          lineRef.current.setPath([
            { lat: riderLat, lng: riderLng },
            { lat: orderLat, lng: orderLng },
          ]);
        }
      }
    }

    const lats = [
      ...(riderLat != null ? [riderLat] : []),
      orderLat,
      ...(routePoints ?? []).map((p) => p.lat),
    ];
    const lngs = [
      ...(riderLng != null ? [riderLng] : []),
      orderLng,
      ...(routePoints ?? []).map((p) => p.lng),
    ];
    const pad = 0.002;
    mapRef.current.fitBounds({
      north: Math.max(...lats) + pad,
      south: Math.min(...lats) - pad,
      east: Math.max(...lngs) + pad,
      west: Math.min(...lngs) - pad,
    });
  }, [riderLat, riderLng, orderLat, orderLng, routePoints, mapReady]);

  // Manual re-center (sheet/pan may have moved the viewport off the route).
  useEffect(() => {
    if (recenterSignal === 0) return;
    const g = mapsApi();
    if (!g || !mapRef.current) return;
    const c = coordsRef.current;
    const lats = [
      ...(c.riderLat != null ? [c.riderLat] : []),
      c.orderLat,
      ...(routePoints ?? []).map((p) => p.lat),
    ];
    const lngs = [
      ...(c.riderLng != null ? [c.riderLng] : []),
      c.orderLng,
      ...(routePoints ?? []).map((p) => p.lng),
    ];
    const pad = 0.002;
    mapRef.current.fitBounds({
      north: Math.max(...lats) + pad,
      south: Math.min(...lats) - pad,
      east: Math.max(...lngs) + pad,
      west: Math.min(...lngs) - pad,
    });
  }, [recenterSignal, routePoints]);

  if (failed) {
    return (
      <div className="h-full w-full bg-slate-900 flex flex-col items-center justify-center gap-3 px-8 text-center">
        <p className="text-xs font-bold text-white/60 uppercase tracking-widest">
          Map unavailable right now
        </p>
      </div>
    );
  }
  return <div ref={containerRef} data-testid="live-rider-map" className="h-full w-full" />;
}
