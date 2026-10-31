'use client';

import { useEffect, useState } from 'react';
import { getAppSettings, updateAppSettings } from '@/app/actions/settingsActions';
import { getRestaurantSettings, updateOperatingHours } from '@/app/actions/ownerActions';
import { DEFAULT_DELIVERY_FEE_CONFIG, validateDeliveryFeeConfig, type DeliveryFeeConfig } from '@/lib/deliveryFee';
import { useToast } from '@/components/ui/ToastProvider';

export default function DeliverySettingsForm() {
  const { push } = useToast();
  const [config, setConfig] = useState<DeliveryFeeConfig>(DEFAULT_DELIVERY_FEE_CONFIG);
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
    Promise.all([getAppSettings(), getRestaurantSettings()])
      .then(([appRes, restoRes]) => {
        if (cancelled) return;
        if (!appRes.success || !appRes.data || !restoRes.success || !restoRes.data) {
          failLoad();
          return;
        }
        const d = appRes.data as Record<string, unknown>;
        setConfig({
          upTo2Km: Number(d.delivery_fee_upto_2_km ?? DEFAULT_DELIVERY_FEE_CONFIG.upTo2Km),
          upTo3Km: Number(d.delivery_fee_upto_3_km ?? DEFAULT_DELIVERY_FEE_CONFIG.upTo3Km),
          upTo5Km: Number(d.delivery_fee_upto_5_km ?? DEFAULT_DELIVERY_FEE_CONFIG.upTo5Km),
          after5Base: Number(d.delivery_fee_after_5_base ?? DEFAULT_DELIVERY_FEE_CONFIG.after5Base),
          after5PerKm: Number(d.delivery_fee_after_5_per_km ?? DEFAULT_DELIVERY_FEE_CONFIG.after5PerKm),
        });
        const r = restoRes.data as { open_time?: string | null; close_time?: string | null };
        setOpenAt(r.open_time ? r.open_time.slice(0, 5) : '');
        setCloseAt(r.close_time ? r.close_time.slice(0, 5) : '');
        setLoading(false);
      })
      .catch(failLoad);
    return () => { cancelled = true; };
  }, []);

  const setField = (key: keyof DeliveryFeeConfig) => (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    setConfig((prev) => ({ ...prev, [key]: raw === '' ? NaN : Number(raw) }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loadError) return;
    setError('');
    const validation = validateDeliveryFeeConfig(config);
    if (validation) { setError(validation); return; }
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
      const feeRes = await updateAppSettings({
        delivery_fee_upto_2_km: config.upTo2Km,
        delivery_fee_upto_3_km: config.upTo3Km,
        delivery_fee_upto_5_km: config.upTo5Km,
        delivery_fee_after_5_base: config.after5Base,
        delivery_fee_after_5_per_km: config.after5PerKm,
      });
      if (!feeRes.success) { setError(feeRes.error ?? 'Failed to save delivery fees'); return; }
      const hoursRes = await updateOperatingHours(openNorm || null, closeNorm || null);
      if (!hoursRes.success) { setError(hoursRes.error ?? 'Failed to save operating hours'); return; }
      push('Delivery settings saved.', 'success');
    } catch {
      setError('Failed to save delivery settings');
    } finally {
      setSubmitting(false);
    }
  };

  const feeInput = (key: keyof DeliveryFeeConfig, label: string, min = 0, max = 10000) => (
    <label className="block text-xs font-bold uppercase text-slate-500">
      {label}
      <input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        step={1}
        value={Number.isNaN(config[key]) ? '' : config[key]}
        onChange={setField(key)}
        disabled={loading || submitting || !!loadError}
        className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
      />
    </label>
  );

  return (
    <form onSubmit={handleSubmit} className="max-w-xl space-y-4 bg-white p-6 rounded-2xl border border-slate-200">
      <div>
        <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Delivery &amp; fees</h2>
        <p className="mt-1 text-sm text-slate-500">Customer delivery fee slabs and the hours checkout is open. Charges apply on the next order.</p>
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

      {feeInput('upTo2Km', 'Delivery fee up to 2 km')}
      {feeInput('upTo3Km', 'Delivery fee up to 3 km')}
      {feeInput('upTo5Km', 'Delivery fee up to 5 km')}
      {feeInput('after5Base', 'After-5 km base fee')}
      {feeInput('after5PerKm', 'After-5 km per km')}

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
