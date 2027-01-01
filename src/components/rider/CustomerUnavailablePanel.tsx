'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle, Clock, Phone } from 'lucide-react';
import {
  recordCustomerArrival,
  recordCustomerCallAttempt,
  startCustomerUnavailableWait,
} from '@/app/actions/riderActions';
import type { CustomerUnavailableCaseSummary } from '@/lib/customerUnavailable';

export interface CustomerUnavailablePanelOrder {
  customer_phone?: string | null;
  customer_arrival_at?: string | null;
  customer_call_attempt_count?: number;
  customer_call_last_attempt_at?: string | null;
  customer_unavailable_case?: CustomerUnavailableCaseSummary | null;
}

interface CustomerUnavailablePanelProps {
  orderId: string;
  riderId: string;
  sessionToken: string;
  serverNow?: string | null;
  customerPhone?: string | null;
  arrivalAt?: string | null;
  attemptCount?: number;
  caseSummary?: CustomerUnavailableCaseSummary | null;
  onRefresh?: () => void;
}

function formatWaitRemaining(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mm = Math.floor(safe / 60);
  const ss = safe % 60;
  return `${mm}:${String(ss).padStart(2, '0')}`;
}

/**
 * #214 rider controls for the customer-unavailable journey: record arrival at
 * the customer location, tap-to-call with a recorded attempt ledger, and start
 * the single DB-clocked 7-minute wait (which raises the urgent restaurant
 * alert). Evidence upload and the guarded declaration live in later tickets.
 */
