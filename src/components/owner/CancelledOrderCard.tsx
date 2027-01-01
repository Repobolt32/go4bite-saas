'use client';

import { useState } from 'react';
import { Bike, ChevronDown, FileText, MapPin, User, X } from 'lucide-react';
import type { CancelledOrder, CancelledReturn } from '@/lib/cancelledOrdersRead';
import { formatFriendlyId } from '@/lib/formatFriendlyId';
import ReturnOtpPanel from './ReturnOtpPanel';
import ReturnControl from './ReturnControl';
import CustomerUnavailableCasePanel from './CustomerUnavailableCasePanel';
import { DEFAULT_RETURN_FORCE_CLOSE_MINUTES } from '@/lib/returnPolicy';

interface CancelledOrderCardProps {
  order: CancelledOrder;
  returnRow?: CancelledReturn;
  highlighted?: boolean;
  onReturnResolved?: () => void;
  forceCloseMinutes?: number;
}

const CANCELLED_BY_LABELS: Record<string, string> = {
  customer: 'Customer cancelled',
  customer_unreachable: 'Customer unreachable',
  owner: 'Restaurant cancelled',
  admin: 'Admin cancelled',
  auto: 'Auto-cancelled (timeout)',
};

export function getCancelledSourceLabel(cancelledBy: string | null | undefined): string {
  if (!cancelledBy) return 'Cancelled';
  return CANCELLED_BY_LABELS[cancelledBy] ?? 'Cancelled';
}

type RefundOrderFields = Pick<
  CancelledOrder,
  | 'payment_method'
  | 'payment_status'
  | 'refund_status'
  | 'refunded_amount'
  | 'cancellation_refund_amount'
>;

export interface RefundFooterTokens {
  refund: 'REFUND' | 'NO REFUND';
  state:
    | 'QUEUED'
    | 'SUCCEEDED'
    | 'FAILED'
    | 'PROCESSING'
    | 'COD'
    | 'NOT CAPTURED'
    | 'NONE DUE';
  amount: number | null;
  method: string | null;
}

export function getRefundFooterTokens(order: RefundOrderFields): RefundFooterTokens {
  if (order.payment_method === 'cod') {
    return { refund: 'NO REFUND', state: 'COD', amount: null, method: null };
  }

  const owed = Number(order.cancellation_refund_amount ?? 0);
  const refunded = Number(order.refunded_amount ?? 0);
  const paymentStatus = (order.payment_status ?? '').toLowerCase();
  const refundStatus = (order.refund_status ?? '').toLowerCase();

  if (paymentStatus === 'refunded' || refundStatus === 'refunded') {
    const settled = refunded > 0 ? refunded : owed;
    return { refund: 'REFUND', state: 'SUCCEEDED', amount: settled, method: 'Paid online' };
  }

  if (refundStatus === 'failed' || paymentStatus === 'refund_failed') {
    return { refund: 'REFUND', state: 'FAILED', amount: owed, method: 'Paid online' };
  }

  if (paymentStatus === 'refund_processing' || refundStatus === 'processing') {
    return { refund: 'REFUND', state: 'PROCESSING', amount: owed, method: 'Paid online' };
  }

  const explicitRefundPending =
    paymentStatus === 'requires_refund' ||
    paymentStatus === 'paid' ||
    refundStatus === 'pending' ||
    refundStatus === 'requires_refund';
  // Online orders cancelled before capture keep their refundable entitlement
  // on the row so a late capture can be refunded, but nothing is owed yet.
  const notCaptured = paymentStatus === 'pending' || paymentStatus === 'failed';
  const owesRefund = explicitRefundPending || (owed > 0 && !notCaptured);
  if (owesRefund) {
    return { refund: 'REFUND', state: 'QUEUED', amount: owed, method: 'Paid online' };
  }

  if (notCaptured) {
    return { refund: 'NO REFUND', state: 'NOT CAPTURED', amount: null, method: null };
  }

  return { refund: 'NO REFUND', state: 'NONE DUE', amount: null, method: 'Paid online' };
}

