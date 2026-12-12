'use client';

import { useEffect, useState } from 'react';
import {
  getRestaurantSettings,
  updateCancellationPolicy,
  updateMinOrderAmount,
  setCodEnabled,
  setLeaveAtDoorEnabled,
  getPrepaidOnlyCustomers,
  resetPrepaidOnlyCustomer,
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
  const [cancellationType, setCancellationType] = useState<CancellationFeeType>('percentage');
  const [cancellationFee, setCancellationFee] = useState('40');
  const [minOrderAmount, setMinOrderAmount] = useState('0');
  const [codEnabled, setCodEnabledState] = useState(true);
  const [leaveAtDoorEnabled, setLeaveAtDoorState] = useState(false);
  const [prepaidCustomers, setPrepaidCustomers] = useState<Array<{
    id: string;
    phone: string;
    name: string | null;
    prepaid_only_at: string | null;
  }>>([]);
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
            cancellation_fee_type?: string | null;
            cancellation_fee?: number | null;
            min_order_amount?: number | null;
            cod_enabled?: boolean | null;
            leave_at_door_enabled?: boolean | null;
          };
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
          if (typeof row.cod_enabled === 'boolean') {
            setCodEnabledState(row.cod_enabled);
          }
          if (typeof row.leave_at_door_enabled === 'boolean') {
            setLeaveAtDoorState(row.leave_at_door_enabled);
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
        updateCancellationPolicy(cancellationType, parsedFee),
        updateMinOrderAmount(parsedMin),
        setCodEnabled(codEnabled),
        setLeaveAtDoorEnabled(leaveAtDoorEnabled),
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

  const refreshPrepaidCustomers = async () => {
    try {
      const res = await getPrepaidOnlyCustomers();
      if (res.success && res.data) {
        setPrepaidCustomers(
          res.data.map((c) => ({
            id: c.id,
            phone: c.phone,
            name: c.name,
            prepaid_only_at: c.prepaid_only_at,
          })),
        );
      }
    } catch {
      // Advisory list; a failed read never blocks the settings form.
    }
  };

  useEffect(() => {
    void refreshPrepaidCustomers();
  }, []);

  const handleResetPrepaid = async (customerId: string) => {
    const res = await resetPrepaidOnlyCustomer(customerId);
    if (res.success) {
      push('Customer can use Cash on Delivery again.', 'success');
      await refreshPrepaidCustomers();
    } else {
      setError(res.error || 'Failed to reset the customer');
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="max-w-xl space-y-4 bg-white p-6 rounded-2xl border border-slate-200"
    >
      <div>
        <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Order handling</h2>
        <p className="mt-1 text-sm text-slate-500">
          New orders ring the owner bell for five minutes after a 30-second release window. If nobody
          accepts or rejects in time, the order auto-cancels and the customer is refunded in full.
          COD orders are confirmed immediately, so the bell starts as soon as they arrive.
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

      <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
        <label className="flex items-center justify-between gap-4">
          <span>
            <span className="block text-xs font-bold uppercase text-slate-500">
              Cash on Delivery
            </span>
            <span className="block text-xs text-slate-500 mt-1">
              When off, COD is hidden at checkout and rejected server-side. Online payment is
              unaffected.
            </span>
          </span>
          <input
            type="checkbox"
            aria-label="Enable Cash on Delivery"
            checked={codEnabled}
            onChange={(e) => setCodEnabledState(e.target.checked)}
            disabled={!loaded || submitting}
            className="h-6 w-6 accent-primary"
          />
        </label>
        <label className="flex items-center justify-between gap-4">
          <span>
            <span className="block text-xs font-bold uppercase text-slate-500">
              Leave at door
            </span>
            <span className="block text-xs text-slate-500 mt-1">
              Prepaid only. The rider may complete delivery at the pin with a timestamp and GPS
              proof instead of the customer code.
            </span>
          </span>
          <input
            type="checkbox"
            aria-label="Enable leave at door"
            checked={leaveAtDoorEnabled}
            onChange={(e) => setLeaveAtDoorState(e.target.checked)}
            disabled={!loaded || submitting}
            className="h-6 w-6 accent-primary"
          />
        </label>
      </div>

      <div className="rounded-2xl border border-slate-200 p-4">
        <h3 className="text-xs font-bold uppercase text-slate-500">Prepaid-only customers</h3>
        <p className="mt-1 text-xs text-slate-500">
          A phone becomes prepaid-only here after a Cash on Delivery order is cancelled because the
          customer was unreachable or refused it. Reset one to restore COD; other restaurants are
          unaffected.
        </p>
        {prepaidCustomers.length === 0 ? (
          <p className="mt-3 text-sm text-slate-400">No prepaid-only phones.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100">
            {prepaidCustomers.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 py-2">
                <span className="text-sm text-slate-700">
                  {c.phone}
                  {c.name ? ` · ${c.name}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => void handleResetPrepaid(c.id)}
                  className="text-xs font-bold text-primary hover:underline"
                >
                  Reset
                </button>
              </li>
            ))}
          </ul>
        )}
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
