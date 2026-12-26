'use client';

import { useState, useEffect, memo } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle2, Truck, Printer, AlertTriangle, Bike, MapPin, Zap } from 'lucide-react';
import type { OrderRecord } from '@/types/orders';
import type { BatchRecommendationResult, LostBatchAlert } from '@/app/actions/ownerActions';
import PrepTimer from './PrepTimer';
import RiderPanel from './RiderPanel';
import PickupCodePanel from './PickupCodePanel';
import ReturnControl from './ReturnControl';
import ReturnOtpPanel from './ReturnOtpPanel';
import { formatFriendlyId } from '@/lib/formatFriendlyId';
import { UNABLE_TO_FULFIL_REASONS } from '@/lib/orderBell';
import RapidoDispatch from './RapidoDispatch';


interface OrderCardProps {
  order: OrderRecord;
  updating: boolean;
  // Optional for cancelled-order Food Returns cards only — all other callers
  // (Kitchen/Dispatched/Pending Acceptance) must pass these lifecycle handlers.
  // Guards below make missing handlers a no-button rather than a silent no-op.
  onAccept?: (id: string) => void;
  onFoodReady?: (id: string) => void;
  onDispatch?: (id: string) => void;
  onMarkDelivered?: (orderId: string) => void;
  onConfirmDeliveryOverride?: (orderId: string) => void;
  onBookRapido?: (orderId: string) => void;
  onUnbookRapido?: (orderId: string) => void;
  // S1-06: audited post-accept exit. Secondary and confirm-twice; only offered
  // on preparing/ready orders with no rider.
  onUnableToFulfil?: (orderId: string, reason: string) => void | Promise<void>;
  recommendation?: BatchRecommendationResult | null;
  anchorFriendlyId?: string;
  onCombine?: (orderAId: string, orderBId: string) => void;
  combinedRiderName?: string | null;
  mergeAlert?: LostBatchAlert | null;
  onMerge?: (orderAId: string, orderBId: string) => void;
  dispatchError?: string | null;
  onPrintBill?: (id: string) => void;
  onPrintKot?: (id: string) => void;
  hasPendingReturn?: boolean;
  onReturnResolved?: () => void;
  showReturnOtp?: boolean;
}

const statusBadge = (status: string | null) => {
  const colors: Record<string, string> = {
    confirmed: 'bg-red-50 text-red-600 border-red-200',
    preparing: 'bg-yellow-50 text-yellow-600 border-yellow-100',
    ready: 'bg-amber-50 text-amber-600 border-amber-100',
    out_for_delivery: 'bg-orange-50 text-orange-600 border-orange-100',
    delivered: 'bg-green-50 text-green-600 border-green-100',
    cancelled: 'bg-gray-50 text-gray-500 border-gray-200',
  };
  return `px-3 py-1 rounded-full text-[9px] font-semibold uppercase tracking-wide border ${colors[status || 'confirmed'] || colors.confirmed}`;
};

const paymentBadgeColors = {
  COD: 'border-blue-200 bg-blue-50 text-blue-700',
  PAID: 'border-green-200 bg-green-50 text-green-700',
  UNPAID: 'border-red-200 bg-red-50 text-red-700',
};

