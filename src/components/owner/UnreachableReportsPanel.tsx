'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, PhoneOff, UserCheck, DoorOpen, XCircle } from 'lucide-react';
import {
  getOpenUnreachableReports,
  ownerMarkCustomerReached,
  ownerAuthorizeLeaveAtDoor,
  ownerCancelUnreachableStop,
  ownerResolveUnreachableManually,
  type OpenUnreachableReport,
} from '@/app/actions/ownerActions';
import { useToast } from '@/components/ui/ToastProvider';
import CustomerUnavailableCasePanel from './CustomerUnavailableCasePanel';

function deadlineLabel(iso: string | null): string {
  if (!iso) return 'No deadline (batch survivor first)';
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return 'No deadline';
  const remaining = Math.max(0, Math.ceil((ms - Date.now()) / 1000));
  if (remaining === 0) return 'Due now';
  return `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')} left`;
}

/**
 * #214 owner alert: informational, tenant-scoped, and non-blocking. The
 * 7-minute customer-unavailable wait no longer auto-cancels the order by time;
 * every action here is an audited override.
 */
export default function UnreachableReportsPanel() {
  const { push } = useToast();
  const [reports, setReports] = useState<OpenUnreachableReport[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    try {
      const res = await getOpenUnreachableReports();
      if (res.success && res.data) setReports(res.data);
    } catch {
      // Advisory only.
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 15000);
    return () => clearInterval(timer);
  }, [refresh]);

  const run = async (key: string, fn: () => Promise<{ success: boolean; error?: string }>, ok: string) => {
    setBusy(key);
    try {
      const res = await fn();
      if (!res.success) {
        push(res.error || 'Action failed', 'error');
      } else {
        push(ok, 'success');
        await refresh();
      }
    } finally {
      setBusy(null);
    }
  };

  if (reports.length === 0) return null;

  return (
    <section aria-label="Customer unreachable alerts">
      <h3 className="text-sm font-semibold text-amber-600 uppercase tracking-[0.08em] mb-4 flex items-center gap-3">
        <AlertTriangle size={16} /> Customer unreachable ({reports.length})
      </h3>
      <div className="flex flex-col gap-3">
        {reports.map((report) => {
          const reason = reasons[report.id] ?? '';
          const prepaid = report.paymentMethod !== 'cod';
          return (
            <div
              key={report.id}
              className="rounded-2xl border border-amber-200 bg-amber-50 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-bold text-amber-900">
                  {report.reportKind === 'refused' ? 'Customer refused' : 'Customer unreachable'}
                  {report.batchIndex ? ` · stop ${report.batchIndex}` : ''} ·{' '}
                  {report.customerPhone ?? 'phone unavailable'}
                </div>
                <div className="text-xs font-bold text-amber-700">
                  {deadlineLabel(report.cancelDueAt)}
                </div>
              </div>
              <div className="text-xs text-amber-800">
                {report.customerName ?? 'Customer'} · {report.paymentMethod === 'cod' ? 'COD' : 'Prepaid'} ·
                delivery fee ₹{report.deliveryFee ?? 0} · rider {report.riderId.slice(0, 8)}
                {report.retryCallAt ? ' · retry called' : ''}
              </div>

              <div className="flex flex-wrap gap-2">
                {prepaid && (
                  <button
                    type="button"
                    disabled={busy != null}
                    onClick={() =>
                      run(
                        `reached-${report.id}`,
                        () => ownerMarkCustomerReached(report.orderId),
                        'Report resolved — customer reached',
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 disabled:opacity-50"
                  >
                    <UserCheck size={14} /> Customer reached
                  </button>
                )}
                {prepaid && (
                  <button
                    type="button"
                    disabled={busy != null}
                    onClick={() =>
                      run(
                        `leave-${report.id}`,
                        () => ownerAuthorizeLeaveAtDoor(report.orderId),
                        'Leave at door authorized',
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-2 text-xs font-bold text-slate-700 border border-slate-200 disabled:opacity-50"
                  >
                    <DoorOpen size={14} /> Authorize leave at door
                  </button>
                )}
                {report.reportKind === 'unreachable' && (
                  <button
                    type="button"
                    disabled={busy != null || reason.trim().length < 3}
                    onClick={() =>
                      run(
                        `cancel-${report.id}`,
                        () => ownerCancelUnreachableStop(report.orderId, reason.trim()),
                        'Unreachable stop cancelled',
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-2 text-xs font-bold text-red-600 border border-red-200 disabled:opacity-50"
                  >
                    <PhoneOff size={14} /> Cancel stop
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy != null || reason.trim().length < 3}
                  onClick={() =>
                    run(
                      `manual-${report.id}`,
                      () =>
                        ownerResolveUnreachableManually(report.orderId, {
                          kind: report.reportKind,
                          reason: reason.trim(),
                        }),
                      'Case resolved manually',
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-2 text-xs font-bold text-slate-700 border border-slate-200 disabled:opacity-50"
                >
                  <XCircle size={14} /> Resolve manually
                </button>
              </div>

              {report.waitStartedAt && (
                <CustomerUnavailableCasePanel orderId={report.orderId} />
              )}

              <input
                type="text"
                aria-label={`Resolution reason for order ${report.orderId}`}
                placeholder="Reason (required for cancel/manual resolve)"
                value={reason}
                onChange={(e) =>
                  setReasons((prev) => ({ ...prev, [report.id]: e.target.value }))
                }
                className="w-full rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs text-slate-800"
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