/** Compact plain-text form used by the read-only All Orders table. */
export function formatRefundFooter(order: RefundOrderFields): string {
  const tokens = getRefundFooterTokens(order);
  switch (tokens.state) {
    case 'COD':
      return 'NO REFUND DUE (COD)';
    case 'SUCCEEDED':
      return `REFUNDED (₹${tokens.amount ?? 0}) • Paid online`;
    case 'FAILED':
      return `REFUND FAILED (₹${tokens.amount ?? 0}) • Paid online`;
    case 'PROCESSING':
      return `REFUND PROCESSING (₹${tokens.amount ?? 0}) • Paid online`;
    case 'QUEUED':
      return `REFUND QUEUED (₹${tokens.amount ?? 0}) • Paid online`;
    case 'NOT CAPTURED':
      return 'NO REFUND DUE • Online payment not captured';
    case 'NONE DUE':
      return 'NO REFUND DUE • Paid online';
  }
}

export default function CancelledOrderCard({
  order,
  returnRow,
  highlighted = false,
  onReturnResolved,
  forceCloseMinutes = DEFAULT_RETURN_FORCE_CLOSE_MINUTES,
}: CancelledOrderCardProps) {
  const isCase1 = returnRow?.status === 'pending';
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [sourceOpen, setSourceOpen] = useState(true);

  const riderName = order.riders?.name || 'Rider';
  const riderPhone = order.riders?.phone || order.rider_phone || '—';
  const refundFooter = getRefundFooterTokens(order);
  const cancelSource = getCancelledSourceLabel(order.cancelled_by);
  const cancelReason = order.cancel_reason?.trim() || 'No reason provided';

  return (
    <div
      data-testid="cancelled-order-card"
      data-order-id={order.id}
      data-friendly-id={order.friendly_id ?? ''}
      data-highlighted={highlighted ? 'true' : 'false'}
      data-case={isCase1 ? '1' : '2'}
      className={`scroll-m-28 rounded-xl overflow-hidden border-2 transition-all ${
        highlighted
          ? 'border-[#E61D49] bg-rose-50/30 ring-2 ring-[#E61D49]'
          : 'border-[#E5E7EB] bg-white'
      }`}
    >
      <div className="bg-[#8E1F3D] px-4 py-3.5 text-white">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono font-extrabold text-base tracking-tight min-w-0">
            {formatFriendlyId(order.friendly_id, order.id)}
            <span className="ml-2 font-sans text-xs font-bold uppercase tracking-[0.12em] text-white/95">
              • CANCELLED
            </span>
          </span>
          <span
            data-testid="cancelled-status-pill"
            className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide shrink-0 bg-[#F6D9DE] text-[#8E1F3D]"
          >
            {isCase1 ? 'RETURN PENDING' : 'CANCELLED'}
          </span>
        </div>
      </div>

      <div className="p-4 space-y-3">
        <div className="rounded-lg border border-[#E5E7EB] bg-white overflow-hidden">
          <button
            type="button"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((prev) => !prev)}
            className="w-full flex items-center justify-between gap-2 px-3.5 py-3 text-sm font-semibold text-[#1F2937]"
          >
            <span className="flex items-center gap-2 min-w-0">
              <FileText size={16} className="shrink-0 text-[#6B7280]" />
              <span>Order details</span>
            </span>
            <span className="flex items-center gap-2 shrink-0">
              <span className="font-mono font-bold tabular-nums text-[#1F2937]">
                ₹{Number(order.total_amount ?? 0)}
              </span>
              <ChevronDown
                size={16}
                className={`text-[#6B7280] transition-transform ${detailsOpen ? 'rotate-180' : ''}`}
              />
            </span>
          </button>
          {detailsOpen && (
            <div className="border-t border-[#E5E7EB] px-3.5 py-2.5 space-y-2 text-xs text-[#1F2937]">
              <div className="flex flex-wrap items-center gap-1.5">
                <User size={14} className="shrink-0 text-[#6B7280]" />
                <span>
                  {order.customer_name}
                  {order.customer_phone ? ` • ${order.customer_phone}` : ''}
                </span>
              </div>
              <div className="flex items-start gap-1.5">
                <MapPin size={14} className="shrink-0 mt-0.5 text-[#6B7280]" />
                <span className="break-words">{order.delivery_address}</span>
              </div>
              {order.items.length > 0 && (
                <ul className="space-y-1">
                  {order.items.map((item) => {
                    const unitPrice = item.price ?? item.price_at_order;
                    const linePrice =
                      typeof unitPrice === 'number' && Number.isFinite(unitPrice)
                        ? unitPrice * item.quantity
                        : null;
                    return (
                      <li
                        key={item.id ?? `${item.name}-${item.quantity}`}
                        className="flex items-center justify-between gap-2"
                      >
                        <span className="min-w-0 break-words">
                          {item.quantity}x {item.name}
                        </span>
                        {linePrice !== null && (
                          <span className="font-medium tabular-nums shrink-0">₹{linePrice}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="flex items-center justify-end gap-2 border-t border-[#E5E7EB] pt-2 font-bold">
                <span>Total: ₹{Number(order.total_amount ?? 0)}</span>
              </div>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[#E5E7EB] bg-white overflow-hidden">
          <button
            type="button"
            aria-expanded={sourceOpen}
            onClick={() => setSourceOpen((prev) => !prev)}
            className="w-full flex items-center justify-between gap-2 px-3.5 py-3 text-sm font-semibold text-[#1F2937]"
          >
            <span className="flex items-center gap-2 min-w-0">
              <X size={16} className="shrink-0 text-[#6B7280]" />
              <span>Cancel Source &amp; Reason</span>
            </span>
            <ChevronDown
              size={16}
              className={`shrink-0 text-[#6B7280] transition-transform ${
                sourceOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
          {sourceOpen && (
            <div className="border-t border-[#E5E7EB] px-3.5 py-2.5 space-y-1.5 text-xs text-[#1F2937]">
              <div>
                <span className="font-semibold">Source: </span>
                {cancelSource}
              </div>
              <div>
                <span className="font-semibold">Reason: </span>
                {order.cancel_reason?.trim() ? (
                  <span>{cancelReason}</span>
                ) : (
                  <span className="text-[#6B7280]">{cancelReason}</span>
                )}
              </div>
            </div>
          )}
        </div>

        {order.cancelled_by === 'customer_unreachable' && (
          <CustomerUnavailableCasePanel orderId={order.id} />
        )}

        {isCase1 && (
          <>
            <div
              data-testid="cancelled-rider-status"
              className="flex items-center gap-2.5 rounded-lg border border-[#F2D6B8] bg-[#FBF4EC] px-3.5 py-2.5 text-xs text-[#1F2937]"
            >
              <Bike size={18} className="shrink-0 text-[#B04113]" />
              <div className="min-w-0">
                <p className="font-semibold text-[#B04113]">Rider Status</p>
                <p className="mt-0.5 font-medium text-[#7A3A18] break-words">
                  Rider: {riderName} ({riderPhone}) • Returning items
                </p>
              </div>
            </div>
            <ReturnControl
              orderId={order.id}
              maxPenalty={Number(order.cancellation_refund_amount ?? 0)}
              returnCreatedAt={returnRow?.created_at ?? null}
              codeSlot={<ReturnOtpPanel orderId={order.id} />}
              onDone={onReturnResolved}
              forceCloseMinutes={forceCloseMinutes}
              onOpenPenalty={() => {
                setDetailsOpen(false);
                setSourceOpen(false);
              }}
            />
          </>
        )}
      </div>

      <div
        data-testid="cancelled-refund-footer"
        className="bg-[#8E1F3D] px-4 py-3 text-xs font-semibold tracking-wide text-white flex flex-wrap items-center gap-2"
      >
        <span>PAYMENT STATUS:</span>{' '}
        <span
          data-testid="cancelled-refund-status"
          className="inline-flex flex-wrap items-center gap-1.5"
        >
          <span
            data-testid="cancelled-refund-label"
            className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide bg-[#F6D9DE] text-[#8E1F3D]"
          >
            {refundFooter.refund}
          </span>{' '}
          <span aria-hidden="true" className="font-bold">
            :
          </span>{' '}
          <span
            data-testid="cancelled-refund-state"
            className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide bg-[#F6D9DE] text-[#8E1F3D]"
          >
            {refundFooter.state}
          </span>
        </span>
        {refundFooter.amount !== null && (
          <>
            {' '}
            <span data-testid="cancelled-refund-amount" className="tabular-nums">
              (₹{refundFooter.amount})
            </span>
          </>
        )}
        {refundFooter.method && (
          <>
            {' '}
            <span data-testid="cancelled-refund-method">• {refundFooter.method}</span>
          </>
        )}
      </div>
    </div>
  );
}
