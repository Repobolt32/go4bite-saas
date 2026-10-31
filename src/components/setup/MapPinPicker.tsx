'use client';

import { useEffect, useRef, useState } from 'react';
import { loadGoogleMaps } from '@/lib/googleMapsLoader';

type LatLng = { lat: number; lng: number };

export default function MapPinPicker({
  apiKey, initial, onChange, theme = 'dark',
}: { apiKey?: string; initial?: LatLng; onChange: (p: LatLng) => void; theme?: 'dark' | 'light' }) {
  const isLight = theme === 'light';
  const inputClasses = isLight
    ? 'w-full mt-1 p-2 bg-white border border-gray-200 rounded-xl text-gray-900'
    : 'w-full mt-1 p-2 bg-white/5 border border-white/10 rounded-xl text-white';
  const mapRef = useRef<HTMLDivElement>(null);
  const [manual, setManual] = useState<LatLng>(initial ?? { lat: 0, lng: 0 });
  const [error, setError] = useState('');

  useEffect(() => {
    if (!apiKey || !mapRef.current) return;
    let marker: { setPosition: (l: unknown) => void; setMap: (m: unknown) => void } | undefined;
    loadGoogleMaps(apiKey)
      .then(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const g = (window as unknown as { google: any }).google;
        const center = initial ?? { lat: 19.076, lng: 72.8777 };
        const map = new g.maps.Map(mapRef.current!, { center, zoom: 13, mapId: 'GO4BITE_SETUP' });
        marker = new g.maps.Marker({ map, position: center });
        onChange(center);
        g.maps.event.addListener(map, 'click', (e: { latLng: { lat: () => number; lng: () => number } | null }) => {
          const pos = e.latLng!;
          const p = { lat: pos.lat(), lng: pos.lng() };
          marker?.setPosition(pos);
          onChange(p);
        });
      })
      .catch(() => setError('Maps failed to load — enter coordinates manually below.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey]);

  if (!apiKey || error) {
    return (
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs font-bold uppercase text-gray-500">Latitude
          <input aria-label="Latitude" type="number" step="any" value={manual.lat}
            onChange={e => { const lat = Number(e.target.value); setManual({ ...manual, lat }); onChange({ ...manual, lat }); }}
            className={inputClasses} />
        </label>
        <label className="text-xs font-bold uppercase text-gray-500">Longitude
          <input aria-label="Longitude" type="number" step="any" value={manual.lng}
            onChange={e => { const lng = Number(e.target.value); setManual({ ...manual, lng }); onChange({ ...manual, lng }); }}
            className={inputClasses} />
        </label>
        {error && <p className={`col-span-2 text-xs ${isLight ? 'text-red-500' : 'text-red-400'}`}>{error}</p>}
      </div>
    );
  }
  return <div ref={mapRef} data-testid="map-pin" className={`h-72 w-full rounded-2xl overflow-hidden border ${isLight ? 'border-gray-200' : 'border-white/10'}`} />;
}
