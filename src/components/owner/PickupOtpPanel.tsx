'use client';

import { useEffect, useState } from 'react';
import { getOrderPickupOtp, verifyPickupOtpByOwner } from '@/app/actions/ownerActions';
import { ShieldCheck } from 'lucide-react';

interface PickupOtpPanelProps {
  orderId: string;
}

interface PickupOtpMeta {
  attempts: number;
  lockedUntil: string | null;
  expiresAt: string | null;
}

export default function PickupOtpPanel({ orderId }: PickupOtpPanelProps) {
  const [code, setCode] = useState('');
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState<PickupOtpMeta>({ attempts: 0, lockedUntil: null, expiresAt: null });
  const [locked, setLocked] = useState(false);
  const [displayError, setDisplayError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await getOrderPickupOtp(orderId);
        if (!active || !res.success || !res.data) return;
        const lockedUntil = res.data.lockedUntil ?? null;
        setMeta({
          attempts: res.data.attempts ?? 0,
          lockedUntil,
          expiresAt: res.data.expiresAt ?? null,
        });
        setLocked(!!lockedUntil && new Date(lockedUntil).getTime() > Date.now());
      } catch {
        /* transient — retry next poll */
      }
    };
    poll();
    const interval = setInterval(poll, 5000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [orderId]);

  const submit = async () => {
    if (!/^\d+$/.test(code)) {
      setDisplayError('Enter the code the rider shows you');
      return;
    }
    setBusy(true);
    setDisplayError(null);
    try {
      const res = await verifyPickupOtpByOwner(orderId, code);
      if (res.success) {
        setVerified(true);
      } else {
        const remaining = 'remainingAttempts' in res ? res.remainingAttempts : null;
        setDisplayError(
          res.error
            ? `${res.error}${remaining != null ? ` (${remaining} attempts left)` : ''}`
            : 'Verification failed',
        );
        setCode('');
      }
    } catch {
      setDisplayError('A network error occurred. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  if (verified) {
    return (
      <div className="mt-4 p-4 bg-green-50 border border-green-200 rounded-2xl flex items-center gap-3">
        <ShieldCheck size={20} className="text-green-600" />
        <div>
          <p className="text-sm font-bold text-green-700">Pickup verified</p>
          <p className="text-xs text-green-600">Order released to the rider.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-4 p-4 bg-blue-50 border border-blue-200 rounded-2xl">
      <p className="text-xs font-semibold text-blue-700 uppercase tracking-wider mb-2">
        Verify the rider&apos;s pickup code
      </p>
      <p className="text-xs text-blue-600 mb-2">
        Waiting for the rider to show the code. Type it here to release the order.
      </p>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        aria-label="Owner pickup code"
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
        disabled={locked || busy}
        placeholder="e.g. 24680"
        className="w-full py-3 px-4 bg-white border border-blue-200 rounded-xl text-slate-900 text-center text-2xl tracking-[0.3em] outline-none focus:border-blue-500 disabled:opacity-50"
      />
      {locked && (
        <p className="text-sm text-red-600 font-semibold mt-1">
          Too many wrong codes. Try again shortly.
        </p>
      )}
      {meta.attempts > 0 && !displayError && !locked && (
        <p className="text-xs text-blue-600 mt-1">Wrong attempts: {meta.attempts}</p>
      )}
      {displayError && <p className="text-xs text-red-600 mt-1">{displayError}</p>}
      <button
        onClick={submit}
        disabled={busy || locked}
        className="mt-2 w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold uppercase tracking-wider disabled:opacity-50"
      >
        {busy ? 'Verifying…' : 'Verify'}
      </button>
    </div>
  );
}
