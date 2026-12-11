'use client';

import { useEffect, useState } from 'react';
import {
  getRestaurantSettings,
  updateAutoRejectMinutes,
  updateCancellationPolicy,
  updateMinOrderAmount,
} from '@/app/actions/ownerActions';
import { normalizeCancellationPolicy, type CancellationFeeType } from '@/lib/cancellation';
import { useToast } from '@/components/ui/ToastProvider';

function parseNonNegativeNumber(raw: string): number | null {
  if (raw.trim() === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export default function OrderSettingsForm() {
  const { push } = useToast();
  const [minutes, setMinutes] = useState(30);
  const [cancellationType, setCancellationType] = useState<CancellationFeeType>('percentage');
  const [cancellationFee, setCancellationFee] = useState('40');
  const [minOrderAmount, setMinOrderAmount] = useState('0');
  // Editing is gated on a successful load: the initial state is the fail-open
  // default, and saving it over a tenant we failed to read would silently
  // replace real settings with defaults.
  const [loaded, setLoaded] = useState(false);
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
            cancellation_fee_type?: string | null;
            cancellation_fee?: number | null;
            min_order_amount?: number | null;
          };
          if (typeof row.auto_reject_minutes === 'number') setMinutes(row.auto_reject_minutes);
          // A missing or malformed pair resolves to the same fail-open policy
          // the cancellation loader uses: percentage 40.
          const policy = normalizeCancellationPolicy({
            type: row.cancellation_fee_type,
            value: row.cancellation_fee,
          });
          setCancellationType(policy.type);
          setCancellationFee(String(policy.value));
          if (typeof row.min_order_amount === 'number') {
            setMinOrderAmount(String(row.min_order_amount));
          }
          setLoaded(true);
        } else if (!res.success) {
          setError(res.error || 'Failed to load order settings');
        }
      })
      .catch(() => {
        if (!cancelled) setError('Failed to load order settings');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loaded) {
      setError('Order settings could not be loaded. Reload the page before saving.');
      return;
    }
    setError('');
    const parsedFee = parseNonNegativeNumber(cancellationFee);
    if (parsedFee === null) {
      setError('Cancellation fee must be 0 or greater.');
      return;
    }
    if (cancellationType === 'percentage' && parsedFee > 100) {
      setError('Cancellation percentage must be between 0 and 100.');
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
        updateCancellationPolicy(cancellationType, parsedFee),
        updateMinOrderAmount(parsedMin),
      ]);
      const failed = results.find((r) => !r.success);
      if (!failed) {
        push('Order settings saved.', 'success');
      } else {
        setError(('error' in failed && failed.error) || 'Failed to save order settings');
      }
    } catch {
      setError('Failed to save order settings');
    } finally {
      setSubmitting(false);
    }
  };

  const feeHelper =
    cancellationType === 'percentage'
      ? 'Percentage of the discounted food subtotal, excluding GST (0–100). Applied only when the customer cancels after you accept.'
      : 'Flat amount retained from the refund, capped at the order total. Applied only when the customer cancels after you accept.';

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
          disabled={!loaded || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>

      <div>
        <label htmlFor="cancellation-fee-type" className="block text-xs font-bold uppercase text-slate-500">
          Cancellation fee type
        </label>
        <select
          id="cancellation-fee-type"
          aria-label="Cancellation fee type"
          value={cancellationType}
          onChange={(e) => setCancellationType(e.target.value as CancellationFeeType)}
          disabled={!loaded || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        >
          <option value="percentage">Percentage of food subtotal</option>
          <option value="flat">Flat amount (₹)</option>
        </select>
      </div>

      <div>
        <label htmlFor="cancellation-fee" className="block text-xs font-bold uppercase text-slate-500">
          Cancellation fee
        </label>
        <input
          id="cancellation-fee"
          aria-label="Cancellation fee"
          type="number"
          min={0}
          max={cancellationType === 'percentage' ? 100 : undefined}
          step={0.01}
          value={cancellationFee}
          onChange={(e) => setCancellationFee(e.target.value)}
          disabled={!loaded || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
        <p className="mt-1 text-xs text-slate-500">{feeHelper}</p>
      </div>

      <div>
        <label htmlFor="min-order" className="block text-xs font-bold uppercase text-slate-500">
          Minimum order value
        </label>
        <input
          id="min-order"
          aria-label="Minimum order value"
          type="number"
          min={0}
          step={1}
          value={minOrderAmount}
          onChange={(e) => setMinOrderAmount(e.target.value)}
          disabled={!loaded || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
        <p className="mt-1 text-xs text-slate-500">
          Orders below this food subtotal are rejected at checkout (delivery fee and tax do not count).
        </p>
      </div>

      <button
        type="submit"
        disabled={!loaded || submitting}
        className="inline-flex items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-primary/20 disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Save order settings'}
      </button>
    </form>
  );
}
