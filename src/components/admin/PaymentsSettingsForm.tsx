'use client';

import { useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import {
  getPaymentSettings,
  savePaymentSettings,
  clearPaymentSettings,
} from '@/app/actions/paymentSettingsActions';
import { useToast } from '@/components/ui/ToastProvider';

type PaymentStatus = {
  keyIdMasked: string | null;
  source: 'dashboard' | 'environment' | 'none';
  hasWebhookSecret: boolean;
  updatedAt: string | null;
};

const KEY_ID_PATTERN = /^rzp_(test|live)_[A-Za-z0-9]+$/;

export default function PaymentsSettingsForm() {
  const { push } = useToast();
  const [keyId, setKeyId] = useState('');
  const [keySecret, setKeySecret] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<PaymentStatus | null>(null);

  const refreshStatus = async () => {
    try {
      const res = await getPaymentSettings();
      if (res.success && res.data) setStatus(res.data as PaymentStatus);
    } catch {
      // keep last known status
    }
  };

  useEffect(() => {
    let cancelled = false;
    getPaymentSettings()
      .then((res) => {
        if (cancelled) return;
        if (res.success && res.data) setStatus(res.data as PaymentStatus);
        else if (!res.success && res.error) setError(res.error);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!KEY_ID_PATTERN.test(keyId.trim())) {
      setError('Key ID must look like rzp_test_… or rzp_live_…');
      return;
    }
    if (keySecret.trim().length < 10) {
      setError('Key Secret looks too short — copy the full secret.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await savePaymentSettings({ keyId, keySecret, webhookSecret });
      if (res.success) {
        push('Payment settings saved.', 'success');
        setKeyId('');
        setKeySecret('');
        setWebhookSecret('');
        await refreshStatus();
      } else {
        setError(res.error ?? 'Failed to save payment settings');
      }
    } catch {
      setError('Failed to save payment settings');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClear = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setError('');
    setConfirmClear(false);
    setSubmitting(true);
    try {
      const res = await clearPaymentSettings();
      if (res.success) {
        push('Saved keys removed. Environment config (if any) is now active.', 'success');
        await refreshStatus();
      } else {
        setError(res.error ?? 'Failed to remove saved keys');
      }
    } catch {
      setError('Failed to remove saved keys');
    } finally {
      setSubmitting(false);
    }
  };

  const sourceLabel =
    status?.source === 'dashboard'
      ? 'saved in this dashboard'
      : status?.source === 'environment'
        ? 'from server environment'
        : null;

  return (
    <form
      onSubmit={handleSave}
      className="max-w-lg space-y-4 bg-white p-6 rounded-2xl border border-slate-200"
    >
      <div className="flex items-center gap-2">
        <KeyRound size={18} className="text-slate-400" />
        <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Payment settings</h2>
      </div>
      <p className="text-sm text-slate-500">
        Paste your own Razorpay API keys so customers can pay online. Get them from{' '}
        <a
          href="https://dashboard.razorpay.com"
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary font-bold underline"
        >
          Razorpay Dashboard
        </a>{' '}
        → Settings → API Keys. Keys are stored on your server only and can be removed anytime.
      </p>

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {error}
        </p>
      )}

      <div className="text-sm bg-slate-50 border border-slate-100 p-3 rounded-xl space-y-1">
        {loading ? (
          <p className="text-slate-400 font-medium">Loading current status…</p>
        ) : status?.keyIdMasked && sourceLabel ? (
          <>
            <p className="font-bold text-slate-700">
              Active key: <span className="font-mono">{status.keyIdMasked}</span>
            </p>
            <p className="text-slate-500 text-xs uppercase tracking-wide font-bold">{sourceLabel}</p>
          </>
        ) : (
          <>
            <p className="font-bold text-slate-500">No payment keys configured yet</p>
            <p className="text-xs text-amber-700 font-medium">
              Online pay is disabled — customers can only use Cash on Delivery.
            </p>
          </>
        )}
      </div>

      <label className="block text-xs font-bold uppercase text-slate-500">
        Key ID
        <input
          aria-label="Razorpay Key ID"
          type="text"
          value={keyId}
          onChange={(e) => setKeyId(e.target.value)}
          placeholder="rzp_test_…"
          required
          autoComplete="off"
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900 font-mono"
        />
      </label>

      <label className="block text-xs font-bold uppercase text-slate-500">
        Key Secret
        <span className="relative block">
          <input
            aria-label="Razorpay Key Secret"
            type={showSecret ? 'text' : 'password'}
            value={keySecret}
            onChange={(e) => setKeySecret(e.target.value)}
            required
            autoComplete="off"
            className="w-full mt-1 p-3 pr-12 border border-slate-200 rounded-xl text-slate-900 font-mono"
          />
          <button
            type="button"
            onClick={() => setShowSecret((v) => !v)}
            aria-label={showSecret ? 'Hide secret' : 'Show secret'}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
          >
            {showSecret ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </span>
      </label>

      <label className="block text-xs font-bold uppercase text-slate-500">
        Webhook secret <span className="normal-case font-medium">(optional)</span>
        <input
          aria-label="Razorpay Webhook Secret"
          type="password"
          value={webhookSecret}
          onChange={(e) => setWebhookSecret(e.target.value)}
          placeholder={
            status?.hasWebhookSecret ? 'A webhook secret is already configured' : 'From Razorpay Dashboard → Webhooks'
          }
          autoComplete="off"
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900 font-mono"
        />
        <span className="block mt-1 normal-case font-medium text-slate-400 text-[11px]">
          Webhook URL: <span className="font-mono">/api/webhook/razorpay</span> — create the webhook in
          Razorpay with the same secret.
        </span>
      </label>

      <button
        type="submit"
        disabled={submitting || loading}
        className="w-full py-3 bg-store-accent text-white rounded-2xl font-black disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Save payment settings'}
      </button>

      {status?.source === 'dashboard' && (
        <button
          type="button"
          onClick={handleClear}
          disabled={submitting}
          className={`w-full py-3 rounded-2xl font-black border-2 transition-colors ${
            confirmClear
              ? 'border-red-600 text-red-600 bg-red-50'
              : 'border-slate-200 text-slate-500 hover:border-slate-300'
          }`}
        >
          {confirmClear ? 'Tap again to remove saved keys' : 'Remove saved keys'}
        </button>
      )}
    </form>
  );
}