export default function CustomerUnavailablePanel({
  orderId,
  riderId,
  sessionToken,
  serverNow,
  customerPhone,
  arrivalAt: arrivalAtProp,
  attemptCount: attemptCountProp,
  caseSummary: caseSummaryProp,
  onRefresh,
}: CustomerUnavailablePanelProps) {
  const [arrivalAt, setArrivalAt] = useState<string | null>(arrivalAtProp ?? null);
  const [attemptCount, setAttemptCount] = useState<number>(attemptCountProp ?? 0);
  const [caseSummary, setCaseSummary] = useState<CustomerUnavailableCaseSummary | null>(
    caseSummaryProp ?? null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problemOpen, setProblemOpen] = useState(false);
  const [clockNowMs, setClockNowMs] = useState<number>(() => Date.now());
  const offsetRef = useRef<number>(0);

  useEffect(() => {
    setArrivalAt(arrivalAtProp ?? null);
  }, [arrivalAtProp]);

  useEffect(() => {
    setAttemptCount((prev) => Math.max(prev, attemptCountProp ?? 0));
  }, [attemptCountProp]);

  useEffect(() => {
    setCaseSummary(caseSummaryProp ?? null);
  }, [caseSummaryProp]);

  useEffect(() => {
    if (serverNow) {
      const parsed = Date.parse(serverNow);
      if (Number.isFinite(parsed)) offsetRef.current = parsed - Date.now();
    }
    setClockNowMs(Date.now() + offsetRef.current);
    const id = setInterval(() => setClockNowMs(Date.now() + offsetRef.current), 1000);
    return () => clearInterval(id);
  }, [serverNow]);

  const waitExpiresMs = caseSummary?.wait_expires_at
    ? Date.parse(caseSummary.wait_expires_at)
    : Number.NaN;
  const waitElapsed = Number.isFinite(waitExpiresMs) && clockNowMs >= waitExpiresMs;
  const remainingSeconds = Number.isFinite(waitExpiresMs)
    ? Math.max(0, Math.ceil((waitExpiresMs - clockNowMs) / 1000))
    : 0;
  const waitActive = caseSummary?.status === 'active';
  const declared = caseSummary?.status === 'declared' || caseSummary?.outcome === 'customer_unavailable';
  const resolved = caseSummary?.status === 'resolved';

  const handleArrived = async () => {
    if (busy) return;
    setBusy('arrival');
    setError(null);
    try {
      const res = await recordCustomerArrival(sessionToken, orderId, riderId);
      if (!res.success) {
        setError(res.error || 'Could not record arrival.');
        return;
      }
      setArrivalAt(res.data?.arrivalAt ?? new Date().toISOString());
      onRefresh?.();
    } catch {
      setError('Could not record arrival. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const handleCallTap = () => {
    if (busy) return;
    setBusy('call');
    setError(null);
    void (async () => {
      try {
        const res = await recordCustomerCallAttempt(sessionToken, orderId, riderId);
        if (res.success && res.data) {
          setAttemptCount((prev) => Math.max(prev + 1, res.data?.attemptCount ?? prev + 1));
        } else if (!res.success) {
          setError(res.error || 'Could not record call attempt.');
        }
      } catch {
        setError('Could not record call attempt.');
      } finally {
        setBusy(null);
      }
    })();
  };

  const handleStartWait = async () => {
    if (busy) return;
    setBusy('wait');
    setError(null);
    try {
      const res = await startCustomerUnavailableWait(sessionToken, orderId, riderId);
      if (!res.success || !res.data) {
        setError(res.error || 'Could not start the wait.');
        return;
      }
      setCaseSummary({
        id: res.data.caseId,
        status: res.data.status === 'declared' ? 'declared' : res.data.status === 'resolved' ? 'resolved' : 'active',
        outcome: res.data.outcome,
        wait_started_at: res.data.waitStartedAt,
        wait_expires_at: res.data.waitExpiresAt,
        declared_at: res.data.declaredAt,
        resolved_at: res.data.resolvedAt,
        alert_status: res.data.alertStatus ?? null,
        alert_state: res.data.alertState,
        alert_error: null,
        evidence_available: false,
        evidence_purged: false,
        dispute_status: 'none',
      });
      setProblemOpen(false);
      onRefresh?.();
    } catch {
      setError('Could not start the wait. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  if (resolved) {
    return null;
  }

  if (!arrivalAt) {
    return (
      <div className="mt-4 pt-4 border-t border-[#363636]" data-testid={`customer-unavailable-${orderId}`}>
        <button
          type="button"
          data-testid={`customer-arrived-btn-${orderId}`}
          onClick={() => void handleArrived()}
          disabled={busy === 'arrival'}
          className="w-full py-3 bg-[#252525] border border-[#363636] hover:bg-[#2C2C2C] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
        >
          <CheckCircle size={16} /> {busy === 'arrival' ? 'Recording arrival…' : "I've arrived"}
        </button>
        {error && (
          <p role="alert" data-testid={`customer-unavailable-error-${orderId}`} className="mt-2 text-[11px] text-red-400">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div
      className="mt-4 pt-4 border-t border-[#363636] space-y-3"
      data-testid={`customer-unavailable-${orderId}`}
    >
      <div className="flex items-center gap-2 text-xs font-semibold text-[#3AB757]">
        <CheckCircle size={14} /> Arrived at customer location
      </div>

      <div className="rounded-xl bg-[#252525] border border-[#363636] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-[#9C9C9C] font-medium">Customer phone</span>
          {customerPhone ? (
            <a
              href={`tel:${customerPhone}`}
              data-testid={`customer-call-link-${orderId}`}
              onClick={handleCallTap}
              className="text-[#3AB757] font-bold flex items-center gap-1.5 hover:underline"
            >
              <Phone size={12} /> {customerPhone}
            </a>
          ) : (
            <span className="text-[#696969]">Phone unavailable</span>
          )}
        </div>
        <p data-testid={`customer-attempt-count-${orderId}`} className="text-[11px] text-[#9C9C9C]">
          Call attempts: {attemptCount}
        </p>
      </div>

      {!caseSummary && (
        <div>
          {!problemOpen ? (
            <button
              type="button"
              data-testid={`customer-problem-btn-${orderId}`}
              onClick={() => setProblemOpen(true)}
              className="w-full py-3 bg-[#252525] border border-[#363636] hover:bg-[#2C2C2C] text-[#E23744] rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2"
            >
              <AlertCircle size={16} /> Problem
            </button>
          ) : (
            <div className="space-y-2">
              <button
                type="button"
                data-testid={`customer-unavailable-action-btn-${orderId}`}
                onClick={() => void handleStartWait()}
                disabled={busy === 'wait' || attemptCount < 1}
                className="w-full py-3 bg-[#252525] border border-[#E23744]/50 hover:bg-[#2C2C2C] text-[#E23744] rounded-xl font-semibold uppercase tracking-wider text-xs disabled:opacity-50"
              >
                {busy === 'wait' ? 'Starting wait…' : 'Customer unavailable'}
              </button>
              {attemptCount < 1 && (
                <p className="text-[11px] text-[#9C9C9C]">
                  Tap the customer phone number to record at least one call attempt first.
                </p>
              )}
              <button
                type="button"
                onClick={() => setProblemOpen(false)}
                className="w-full py-2 text-[11px] text-[#9C9C9C]"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {caseSummary && waitActive && (
        <div className="rounded-xl bg-[#252525] border border-[#363636] p-3 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold">
            <span className="text-[#9C9C9C] flex items-center gap-1.5">
              <Clock size={12} /> Wait
            </span>
            <span data-testid={`customer-wait-countdown-${orderId}`} className="text-white font-mono">
              {waitElapsed ? 'Wait complete' : formatWaitRemaining(remainingSeconds)}
            </span>
          </div>
          <p
            data-testid={`customer-alert-status-${orderId}`}
            className={`text-[11px] ${
              caseSummary.alert_state === 'sent'
                ? 'text-[#3AB757]'
                : caseSummary.alert_state === 'queued'
                  ? 'text-amber-400'
                  : 'text-[#E23744]'
            }`}
          >
            {caseSummary.alert_state === 'sent'
              ? 'Restaurant alert sent'
              : caseSummary.alert_state === 'queued'
                ? 'Restaurant alert queued'
                : 'Alert not sent — call the restaurant'}
          </p>
          <p className="text-[11px] text-[#9C9C9C]">
            You can still deliver the order while waiting.
          </p>
        </div>
      )}

      {caseSummary && waitActive && waitElapsed && (
        <p data-testid={`customer-wait-elapsed-${orderId}`} className="text-[11px] text-[#9C9C9C]">
          Wait complete. Keep trying to reach the customer or contact the restaurant.
        </p>
      )}

      {declared && (
        <p data-testid={`customer-declared-${orderId}`} className="text-xs font-semibold text-[#3AB757]">
          Declared customer unavailable — return the food to the restaurant.
        </p>
      )}

      {error && (
        <p role="alert" data-testid={`customer-unavailable-error-${orderId}`} className="text-[11px] text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
