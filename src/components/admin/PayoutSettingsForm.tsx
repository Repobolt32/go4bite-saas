'use client';

import { useEffect, useState } from 'react';
import { getAppSettings, updateAppSettings } from '@/app/actions/settingsActions';
import {
  DEFAULT_RIDER_PAYOUT,
  payoutConfigFromRow,
  validateRiderPayoutConfig,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';
import { useToast } from '@/components/ui/ToastProvider';

export default function PayoutSettingsForm() {
  const { push } = useToast();
  const [config, setConfig] = useState<RiderPayoutConfig>(DEFAULT_RIDER_PAYOUT);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getAppSettings()
      .then((res) => {
        if (cancelled) return;
        if (res.success) {
          setConfig(payoutConfigFromRow(res.data as Record<string, unknown>));
        } else {
          setError(res.error ?? 'Failed to load payout settings');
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

  const setField = (key: keyof RiderPayoutConfig) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setConfig((prev) => ({ ...prev, [key]: Number(event.target.value) }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    const validation = validateRiderPayoutConfig(config);
    if (validation) {
      setError(validation);
      return;
    }
    setSubmitting(true);
    try {
      const res = await updateAppSettings({
        rider_pay_up_to_2_km: config.upTo2Km,
        rider_pay_up_to_3_5_km: config.upTo3_5Km,
        rider_pay_per_km: config.perKmRate,
      });
      if (res.success) push('Rider payout saved.', 'success');
      else setError(res.error ?? 'Failed to save rider payout');
    } catch {
      setError('Failed to save rider payout');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="max-w-xl space-y-4 bg-white p-6 rounded-2xl border border-slate-200">
      <div>
        <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Rider payout</h2>
        <p className="mt-1 text-sm text-slate-500">
          What the rider earns per delivery. Customer delivery fee is unchanged.
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {error}
        </p>
      )}

      <label className="block text-xs font-bold uppercase text-slate-500">
        Payout up to 2 km (₹)
        <input
          aria-label="Payout up to 2 km"
          type="number"
          min={1}
          max={1000}
          step={1}
          value={config.upTo2Km}
          onChange={setField('upTo2Km')}
          disabled={loading || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>

      <label className="block text-xs font-bold uppercase text-slate-500">
        Payout 2 to 3.5 km (₹)
        <input
          aria-label="Payout 2 to 3.5 km"
          type="number"
          min={1}
          max={1000}
          step={1}
          value={config.upTo3_5Km}
          onChange={setField('upTo3_5Km')}
          disabled={loading || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>

      <label className="block text-xs font-bold uppercase text-slate-500">
        Per-km rate above 3.5 km (₹/km)
        <input
          aria-label="Per-km rate above 3.5 km"
          type="number"
          min={1}
          max={1000}
          step={1}
          value={config.perKmRate}
          onChange={setField('perKmRate')}
          disabled={loading || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>

      <button
        type="submit"
        disabled={loading || submitting}
        className="inline-flex items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-primary/20 disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Save payout'}
      </button>
    </form>
  );
}