function OFDElapsedTimer({ startedAt, isRapido, overdueAfter = 60, remindPhone, orderId }: { startedAt: string | null; isRapido: boolean; overdueAfter?: number; remindPhone?: string | null; orderId?: string }) {
  const [elapsedMin, setElapsedMin] = useState(0);

  useEffect(() => {
    if (!startedAt) return;
    const update = () => {
      const started = new Date(startedAt).getTime();
      if (Number.isFinite(started)) {
        setElapsedMin(Math.floor((Date.now() - started) / 60000));
      }
    };
    update();
    const interval = setInterval(update, 30000);
    return () => clearInterval(interval);
  }, [startedAt]);

  const isOverdue = elapsedMin >= overdueAfter;

  return (
    <div className={`p-3 rounded-2xl border ${isOverdue ? 'border-red-200 bg-red-50' : 'border-orange-200 bg-orange-50'}`}>
      <p
        className={`text-[11px] font-semibold flex items-center justify-between ${
          isOverdue ? 'text-red-700' : 'text-orange-700'
        }`}
      >
        <span>{isRapido ? '🛵 Out with Rapido' : '📦 Out (manual dispatch)'}</span>
        <span>{elapsedMin}m elapsed {isOverdue && `⚠️ Overdue (>${overdueAfter}m)`}</span>
      </p>
      {isOverdue && remindPhone && (
        <a
          href={`https://wa.me/91${remindPhone}?text=${encodeURIComponent(`Reminder: order ${orderId} has been out for delivery ${elapsedMin} min. Please update the status.`)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-2 font-semibold underline"
        >
          Remind rider
        </a>
      )}
    </div>
  );
}

function OrderCardInner({
  order,
  updating,
  onAccept,
  onFoodReady,
  onDispatch,
  onMarkDelivered,
  onConfirmDeliveryOverride,
  onBookRapido,
  onUnbookRapido,
  onUnableToFulfil,
  recommendation,
  anchorFriendlyId,
  onCombine,
  combinedRiderName,
  mergeAlert,
  onMerge,
  dispatchError,
  onPrintBill,
  onPrintKot,
  hasPendingReturn,
  onReturnResolved,
  showReturnOtp,
}: OrderCardProps) {
  const [recDismissed, setRecDismissed] = useState(false);
  const [mergeDismissed, setMergeDismissed] = useState(false);
  // S1-06: Unable to Fulfil is never one tap — opening it and confirming are
  // two deliberate actions, with a reason required in between.
  const [utfOpen, setUtfOpen] = useState(false);
  const [utfReason, setUtfReason] = useState('');
  const [utfSubmitting, setUtfSubmitting] = useState(false);
  // Rider presence, reported up by RiderPanel (null = unknown → fail open).
  const [riderOnline, setRiderOnline] = useState<boolean | null>(null);
  const riderOffline = riderOnline === false;
  const isBatchedTrip = !!order.batch_id;
  const isRapidoBooked = !!order.rapido_booked_at;
  const paymentBadge = order.payment_method === 'cod' ? 'COD' : order.payment_status === 'paid' ? 'PAID' : 'UNPAID';
  // The server refuses batched-trip dispatch for offline riders (E4), so the
  // button is disabled up-front. Solo dispatch has no online check server-side,
  // so it stays enabled — the chip still warns.
  const showRecommend =
    order.order_status === 'ready' &&
    !order.rider_id &&
    !order.batch_id &&
    recommendation &&
    onCombine &&
    !recDismissed;
  const showCombined =
    order.order_status === 'ready' &&
    order.batch_id &&
    order.rider_id;
  const showMerge =
    mergeAlert &&
    onMerge &&
    !mergeDismissed &&
    !order.batch_id;

  const handleConfirmUnableToFulfil = async () => {
    if (!onUnableToFulfil || !utfReason || utfSubmitting) return;
    setUtfSubmitting(true);
    try {
      await onUnableToFulfil(order.id, utfReason);
      setUtfOpen(false);
      setUtfReason('');
    } finally {
      setUtfSubmitting(false);
    }
  };
  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, x: -20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, scale: 0.95 }}
      className={`glass-card p-6 ${updating ? 'opacity-70 pointer-events-none' : ''}`}
    >
      <div className="flex flex-col gap-4">
        {/* Header */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-primary/60 font-mono font-bold text-xs bg-primary/5 px-2 py-1 rounded-lg">
              {formatFriendlyId(order.friendly_id, order.id)}
            </span>
            <span className={statusBadge(order.order_status)}>
              {order.order_status?.replace(/_/g, ' ')}
            </span>
            <span className={`rounded-full border px-3 py-1 text-[9px] font-semibold tracking-wide ${paymentBadgeColors[paymentBadge]}`}>
              {paymentBadge}
            </span>
            {order.order_status === 'out_for_delivery' && order.pickup_otp_verified_at && (
              <span
                className={`px-2 py-0.5 rounded-full text-[8px] font-semibold uppercase tracking-wide border ${
                  order.manual_dispatch === false
                    ? 'bg-green-50 text-green-600 border-green-200'
                    : 'bg-amber-50 text-amber-600 border-amber-200'
                }`}
              >
                {order.manual_dispatch === false ? 'Rider verified' : 'Manual dispatch'}
              </span>
            )}
            {order.delivery_override_reason ? (
              <span
                title={order.delivery_override_reason}
                className="px-3 py-1 rounded-full text-[9px] font-semibold uppercase tracking-wide border bg-amber-50 text-amber-700 border-amber-200"
              >
                Owner override · {order.delivery_override_reason.length > 60 ? order.delivery_override_reason.slice(0, 57) + '…' : order.delivery_override_reason}
              </span>
            ) : null}
            {isRapidoBooked && (
              <span className="px-2.5 py-1 rounded-full text-[9px] font-semibold uppercase tracking-wide border border-orange-300 bg-orange-100 text-orange-700 flex items-center gap-1">
                <Bike size={11} className="shrink-0" /> Rapido
              </span>
            )}
            {order.prep_deadline && order.order_status === 'preparing' && (
              <PrepTimer prepDeadline={order.prep_deadline} />
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <div className="flex flex-wrap items-center gap-x-3">
              <p className="text-sm font-semibold text-slate-800">{order.customer_name}</p>
              <a
                href={`tel:${order.customer_phone}`}
                className="inline-flex min-h-8 items-center text-xs font-semibold text-primary underline underline-offset-2"
              >
                {order.customer_phone}
              </a>
            </div>
            <span className="whitespace-nowrap text-sm font-semibold tabular-nums text-slate-800">
              INR {order.total_amount}
            </span>
          </div>
        </div>

        {/* Items */}
        <div className="flex flex-wrap gap-1">
          {order.items.map((item) => (
            <span key={item.id ?? `${item.name}-${item.quantity}`} className="text-[9px] bg-slate-50 px-2 py-0.5 rounded-md text-slate-600 font-bold">
              {item.quantity}x {item.name}
            </span>
          ))}
        </div>

        {/* Delivery */}
        <div className="flex items-center gap-2 text-[10px] text-slate-400">
          <MapPin size={12} />
          <span className="line-clamp-1">{order.delivery_address}</span>
          {order.rider_earning != null && order.rider_earning > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[9px] font-semibold uppercase tracking-wide whitespace-nowrap">
              Rider earns ₹{order.rider_earning}
            </span>
          )}
        </div>

        {/* Rider Panel */}
        <RiderPanel
          orderId={order.id}
          orderStatus={order.order_status || 'confirmed'}
          riderId={order.rider_id}
          riderPhone={order.rider_phone}
          onPresence={setRiderOnline}
        />

        {/* Offline chip: visible prevention instead of a blocked-click alert */}
        {order.rider_id && riderOffline && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3">
            <p className="text-[11px] font-semibold text-amber-800">
              {isBatchedTrip
                ? 'Rider offline — trip won\u2019t dispatch'
                : 'Rider offline'}
            </p>
          </div>
        )}

        {/* Rapido fallback — collapsed icon on EVERY card, display-only (zero DB writes) */}
        <div className="flex justify-end">
          <RapidoDispatch
            orderId={order.id}
            friendlyId={order.friendly_id}
            customerName={order.customer_name}
            customerPhone={order.customer_phone}
            deliveryAddress={order.delivery_address}
            lat={order.lat ?? null}
            lng={order.lng ?? null}
            totalAmount={order.total_amount}
          />
        </div>

        {/* Rapido booking controls */}
        {!isRapidoBooked &&
          !order.rider_id &&
          ['preparing', 'ready'].includes(order.order_status ?? '') &&
          onBookRapido && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={updating}
                onClick={() => onBookRapido(order.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-orange-300 bg-orange-50 hover:bg-orange-100 text-orange-700 text-[9px] font-semibold uppercase tracking-wide transition-colors disabled:opacity-50"
              >
                <Bike size={12} className="shrink-0" />
                Book Rapido
              </button>
            </div>
          )}

        {isRapidoBooked && order.order_status !== 'out_for_delivery' && (
          <div className="flex items-center justify-between p-2.5 rounded-xl border border-orange-200 bg-orange-50/70">
            <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-orange-100 text-orange-700 text-[9px] font-semibold uppercase tracking-wide border border-orange-300">
              <Bike size={12} className="shrink-0" />
              Booked for Rapido
            </span>
            {onUnbookRapido && (
              <button
                type="button"
                disabled={updating}
                onClick={() => onUnbookRapido(order.id)}
                className="text-[10px] font-semibold text-orange-600 hover:text-orange-800 underline underline-offset-2 disabled:opacity-50"
              >
                Unbook
              </button>
            )}
          </div>
        )}

        {order.order_status === 'out_for_delivery' && (
          <OFDElapsedTimer
            startedAt={order.rider_started_at ?? order.updated_at}
            isRapido={isRapidoBooked}
            overdueAfter={order.rider_id ? 90 : 60}
            remindPhone={order.rider_id ? order.rider_phone : null}
            orderId={order.id}
          />
        )}

        {/* Inline dispatch failure (replaces alert() — visible on a busy screen) */}
        {dispatchError && (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-3">
            <p className="text-[11px] font-semibold text-red-700">{dispatchError}</p>
          </div>
        )}

        {/* Batch recommend block (Phase 2): ready + unassigned + engine match */}
        {showRecommend && recommendation && onCombine && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 space-y-2">
            <p className="text-[11px] font-semibold text-amber-800 flex items-center gap-1.5">
              <Zap size={13} className="shrink-0" />
              <span>
                RECOMMEND: Batch onto {recommendation.riderName || 'Rider'}&apos;s trip
                (Order A {anchorFriendlyId ? formatFriendlyId(anchorFriendlyId, recommendation.orderAId) : formatFriendlyId(null, recommendation.orderAId)})
              </span>
            </p>
            <p className="text-[10px] font-bold text-amber-700">
              1 rider · 1 trip · 2 stops
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => onCombine(recommendation.orderAId, recommendation.orderBId)}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors"
              >
                <CheckCircle2 size={14} /> Combine with {recommendation.riderName || 'Rider'}
              </button>
              <button
                onClick={() => setRecDismissed(true)}
                className="flex-1 px-4 py-2.5 bg-white text-amber-700 rounded-xl border border-amber-200 hover:bg-amber-100 text-[10px] font-semibold uppercase tracking-wide transition-colors"
              >
                Assign solo
              </button>
            </div>
          </div>
        )}

        {/* Post-hoc merge banner (B4): both stops already held by one rider */}
        {showMerge && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 space-y-2">
            <p className="text-[10px] font-bold text-emerald-700">
              {`Solo ₹${mergeAlert.soloA}+₹${mergeAlert.soloB} → Trip ₹${mergeAlert.tripEarning}`}
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => onMerge(mergeAlert.orderAId, mergeAlert.orderBId)}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors"
              >
                <CheckCircle2 size={14} /> Merge into 1 trip
              </button>
              <button
                onClick={() => setMergeDismissed(true)}
                className="flex-1 px-4 py-2.5 bg-white text-emerald-700 rounded-xl border border-emerald-200 hover:bg-emerald-100 text-[10px] font-semibold uppercase tracking-wide transition-colors"
              >
                Not now
              </button>
            </div>
          </div>
        )}

        {/* Just-combined banner: Dispatch moves BOTH stops together */}
        {showCombined && (
          <div className="rounded-2xl border border-blue-200 bg-blue-50 p-3">
            <p className="text-[11px] font-semibold text-blue-800">
              Combined{combinedRiderName ? ` with ${combinedRiderName}` : ''} · Stop 2 of 2 — tap Dispatch
            </p>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex gap-2">
          {order.order_status === 'confirmed' && onAccept && (
            <>
              {onPrintKot && (
                <button
                  type="button"
                  onClick={() => onPrintKot(order.id)}
                  disabled={updating}
                  className="flex items-center justify-center gap-2 px-4 py-2.5 bg-white text-gray-700 rounded-xl border border-gray-200 hover:bg-gray-50 text-[10px] font-semibold uppercase tracking-wide btn-press disabled:opacity-50"
                >
                  <Printer size={14} /> KOT
                </button>
              )}
              <button
                onClick={() => onAccept(order.id)}
                className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide btn-press"
              >
                <CheckCircle2 size={14} /> Accept (5 min)
              </button>
            </>
          )}
          {order.order_status === 'preparing' && onFoodReady && (
            <>
              {onPrintKot && (
                <button
                  type="button"
                  onClick={() => onPrintKot(order.id)}
                  disabled={updating}
                  className="flex items-center justify-center gap-2 px-4 py-2.5 bg-white text-gray-700 rounded-xl border border-gray-200 hover:bg-gray-50 text-[10px] font-semibold uppercase tracking-wide btn-press disabled:opacity-50"
                >
                  <Printer size={14} /> KOT
                </button>
              )}
              <button
                onClick={() => onFoodReady(order.id)}
                className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-emerald-50 text-emerald-600 rounded-xl border border-emerald-100 hover:bg-emerald-600 hover:text-white text-[10px] font-semibold uppercase tracking-wide btn-press"
              >
                <CheckCircle2 size={14} /> Food Ready
              </button>
            </>
          )}
          {order.order_status === 'ready' && onDispatch && (
            <>
              {onPrintBill && (
                <button
                  type="button"
                  onClick={() => onPrintBill(order.id)}
                  disabled={updating}
                  className="flex items-center justify-center gap-2 px-4 py-2.5 bg-white text-gray-700 rounded-xl border border-gray-200 hover:bg-gray-50 text-[10px] font-semibold uppercase tracking-wide btn-press disabled:opacity-50"
                >
                  <Printer size={14} /> Bill
                </button>
              )}
              <button
                type="button"
                onClick={() => onDispatch(order.id)}
                disabled={updating}
                title={
                  order.rider_id
                    ? 'Manual dispatch - use only if the rider cannot enter the code'
                    : 'No rider assigned — records a manual dispatch without a rider'
                }
                className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-white text-gray-700 rounded-xl border border-gray-200 hover:bg-gray-50 text-[10px] font-semibold uppercase tracking-wide btn-press disabled:opacity-50"
              >
                <Truck size={14} /> Manual dispatch
              </button>
            </>
          )}
          {order.order_status === 'out_for_delivery' && (
            <>
              {onPrintBill && (
                <button
                  type="button"
                  onClick={() => onPrintBill(order.id)}
                  disabled={updating}
                  className="flex items-center justify-center gap-2 px-4 py-2.5 bg-white text-gray-700 rounded-xl border border-gray-200 hover:bg-gray-50 text-[10px] font-semibold uppercase tracking-wide btn-press disabled:opacity-50"
                >
                  <Printer size={14} /> Bill
                </button>
              )}
              {onConfirmDeliveryOverride && !!order.rider_id && (
                <button
                  onClick={() => onConfirmDeliveryOverride?.(order.id)}
                  disabled={updating}
                  title="Rider at door but proof/GPS failed — credit the rider and record delivery"
                  className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide btn-press disabled:opacity-40"
                >
                  <AlertTriangle size={14} /> Override
                </button>
              )}
              <button
                onClick={() => onMarkDelivered?.(order.id)}
                disabled={!!order.rider_id || updating}
                title={
                  order.rider_id
                    ? 'Rider completes delivery'
                    : undefined
                }
                className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide btn-press disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-green-500"
              >
                <CheckCircle2 size={14} /> Delivered
              </button>
            </>
          )}
        </div>

        {/* S1-06/S2-08: secondary, confirm-twice post-accept exit. Available
            with or without a rider until dispatch; a rider's delivery fee is
            paid at the restaurant's expense. */}
        {(order.order_status === 'preparing' || order.order_status === 'ready') &&
          onUnableToFulfil && (
            <div className="rounded-2xl border border-red-100 bg-red-50/50 p-3">
              {!utfOpen ? (
                <button
                  type="button"
                  onClick={() => setUtfOpen(true)}
                  disabled={updating}
                  className="w-full py-2 text-[10px] font-semibold uppercase tracking-wide text-red-600 hover:text-red-700 disabled:opacity-50"
                >
                  Unable to fulfil&hellip;
                </button>
              ) : (
                <div className="flex flex-col gap-2">
                  <p className="text-[10px] font-semibold text-red-700">
                    This cancels the order and refunds the customer in full.
                    {order.rider_id
                      ? " The assigned rider's delivery fee is paid at the restaurant's expense."
                      : ''}{' '}
                    Declare it only if the order cannot be fulfilled.
                  </p>
                  <select
                    aria-label="Unable to fulfil reason"
                    value={utfReason}
                    onChange={(e) => setUtfReason(e.target.value)}
                    disabled={utfSubmitting}
                    className="h-10 w-full rounded-xl border border-red-200 bg-white px-2 text-[11px] font-semibold text-slate-700 disabled:opacity-60"
                  >
                    <option value="">Choose a reason&hellip;</option>
                    {UNABLE_TO_FULFIL_REASONS.map((reason) => (
                      <option key={reason} value={reason}>
                        {reason}
                      </option>
                    ))}
                  </select>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setUtfOpen(false);
                        setUtfReason('');
                      }}
                      disabled={utfSubmitting}
                      className="flex-1 rounded-xl border border-slate-200 bg-white py-2 text-[10px] font-semibold uppercase tracking-wide text-slate-600 disabled:opacity-50"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmUnableToFulfil}
                      disabled={!utfReason || utfSubmitting || updating}
                      className="flex-1 rounded-xl bg-red-600 py-2 text-[10px] font-semibold uppercase tracking-wide text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      {utfSubmitting ? 'Cancelling…' : 'Confirm unable to fulfil'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

        {(order.order_status === 'preparing' || order.order_status === 'ready') && (
          <PickupCodePanel
            orderId={order.id}
            orderStatus={order.order_status ?? undefined}
          />
        )}

        {hasPendingReturn && (
          <>
            {showReturnOtp && <ReturnOtpPanel orderId={order.id} />}
            <ReturnControl
              orderId={order.id}
              canForceClose
              onDone={onReturnResolved}
            />
          </>
        )}
      </div>
    </motion.div>
  );
}

export default memo(OrderCardInner);
