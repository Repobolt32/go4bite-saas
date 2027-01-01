'use client';

import { useEffect, useState } from 'react';
import { Phone, PhoneOff, UserCheck, DoorOpen, RefreshCw, XCircle } from 'lucide-react';
import {
  recordCustomerCall,
  reportCustomerUnreachable,
  markCustomerReachedByRider,
  recordUnreachableRetry,
  deliverLeaveAtDoor,
} from '@/app/actions/riderActions';

export interface ActiveUnreachableReport {
  id: string;
  report_kind: string | null;
  status: string | null;
  first_call_at: string | null;
  reported_at: string | null;
  retry_call_at: string | null;
  cancel_due_at: string | null;
  leave_at_door_authorized_at: string | null;
}

export interface UnreachableOrder {
  id: string;
  order_status: string | null;
  batch_id?: string | null;
  batch_index?: number | null;
  payment_method?: string | null;
  leave_at_door_enabled?: boolean | null;
  unreachable_report?: ActiveUnreachableReport | null;
}

interface Props {
  order: UnreachableOrder;
  riderId: string;
  sessionToken: string;
  survivorDelivered: boolean;
  onRefresh: () => void;
}

function secondsUntil(iso: string | null): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.ceil((ms - Date.now()) / 1000));
}

/**
 * S3 rider controls: an audited call tap, a separate unreachable/refused
 * report, reached, the batch retry, and leave-at-door. #214 retired the automatic
 * time-based cancel: elapsed waits no longer cancel the order; the restaurant
 * reviews the case. Kept for batch/refused/leave-at-door legacy paths.
 */
export default function UnreachableControls({
  order,
  riderId,
  sessionToken,
  survivorDelivered,
  onRefresh,
}: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);

  const report = order.unreachable_report ?? null;
  const isOpen = report?.status === 'open';
  const prepaid = order.payment_method !== 'cod';
  const leaveAtDoorAllowed =
    prepaid && (order.leave_at_door_enabled === true || Boolean(report?.leave_at_door_authorized_at));
  const isBatchFirstStop = Boolean(order.batch_id) && order.batch_index === 1;

  useEffect(() => {
    setRemaining(secondsUntil(report?.cancel_due_at ?? null));
    if (!report?.cancel_due_at) return;
    const timer = setInterval(() => {
      setRemaining(secondsUntil(report.cancel_due_at));
    }, 1000);
    return () => clearInterval(timer);
  }, [report?.cancel_due_at]);

  const run = async (key: string, fn: () => Promise<{ success: boolean; error?: string }>) => {
    setBusy(key);
    setMessage(null);
    try {
      const res = await fn();
      if (!res.success) {
        setMessage(res.error || 'Something went wrong. Try again.');
        return false;
      }
      onRefresh();
      return true;
    } catch {
      setMessage('Something went wrong. Try again.');
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (order.order_status !== 'out_for_delivery') return null;

  return (
    <div className="mt-3 rounded-xl border border-[#363636] bg-[#242424] p-3 space-y-2">
      <p className="text-[10px] font-bold uppercase tracking-wider text-[#9C9C9C]">
        Customer contact
      </p>

      {message && (
        <p role="alert" className="text-[11px] font-semibold text-amber-400">
          {message}
        </p>
      )}

      {!isOpen && (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            data-testid={`unreachable-call-${order.id}`}
            disabled={busy != null}
            onClick={() =>
              run('call', () => recordCustomerCall(sessionToken, order.id, riderId))
            }
            className="py-3 rounded-lg bg-[#252525] border border-[#363636] text-white text-[11px] font-bold uppercase tracking-wider flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {busy === 'call' ? <RefreshCw size={14} className="animate-spin" /> : <Phone size={14} />}
            Call customer
          </button>
          <button
            type="button"
            data-testid={`unreachable-report-${order.id}`}
            disabled={busy != null}
            onClick={() =>
              run('report', () =>
                reportCustomerUnreachable(sessionToken, order.id, riderId, 'unreachable'),
              )
            }
            className="py-3 rounded-lg bg-[#E23744]/10 border border-[#E23744]/30 text-[#E23744] text-[11px] font-bold uppercase tracking-wider flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <PhoneOff size={14} /> Can&apos;t reach
          </button>
          <button
            type="button"
            data-testid={`unreachable-refused-${order.id}`}
            disabled={busy != null}
            onClick={() =>
              run('refused', () =>
                reportCustomerUnreachable(sessionToken, order.id, riderId, 'refused'),
              )
            }
            className="col-span-2 py-2 rounded-lg bg-transparent border border-[#363636] text-[#9C9C9C] text-[10px] font-bold uppercase tracking-wider flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <XCircle size={12} /> Customer refused the order
          </button>
        </div>
      )}

      {isOpen && (
        <div className="space-y-2">
          {report?.report_kind === 'refused' ? (
            <p className="text-[11px] font-semibold text-white">
              Refusal reported. The restaurant will resolve it.
            </p>
          ) : (
            <p className="text-[11px] font-semibold text-white">
              {report?.cancel_due_at
                ? remaining != null && remaining > 0
                  ? `Waiting for the customer · ${Math.floor(remaining / 60)}:${String(
                      remaining % 60,
                    ).padStart(2, '0')}`
                  : 'Wait elapsed — the restaurant will review this order.'
                : isBatchFirstStop
                  ? 'Continue to stop 2 first. Retry stop 1 afterwards.'
                  : 'Reported. The restaurant has been notified.'}
            </p>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              data-testid={`unreachable-reached-${order.id}`}
              disabled={busy != null}
              onClick={() =>
                run('reached', () => markCustomerReachedByRider(sessionToken, order.id, riderId))
              }
              className="py-3 rounded-lg bg-[#3AB757]/10 border border-[#3AB757]/30 text-[#3AB757] text-[11px] font-bold uppercase tracking-wider flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <UserCheck size={14} /> Customer reached
            </button>
            {leaveAtDoorAllowed && (
              <button
                type="button"
                data-testid={`unreachable-leave-${order.id}`}
                disabled={busy != null}
                onClick={() => run('leave', () => deliverLeaveAtDoor(sessionToken, order.id, riderId))}
                className="py-3 rounded-lg bg-[#252525] border border-[#363636] text-white text-[11px] font-bold uppercase tracking-wider flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <DoorOpen size={14} /> Leave at door
              </button>
            )}
          </div>

          {isBatchFirstStop && survivorDelivered && report?.report_kind !== 'refused' && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid={`unreachable-retry-${order.id}`}
                disabled={busy != null}
                onClick={() =>
                  run('retry', () =>
                    recordCustomerCall(sessionToken, order.id, riderId, { retry: true }),
                  )
                }
                className="py-3 rounded-lg bg-[#252525] border border-[#363636] text-white text-[11px] font-bold uppercase tracking-wider flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Phone size={14} /> Retry call
              </button>
              <button
                type="button"
                data-testid={`unreachable-finalize-${order.id}`}
                disabled={busy != null}
                onClick={() =>
                  run('finalize', () =>
                    recordUnreachableRetry(sessionToken, order.id, riderId, false),
                  )
                }
                className="py-3 rounded-lg bg-[#E23744]/10 border border-[#E23744]/30 text-[#E23744] text-[11px] font-bold uppercase tracking-wider flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <PhoneOff size={14} /> Still unreachable
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
