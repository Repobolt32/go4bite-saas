"use client";

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { requestRecoveryOtp, verifyRecoveryOtp } from '@/app/actions/recoveryActions';
import { readCustomerCache } from '@/lib/customerCache';

export interface TrackRecoveryFormProps {
  tenantId: string | null;
  enabled?: boolean;
  suggestedPhone?: string;
  resendCooldownSeconds?: number;
}

type RecoveryStep = 'idle' | 'phone' | 'code';

const DEFAULT_SEND_ERROR =
  "Couldn't send a WhatsApp code. Try again or call the restaurant.";
const DEFAULT_VERIFY_ERROR = 'Invalid or expired code.';

function TrackRecoveryInteractive({
  tenantId,
  suggestedPhone,
  resendCooldownSeconds = 60,
}: Omit<TrackRecoveryFormProps, 'enabled'>) {
  const router = useRouter();
  const [step, setStep] = useState<RecoveryStep>('idle');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [emptyMessage, setEmptyMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const hasEditedPhoneRef = useRef(false);

  useEffect(() => {
    if (hasEditedPhoneRef.current) return;
    const candidate = suggestedPhone?.trim() || readCustomerCache(tenantId)?.phone?.trim() || '';
    setPhone(candidate);
  }, [suggestedPhone, tenantId]);

  const isCoolingDown = cooldown > 0;
  useEffect(() => {
    if (!isCoolingDown) return;
    const interval = setInterval(() => {
      setCooldown((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [isCoolingDown]);

  const sendOtp = async () => {
    if (submitting) return;
    setError(null);
    setEmptyMessage(null);
    setSubmitting(true);
    try {
      const result = await requestRecoveryOtp(phone);
      if (!result.success) {
        setError(result.error || DEFAULT_SEND_ERROR);
        return;
      }
      setStep('code');
      setCode('');
      setCooldown(Math.max(0, Math.floor(resendCooldownSeconds)));
    } catch {
      setError(DEFAULT_SEND_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const handlePhoneSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    await sendOtp();
  };

  const handleVerifySubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setEmptyMessage(null);
    setSubmitting(true);
    try {
      const result = await verifyRecoveryOtp(phone, code);
      if (!result.success) {
        setError(result.error || DEFAULT_VERIFY_ERROR);
        return;
      }
      if (result.data && result.data.length > 0) {
        router.refresh();
        return;
      }
      setEmptyMessage('No orders found for this number.');
    } catch {
      setError(DEFAULT_VERIFY_ERROR);
    } finally {
      setSubmitting(false);
    }
  };

  const handleChangeNumber = () => {
    if (submitting) return;
    setStep('phone');
    setCode('');
    setError(null);
    setEmptyMessage(null);
    setCooldown(0);
  };

  return (
    <div className="w-full mt-6 bg-white rounded-bento p-6 shadow-xl shadow-primary/20 border border-gray-100 text-left">
      <p className="text-sm font-bold text-gray-700 mb-2">Can&apos;t see your order?</p>

      {step === 'idle' && (
        <div className="space-y-3">
          <p className="text-sm text-gray-500">
            Verify your phone number on WhatsApp to view recent orders from this device.
          </p>
          <button
            type="button"
            onClick={() => setStep('phone')}
            className="w-full py-3 px-4 rounded-xl border border-primary/30 text-primary font-bold text-sm hover:bg-primary/5 transition-colors"
          >
            Find my orders
          </button>
        </div>
      )}

      {step === 'phone' && (
        <form onSubmit={handlePhoneSubmit} className="space-y-3">
          <div>
            <label htmlFor="recovery-phone" className="block text-xs font-semibold text-gray-600 mb-1">
              Phone number
            </label>
            <input
              id="recovery-phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="Phone number"
              value={phone}
              onChange={(e) => {
                hasEditedPhoneRef.current = true;
                setPhone(e.target.value);
              }}
              className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
            />
          </div>

          <p className="text-xs text-gray-500">We&apos;ll send a 6-digit code on WhatsApp.</p>

          {error && (
            <p role="alert" className="text-xs font-medium text-red-600">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 px-4 bg-primary text-white rounded-xl font-bold text-sm hover:opacity-95 transition-opacity disabled:opacity-60"
          >
            {submitting ? 'Sending...' : 'Send code on WhatsApp'}
          </button>
        </form>
      )}

      {step === 'code' && (
        <form onSubmit={handleVerifySubmit} className="space-y-3">
          <div>
            <label htmlFor="recovery-otp" className="block text-xs font-semibold text-gray-600 mb-1">
              6-digit verification code
            </label>
            <input
              id="recovery-otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="6-digit code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-gray-200 text-sm text-gray-900 tracking-widest focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
            />
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-red-600">
              {error}
            </p>
          )}

          {emptyMessage && (
            <p role="status" className="text-xs font-medium text-gray-600">
              {emptyMessage}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 px-4 bg-primary text-white rounded-xl font-bold text-sm hover:opacity-95 transition-opacity disabled:opacity-60"
          >
            {submitting ? 'Verifying...' : 'Verify'}
          </button>

          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              disabled={cooldown > 0 || submitting}
              onClick={sendOtp}
              className="text-xs font-semibold text-primary disabled:text-gray-400"
            >
              {cooldown > 0 ? `Resend code (${cooldown}s)` : 'Resend code'}
            </button>

            <button
              type="button"
              disabled={submitting}
              onClick={handleChangeNumber}
              className="text-xs font-semibold text-gray-500 hover:text-gray-700 disabled:opacity-50"
            >
              Change number
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export default function TrackRecoveryForm({
  enabled = false,
  tenantId,
  suggestedPhone,
  resendCooldownSeconds = 60,
}: TrackRecoveryFormProps) {
  if (!enabled) {
    return (
      <div className="w-full mt-6 bg-white rounded-bento p-6 shadow-xl shadow-primary/20 border border-gray-100">
        <p className="text-sm font-bold text-gray-700 mb-2">Can&apos;t see your order?</p>
        <p className="text-sm text-gray-500">
          For your security, orders can only be opened on the device you ordered from. If
          you&apos;re on a new device, please call the restaurant.
        </p>
      </div>
    );
  }

  return (
    <TrackRecoveryInteractive
      key={tenantId}
      tenantId={tenantId}
      suggestedPhone={suggestedPhone}
      resendCooldownSeconds={resendCooldownSeconds}
    />
  );
}
