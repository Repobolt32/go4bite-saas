'use client';

import { useEffect, useState } from 'react';
import {
  getRestaurantSettings,
  updateDeliveryRate,
  updateOperatingHours,
  updateRiderBaseRate,
} from '@/app/actions/ownerActions';
import {
  DEFAULT_DELIVERY_FEE_CONFIG,
  calculateDeliveryFee,
  validateDeliveryFeeConfig,
  type DeliveryFeeConfig,
} from '@/lib/deliveryFee';
import {
  DEFAULT_RIDER_PAYOUT,
  calculateRiderPayout,
  validateRiderPayoutConfig,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';
import { useToast } from '@/components/ui/ToastProvider';

const PREVIEW_DISTANCES_KM = [1.5, 2, 3.3] as const;

export default function DeliverySettingsForm() {
  const { push } = useToast();
  const [customerConfig, setCustomerConfig] = useState<DeliveryFeeConfig>(DEFAULT_DELIVERY_FEE_CONFIG);
  const [riderConfig, setRiderConfig] = useState<RiderPayoutConfig>(DEFAULT_RIDER_PAYOUT);
  const [openAt, setOpenAt] = useState('');
  const [closeAt, setCloseAt] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const failLoad = () => {
      if (cancelled) return;
      setLoadError('Could not load current delivery settings. Reload the page before saving.');
      setLoading(false);
    };
    getRestaurantSettings()
      .then((restoRes) => {
        if (cancelled) return;
        if (!restoRes.success || !restoRes.data) {
          failLoad();
          return;
        }
        const d = restoRes.data as Record<string, unknown>;
        const customerRate = Number(d.delivery_rate_per_km ?? DEFAULT_DELIVERY_FEE_CONFIG.perKmRate);
        const riderRate = Number(d.rider_base_rate_per_km ?? customerRate ?? DEFAULT_RIDER_PAYOUT.perKmRate);
        setCustomerConfig({ perKmRate: customerRate });
        setRiderConfig({ perKmRate: riderRate });
        setOpenAt(typeof d.open_time === 'string' ? d.open_time.slice(0, 5) : '');
        setCloseAt(typeof d.close_time === 'string' ? d.close_time.slice(0, 5) : '');
        setLoading(false);
      })
      .catch(failLoad);
    return () => { cancelled = true; };
  }, []);

  const setCustomerRate = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    setCustomerConfig({ perKmRate: raw === '' ? NaN : Number(raw) });
  };

  const setRiderRate = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    setRiderConfig({ perKmRate: raw === '' ? NaN : Number(raw) });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loadError) return;
    setError('');

    const customerValidation = validateDeliveryFeeConfig(customerConfig);
    if (customerValidation) { setError(customerValidation); return; }

    const riderValidation = validateRiderPayoutConfig(riderConfig);
    if (riderValidation) { setError(riderValidation); return; }

    const openNorm = openAt.trim();
    const closeNorm = closeAt.trim();
    if ((openNorm && !/^([01]\d|2[0-3]):([0-5]\d)$/.test(openNorm)) || (closeNorm && !/^([01]\d|2[0-3]):([0-5]\d)$/.test(closeNorm))) {
      setError('Operating hours must use the 24-hour HH:MM format.');
      return;
    }
    if (openNorm !== closeNorm && (!openNorm || !closeNorm)) {
      setError('Both opening and closing times are required together (or leave both blank).');
      return;
    }
    if (openNorm && openNorm === closeNorm) {
      setError('Opening and closing times cannot be identical.');
      return;
    }

    setSubmitting(true);
    try {
      const rateRes = await updateDeliveryRate(customerConfig.perKmRate);
      if (!rateRes.success) { setError(rateRes.error ?? 'Failed to save customer delivery rate'); return; }
      const riderRes = await updateRiderBaseRate(riderConfig.perKmRate);
      if (!riderRes.success) { setError(riderRes.error ?? 'Failed to save rider base rate'); return; }
      const hoursRes = await updateOperatingHours(openNorm || null, closeNorm || null);
      if (!hoursRes.success) { setError(hoursRes.error ?? 'Failed to save operating hours'); return; }
      push('Delivery settings saved.', 'success');
    } catch {
      setError('Failed to save delivery settings');
    } finally {
      setSubmitting(false);
    }
  };

  const previewValid =
    validateDeliveryFeeConfig(customerConfig) === null &&
    validateRiderPayoutConfig(riderConfig) === null;

  return (
    <form onSubmit={handleSubmit} className="max-w-xl space-y-5 bg-white p-6 rounded-2xl border border-slate-200">
      <div>
        <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Delivery &amp; fees</h2>
        <p className="mt-1 text-sm text-slate-500">
          Set your customer delivery charge and rider base pay independently (per started km,
          ₹20 minimum under 2 km). Changes apply from the next order.
        </p>
      </div>

      {loadError && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {loadError}
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {error}
        </p>
      )}

      <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
          Customer delivery charge
        </h3>
        <label className="block text-xs font-bold uppercase text-slate-500">
          Customer delivery charge (₹ per started km)
          <input
            aria-label="Customer delivery charge per started km"
            type="number"
            min={1}
            max={1000}
            step={1}
            value={Number.isNaN(customerConfig.perKmRate) ? '' : customerConfig.perKmRate}
            onChange={setCustomerRate}
            disabled={loading || submitting || !!loadError}
            className="w-full mt-1 p-3 bg-white border border-slate-200 rounded-xl text-slate-900"
          />
        </label>
      </div>

      <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
          Rider base pay
        </h3>
        <label className="block text-xs font-bold uppercase text-slate-500">
          Rider base pay (₹ per started km)
          <input
            aria-label="Rider base pay per started km"
            type="number"
            min={1}
            max={1000}
            step={1}
            value={Number.isNaN(riderConfig.perKmRate) ? '' : riderConfig.perKmRate}
            onChange={setRiderRate}
            disabled={loading || submitting || !!loadError}
            className="w-full mt-1 p-3 bg-white border border-slate-200 rounded-xl text-slate-900"
          />
        </label>
      </div>

      {previewValid && (
        <div
          data-testid="delivery-gap-preview"
          className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2"
        >
          <p className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Customer vs Rider Preview
          </p>
          <div className="space-y-1.5 text-xs text-slate-600">
            {PREVIEW_DISTANCES_KM.map((km) => {
              const customerPays = calculateDeliveryFee(km, customerConfig);
              const riderEarns = calculateRiderPayout(km, riderConfig);
              const diff = riderEarns - customerPays;
              return (
                <div key={km} className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700">{km} km</span>
                  <span>
                    Customer pays <strong className="text-slate-900">₹{customerPays}</strong>
                    {' · '}
                    Rider earns <strong className="text-slate-900">₹{riderEarns}</strong>
                    {' · '}
                    {diff > 0 ? (
                      <strong className="text-amber-700">Owner-funded gap ₹{diff}</strong>
                    ) : diff < 0 ? (
                      <strong className="text-emerald-700">Customer margin +₹{-diff}</strong>
                    ) : (
                      <span className="text-slate-500">₹0 gap</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <label className="block text-xs font-bold uppercase text-slate-500">
          Opens at
          <input aria-label="Opens at" type="time" value={openAt} onChange={(e) => setOpenAt(e.target.value)} disabled={loading || submitting || !!loadError} className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900" />
        </label>
        <label className="block text-xs font-bold uppercase text-slate-500">
          Closes at
          <input aria-label="Closes at" type="time" value={closeAt} onChange={(e) => setCloseAt(e.target.value)} disabled={loading || submitting || !!loadError} className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900" />
        </label>
      </div>
      <p className="text-xs text-slate-400">Leave both time fields blank for always-open.</p>

      <button
        type="submit"
        disabled={loading || submitting || !!loadError}
        className="inline-flex items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-primary/20 disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Save delivery settings'}
      </button>
    </form>
  );
}
