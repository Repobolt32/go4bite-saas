'use client';

import { useState } from 'react';
import MapPinPicker from '@/components/setup/MapPinPicker';
import { saveRestaurantLocation } from '@/app/actions/restaurantProfileActions';
import { isValidLatLng } from '@/lib/validation';
import { useToast } from '@/components/ui/ToastProvider';

export default function LocationSettingsForm({
  initial,
  apiKey,
}: {
  initial: { lat: number; lng: number } | null;
  apiKey?: string;
}) {
  const { push } = useToast();
  const [lat, setLat] = useState(initial?.lat ?? 0);
  const [lng, setLng] = useState(initial?.lng ?? 0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!isValidLatLng(lat, lng) || (lat === 0 && lng === 0)) {
      setError('Enter a valid latitude and longitude.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await saveRestaurantLocation({ lat, lng });
      if (res.success) {
        push('Restaurant location saved.', 'success');
        setSuccess('Restaurant location saved. Checkout now uses these coordinates.');
      } else {
        setError(res.error ?? 'Failed to save restaurant location');
      }
    } catch {
      setError('Failed to save restaurant location');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="max-w-3xl space-y-4 bg-white p-6 rounded-2xl border border-slate-200"
    >
      <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Location</h2>
      <p className="text-sm text-slate-500">
        Used as the delivery origin for checkout fees and rider routes. Click the map or enter
        coordinates, then save.
      </p>

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="text-sm text-green-700 bg-green-50 border border-green-100 p-3 rounded-xl">
          {success}
        </p>
      )}

      <MapPinPicker
        theme="light"
        apiKey={apiKey}
        initial={initial ?? undefined}
        onChange={(p) => {
          setLat(p.lat);
          setLng(p.lng);
        }}
      />

      <div className="grid grid-cols-2 gap-4">
        <label className="block text-xs font-bold uppercase text-slate-500">
          Latitude
          <input
            aria-label="Restaurant latitude"
            type="number"
            step="any"
            value={lat}
            onChange={(e) => setLat(Number(e.target.value))}
            className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
          />
        </label>
        <label className="block text-xs font-bold uppercase text-slate-500">
          Longitude
          <input
            aria-label="Restaurant longitude"
            type="number"
            step="any"
            value={lng}
            onChange={(e) => setLng(Number(e.target.value))}
            className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
          />
        </label>
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="inline-flex items-center justify-center rounded-xl bg-primary px-5 py-3 text-sm font-bold text-white shadow-xl shadow-primary/20 transition-opacity disabled:opacity-60"
      >
        {submitting ? 'Saving…' : 'Save location'}
      </button>
    </form>
  );
}
