'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getOrderReturnOtp } from '@/app/actions/returnOtpActions';

interface ReturnOtpPanelProps {
  orderId: string;
}

/**
 * Part C: owner-side handback code. Shows the single current Return Code with
 * its remaining-seconds countdown, and re-fetches when the TTL expires.
 */
export default function ReturnOtpPanel({ orderId }: ReturnOtpPanelProps) {
  const [otp, setOtp] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const inFlightRef = useRef(false);
  const orderRef = useRef(orderId);
  const refreshedForRef = useRef<number | null>(null);

  useEffect(() => {
    orderRef.current = orderId;
    setOtp(null);
    setExpiresAt(null);
    setAttempts(0);
    refreshedForRef.current = null;
  }, [orderId]);

  const load = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const res = await getOrderReturnOtp(orderRef.current);
      if (res.success && res.data) {
        setOtp(res.data.otp ?? null);
        setExpiresAt(res.data.expiresAt ?? null);
        setAttempts(res.data.attempts ?? 0);
        refreshedForRef.current = null;
      }
    } catch {
      /* transient — retry next poll/expiry tick */
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 5000);
    return () => clearInterval(poll);
  }, [orderId, load]);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  const expiresMs = expiresAt ? new Date(expiresAt).getTime() : NaN;
  const hasExpiry = Number.isFinite(expiresMs);
  const secsLeft = hasExpiry ? Math.max(0, Math.ceil((expiresMs - now) / 1000)) : 0;

  useEffect(() => {
    if (!hasExpiry || secsLeft > 0) return;
    if (refreshedForRef.current === expiresMs) return;
    refreshedForRef.current = expiresMs;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const refresh = async () => {
      if (inFlightRef.current) {
        retryTimer = setTimeout(refresh, 1000);
        return;
      }
      inFlightRef.current = true;
      try {
        const res = await getOrderReturnOtp(orderRef.current);
        if (cancelled) return;
        if (res.success && res.data) {
          setOtp(res.data.otp ?? null);
          setExpiresAt(res.data.expiresAt ?? null);
          setAttempts(res.data.attempts ?? 0);
          refreshedForRef.current = null;
          const nextExpiryMs = res.data.expiresAt
            ? new Date(res.data.expiresAt).getTime()
            : NaN;
          if (Number.isFinite(nextExpiryMs) && nextExpiryMs <= Date.now()) {
            retryTimer = setTimeout(refresh, 2000);
          }
        } else {
          retryTimer = setTimeout(refresh, 2000);
        }
      } catch {
        if (!cancelled) retryTimer = setTimeout(refresh, 2000);
      } finally {
        inFlightRef.current = false;
      }
    };

    void refresh();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [hasExpiry, secsLeft, expiresMs]);

  if (!otp) return null;

  return (
    <div
      className="flex-1 min-w-0 min-h-[46px] h-full px-3 rounded-lg bg-white border border-[#E5E7EB] flex flex-col justify-center gap-0.5 text-xs text-[#1F2937]"
      data-testid="return-otp-panel"
    >
      <div className="flex items-center gap-1.5">
        <span className="font-semibold whitespace-nowrap">Return Code:</span>
        <span
          data-testid="return-otp-code"
          className="font-bold tracking-wide tabular-nums"
        >
          {otp}
        </span>
        {hasExpiry && (
          <span className="ml-auto text-[10px] font-semibold tabular-nums text-[#6B7280]">
            {secsLeft}s
          </span>
        )}
      </div>
      {attempts > 0 && (
        <span className="text-[10px] font-medium text-[#6B7280]">
          Wrong attempts: {attempts}
        </span>
      )}
    </div>
  );
}
