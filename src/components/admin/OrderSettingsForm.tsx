'use client';

import { useEffect, useState } from 'react';
import { getRestaurantSettings, updateAutoRejectMinutes } from '@/app/actions/ownerActions';
import { useToast } from '@/components/ui/ToastProvider';

export default function OrderSettingsForm() {
  const { push } = useToast();
  const [minutes, setMinutes] = useState(5);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getRestaurantSettings()
      .then((res) => {
        if (cancelled) return;
        if (res.success && res.data) {
          const value = (res.data as { auto_reject_minutes?: number | null }).auto_reject_minutes;
          if (typeof value === 'number') setMinutes(value);
        } else if (!res.success && res.error) {
          setError(res.error);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await updateAutoRejectMinutes(minutes);
      if (res.success) {
        push('Order acceptance window saved.', 'success');
      } else {
        setError(res.error ?? 'Failed to save the order acceptance window');
      }
    } catch {
      setError('Failed to save the order acceptance window');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="max-w-xl space-y-4 bg-white p-6 rounded-2xl border border-slate-200"
    >
      <div>
        <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Order acceptance</h2>
        <p className="mt-1 text-sm text-slate-500">
          New orders that nobody accepts within this window are cancelled automatically. COD orders
          are confirmed immediately, so choose a window long enough to cover busy periods.
        </p>
        <p className="mt-1 text-sm text-slate-500">
          Order alerts only fire while this dashboard is open or the Resto desktop app is running.
          Trials use the desktop app so the bell still rings with the tab closed.
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {error}
        </p>
      )}

      <label className="block text-xs font-bold uppercase text-slate-500">
        Auto-reject after (minutes)
        <input
          aria-label="Auto-reject after minutes"
          type="number"
          min={1}
          max={120}
          step={1}
          value={minutes}
          onChange={(e) => setMinutes(Number(e.target.value))}
          disabled={loading || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>

      <button
        type="submit"
        disabled={loading || submitting}
        className="inline-flex items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-primary/20 disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Save window'}
      </button>
    </form>
  );
}
