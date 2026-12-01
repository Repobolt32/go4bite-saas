'use client';

import { useEffect, useState } from 'react';
import {
  getRestaurantSettings,
  updateAutoRejectMinutes,
  updateCancellationFee,
  updateMinOrderAmount,
} from '@/app/actions/ownerActions';
import { useToast } from '@/components/ui/ToastProvider';

function parseNonNegativeNumber(raw: string): number | null {
  if (raw.trim() === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export default function OrderSettingsForm() {
  const { push } = useToast();
  const [minutes, setMinutes] = useState(30);
  const [cancellationFee, setCancellationFee] = useState('0');
  const [minOrderAmount, setMinOrderAmount] = useState('0');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getRestaurantSettings()
      .then((res) => {
        if (cancelled) return;
        if (res.success && res.data) {
          const row = res.data as {
            auto_reject_minutes?: number | null;
            cancellation_fee?: number | null;
            min_order_amount?: number | null;
          };
          if (typeof row.auto_reject_minutes === 'number') setMinutes(row.auto_reject_minutes);
          if (typeof row.cancellation_fee === 'number') {
            setCancellationFee(String(row.cancellation_fee));
          }
          if (typeof row.min_order_amount === 'number') {
            setMinOrderAmount(String(row.min_order_amount));
          }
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
    const parsedFee = parseNonNegativeNumber(cancellationFee);
    if (parsedFee === null) {
      setError('Cancellation fee must be 0 or greater.');
      return;
    }
    const parsedMin = parseNonNegativeNumber(minOrderAmount);
    if (parsedMin === null) {
      setError('Minimum order value must be 0 or greater.');
      return;
    }

    setSubmitting(true);
    try {
      const results = await Promise.all([
        updateAutoRejectMinutes(minutes),
        updateCancellationFee(parsedFee),
        updateMinOrderAmount(parsedMin),
      ]);
      const failed = results.find((r) => !r.success);
      if (!failed) {
        push('Order settings saved.', 'success');
      } else {
        setError(failed.error ?? 'Failed to save order settings');
      }
    } catch {
      setError('Failed to save order settings');
    } finally {
      setSubmitting(false);
    }
  };

  const feeFields = [
    {
      id: 'cancellation-fee',
      label: 'Cancellation fee if order cancelled during prep',
      value: cancellationFee,
      onChange: setCancellationFee,
      helper: 'Flat fee kept from the refund when a customer cancels after cooking starts.',
    },
    {
      id: 'min-order',
      label: 'Minimum order value',
      value: minOrderAmount,
      onChange: setMinOrderAmount,
      helper: 'Orders below this food subtotal are rejected at checkout (delivery fee and tax do not count).',
    },
  ];

  return (
    <form
      onSubmit={handleSubmit}
      className="max-w-xl space-y-4 bg-white p-6 rounded-2xl border border-slate-200"
    >
      <div>
        <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Order handling</h2>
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
          min={10}
          max={120}
          step={1}
          value={minutes}
          onChange={(e) => setMinutes(Number(e.target.value))}
          disabled={loading || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>

      {feeFields.map((field) => (
        <div key={field.id}>
          <label htmlFor={field.id} className="block text-xs font-bold uppercase text-slate-500">
            {field.label}
          </label>
          <input
            id={field.id}
            aria-label={field.label}
            type="number"
            min={0}
            step={1}
            value={field.value}
            onChange={(e) => field.onChange(e.target.value)}
            disabled={loading || submitting}
            className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
          />
          <p className="mt-1 text-xs text-slate-500">{field.helper}</p>
        </div>
      ))}

      <button
        type="submit"
        disabled={loading || submitting}
        className="inline-flex items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-primary/20 disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Save order settings'}
      </button>
    </form>
  );
}
