'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import { CheckCircle2, ChefHat, Truck, Package, AlertCircle, Wifi, Phone, Map, Clock, UtensilsCrossed, Bike } from 'lucide-react';
import { getRiderLocationForOrder } from '@/app/actions/trackActions';
import dynamic from 'next/dynamic';

const LiveRiderMap = dynamic(() => import('@/components/LiveRiderMap'), { ssr: false });
import { restaurant } from '../../config/restaurant';
import type { CancelRefundPreview } from '@/lib/cancellation';
import type { CustomerUnavailableTrackerSummary } from '@/lib/customerUnavailable';
import { formatINR } from '@/lib/money';


const steps = [
  {
    id: 'confirmed',
    label: 'Confirmed',
    icon: <CheckCircle2 size={24} />,
    description: 'Restaurant received your order',
  },
  {
    id: 'preparing',
    label: 'Cooking',
    icon: <ChefHat size={24} />,
    description: 'Restaurant is preparing your food',
  },
  {
    id: 'ready',
    label: 'Ready',
    icon: <UtensilsCrossed size={24} />,
    description: 'Food is ready, waiting for rider pickup',
  },
  {
    id: 'out_for_delivery',
    label: 'On the Way',
    icon: <Truck size={24} />,
    description: 'Rider is on the way',
  },
  {
    id: 'delivered',
    label: 'Delivered',
    icon: <Package size={24} />,
    description: 'Enjoy your meal!',
  },
];

const CANCELLABLE_STATUSES = [
  'created',
  'confirmed',
  'preparing',
  'ready',
  'out_for_delivery',
];
const FREE_CANCEL_STATUSES = ['created', 'confirmed'];

export default function OrderTracker({
  orderId,
  initialStatus,
  initialRiderPhone,
  initialRapidoBookedAt,
  etaMinutesProp = null,
  routePolyline = null,
  orderLat,
  orderLng,
  initialCancelledBy = null,
  initialCancelReason = null,
  initialCustomerHelpMessage = null,
  initialPaymentStatus = null,
  initialPaymentMethod = null,
  refundedAmount = null,
  onRefreshPreview,
  initialRefundAmount = null,
  initialCancellationFee = null,
  cancelPreview = null,
  freeWindowSeconds = 30,
  initialDeliveryCode = null,
  createdAt = null,
  serverNow = null,
  customerUnavailable = null,
  riderLocationProp = undefined,
  locationTsProp = undefined,
  disableInternalPolling = false,
  mapPortalNode,
  onCancel,
  onSendHelp,
  onRequestExpandSheet,
  onRequestCollapseSheet,
}: {
  orderId: string;
  initialStatus: string;
  initialRiderPhone?: string | null;
  initialRapidoBookedAt?: string | null;
  etaMinutesProp?: number | null;
  riderIdProp?: string | null;
  routePolyline?: string | null;
  orderLat?: number | null;
  orderLng?: number | null;
  initialCancelledBy?: string | null;
  initialCancelReason?: string | null;
  initialCustomerHelpMessage?: string | null;
  initialPaymentStatus?: string | null;
  /** V-2: refund copy renders only for online payments. */
  initialPaymentMethod?: string | null;
  /** R-9: provider-refunded amount (rupees) — the exact, settled figure. */
  refundedAmount?: number | null;
  /** V-3: called when the customer opens the cancel confirm panel. */
  onRefreshPreview?: () => void;
  /** Stored refund amount for an already-cancelled order (survives reload). */
  initialRefundAmount?: number | null;
  /** Stored applied cancellation fee for an already-cancelled order. */
  initialCancellationFee?: number | null;
  /** Server-computed refund breakdown shown before the customer confirms. */
  cancelPreview?: CancelRefundPreview | null;
  /** Server-derived free-cancel window in seconds (CANCEL_FREE_WINDOW_SECONDS). */
  freeWindowSeconds?: number;
  initialDeliveryCode?: string | null;
  createdAt?: string | null;
  serverNow?: string | null;
  /** #214: active customer-unavailable wait warning and truthful alert state. */
  customerUnavailable?: CustomerUnavailableTrackerSummary | null;
  riderLocationProp?: { lat: number; lng: number } | null;
  locationTsProp?: string | null;
  disableInternalPolling?: boolean;
  mapPortalNode?: HTMLElement | null;
  onCancel?: (reason?: string) => Promise<{
    success: boolean;
    error?: string;
    warning?: string;
    data?: {
      cancellation_stage?: number | null;
      cancellation_fee_amount?: number | null;
      cancellation_refund_amount?: number | null;
    };
  }>;
  onSendHelp?: (message: string) => Promise<{ success: boolean; error?: string }>;
  onRequestExpandSheet?: () => void;
  onRequestCollapseSheet?: () => void;
}) {
  const [status, setStatus] = useState(initialStatus);
  const [riderPhone, setRiderPhone] = useState(initialRiderPhone);
  const [rapidoBookedAt, setRapidoBookedAt] = useState(initialRapidoBookedAt ?? null);
  const [cancelledBy, setCancelledBy] = useState<string | null>(initialCancelledBy);
  const [cancelReason, setCancelReason] = useState<string | null>(initialCancelReason);
  const [customerHelpMessage, setCustomerHelpMessage] = useState<string | null>(initialCustomerHelpMessage);
  const [paymentStatus, setPaymentStatus] = useState<string | null>(initialPaymentStatus);
  const [refundAmount, setRefundAmount] = useState<number | null>(initialRefundAmount ?? null);
  const [cancellationFeeAmount, setCancellationFeeAmount] = useState<number | null>(
    initialCancellationFee ?? null,
  );
  const [recenterCount, setRecenterCount] = useState(0);
  const [mapRevealed, setMapRevealed] = useState(false);

  // Clock skew correction: compute offset between server time and client time.
  // A malformed serverNow must be ignored (keep the last good offset) rather
  // than poisoning the offset with NaN and silently disabling freshness.
  const [clockOffset, setClockOffset] = useState(0);
  useEffect(() => {
    if (!serverNow) return;
    const serverMs = new Date(serverNow).getTime();
    if (!Number.isFinite(serverMs)) return;
    setClockOffset(serverMs - Date.now());
  }, [serverNow]);
  const getServerTime = useCallback(() => Date.now() + clockOffset, [clockOffset]);

  // Sync from props via useEffect (avoids setState in render body)
  useEffect(() => {
    setStatus(initialStatus);
    setRiderPhone(initialRiderPhone);
    setRapidoBookedAt(initialRapidoBookedAt ?? null);
    setCancelledBy(initialCancelledBy);
    setCancelReason(initialCancelReason);
    setCustomerHelpMessage(initialCustomerHelpMessage);
    setPaymentStatus(initialPaymentStatus);
    setRefundAmount(initialRefundAmount ?? null);
    setCancellationFeeAmount(initialCancellationFee ?? null);
  }, [initialStatus, initialRiderPhone, initialRapidoBookedAt, initialCancelledBy, initialCancelReason, initialCustomerHelpMessage, initialPaymentStatus, initialRefundAmount, initialCancellationFee]);

  const isRapidoDelivery = !!rapidoBookedAt && status === 'out_for_delivery';

  const isOnlinePay = initialPaymentMethod === 'online';

  const effectiveRefundAmount = refundAmount ?? cancelPreview?.refundAmount ?? null;
  const refundedSoFar = refundedAmount ?? null;
  const isPartial = refundedSoFar != null && effectiveRefundAmount != null && refundedSoFar < effectiveRefundAmount;

  const refundPendingNotice = !isOnlinePay
    ? null
    : paymentStatus === 'requires_refund' || paymentStatus === 'refund_processing'
      ? isPartial
        ? `${formatINR(refundedSoFar!)} of ${formatINR(effectiveRefundAmount!)} refunded so far. The remainder is queued and will be processed automatically.`
        : `${effectiveRefundAmount != null && effectiveRefundAmount > 0 ? `Your refund of ${formatINR(effectiveRefundAmount)}` : 'Your refund'} is queued and will be processed automatically. If it does not arrive within a few hours, please contact support.`
      : null;

  const previewRefundText =
    isOnlinePay && cancelPreview && cancelPreview.refundAmount > 0
      ? `You will get ${formatINR(cancelPreview.refundAmount)} back.`
      : null;
  const previewRetainedText = isOnlinePay && cancelPreview
    ? cancelPreview.stage === 3
      ? `${formatINR(cancelPreview.cancellationFee)} cancellation fee and ${formatINR(cancelPreview.keptDeliveryFee)} delivery fee are retained. The refund is paid after the food reaches the restaurant.`
      : cancelPreview.stage === 2
        ? cancelPreview.cancellationFee > 0
          ? `${formatINR(cancelPreview.cancellationFee)} cancellation fee is retained.`
          : null
        : cancelPreview.stage === 1 && cancelPreview.cancellationFee > 0
          ? `${formatINR(cancelPreview.cancellationFee)} cancellation fee is retained.`
          : null
    : null;
  const cancelledRefundText = !isOnlinePay
    ? null
    : effectiveRefundAmount != null && effectiveRefundAmount > 0
      ? isPartial && refundedSoFar != null
        ? `${formatINR(refundedSoFar)} of ${formatINR(effectiveRefundAmount)} refunded — the remainder is queued and will retry automatically.`
        : `Refund: ${formatINR(effectiveRefundAmount)} ${
            paymentStatus === 'refunded'
              ? 'has been refunded to your account.'
              : paymentStatus === 'requires_refund' || paymentStatus === 'refund_processing'
                ? 'is queued and will be processed automatically.'
                : 'will be processed to your original payment method.'
          }`
      : null;

  // States for Cancel / Help UX
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [cancelInputReason, setCancelInputReason] = useState('');
  const [isCancelling, setIsCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  // F4B: surface the refund warning from cancelOrder (e.g. "refund queued",
  // "rider return leg not created") so the customer knows what happened.
  const [cancelWarning, setCancelWarning] = useState<string | null>(null);
  const [timeLeft, setTimeLeft] = useState<number>(0);

  const [helpInput, setHelpInput] = useState('');
  const [isSendingHelp, setIsSendingHelp] = useState(false);
  const [helpSuccess, setHelpSuccess] = useState(false);
  const [helpError, setHelpError] = useState<string | null>(null);

  // BUG-8: the free-cancel window is env-tunable server-side — the UI must
  // count down against the server-provided window, never a hardcoded 30s.
  const freeWindowMs = Math.max(0, Math.round(freeWindowSeconds) * 1000);
  useEffect(() => {
    if (!['created', 'confirmed'].includes(status)) {
      setTimeLeft(0);
      return;
    }

    const createdTime = createdAt ? new Date(createdAt).getTime() : getServerTime();
    const calculateTimeLeft = () => {
      const elapsed = getServerTime() - createdTime;
      const remaining = Math.max(0, Math.ceil((freeWindowMs - elapsed) / 1000));
      return remaining;
    };

    const initialRemaining = calculateTimeLeft();
    setTimeLeft(initialRemaining);

    if (initialRemaining <= 0) return;

    const timer = setInterval(() => {
      const remaining = calculateTimeLeft();
      setTimeLeft(remaining);
      if (remaining <= 0) {
        clearInterval(timer);
      }
    }, 250);

    return () => clearInterval(timer);
  }, [createdAt, status, getServerTime, freeWindowMs]);

  const getStepStatus = (stepId: string, index: number) => {
    const currentIdx = steps.findIndex((s) => s.id === status);
    if (stepId === status) return 'current';
    if (status === 'delivered') return 'completed';
    if (currentIdx > index) return 'completed';
    return 'pending';
  };

  const [riderLocation, setRiderLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [locationTimedOut, setLocationTimedOut] = useState(false);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [fixTs, setFixTs] = useState<number | null>(null);
  const prevCoordsRef = useRef<string | null>(null);
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const tick: ReturnType<typeof setInterval> = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(tick);
  }, []);

  const acceptFix = useCallback((loc: { lat: number; lng: number }) => {
    const key = `${loc.lat},${loc.lng}`;
    if (prevCoordsRef.current === key) return;
    prevCoordsRef.current = key;
    setRiderLocation(loc);
    setLocationTimedOut(false);
  }, []);

  const updateFixTs = useCallback((rawTs: string | null | undefined) => {
    if (!rawTs) return;
    const parsed = new Date(rawTs).getTime();
    if (Number.isFinite(parsed)) {
      setFixTs(parsed);
    }
  }, []);

  // P1: rider_locations is no longer readable by the anon key (and is out of
  // the realtime publication). Tracking is driven exclusively by the
  // rate-limited server action poll, which also feeds riderLocationProp.
  // IB5: Sync rider location and fix timestamp from props when parent drives the poll
  useEffect(() => {
    if (riderLocationProp !== undefined) {
      if (riderLocationProp) {
        acceptFix(riderLocationProp);
        setRealtimeConnected(true);
      }
      updateFixTs(locationTsProp);
    }
  }, [riderLocationProp, locationTsProp, updateFixTs, acceptFix]);

  useEffect(() => {
    // Rapido deliveries have no in-app rider: never poll, never arm the 30s
    // "Rider location unavailable" timeout.
    if (status !== 'out_for_delivery' || rapidoBookedAt) return;
    // IB5: When parent drives the tracking poll, disable duplicate internal polling
    if (disableInternalPolling) return;

    let cancelled = false;
    let locationTimeout: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (!cancelled) setLocationTimedOut(true);
    }, 30000);

    // F14: the interval arms unconditionally — a first null means "not yet"
    // (rider assigned late / transient DB hiccup), not "never coming".
    const pollInterval: ReturnType<typeof setInterval> = setInterval(async () => {
      if (cancelled) return;
      const res = await getRiderLocationForOrder(orderId);
      if (cancelled) return;
      if (res && res.success !== false && res.location) {
        acceptFix(res.location);
        // BUG-064 / IB3: safely guard timestamp parsing. Invalid/NaN values retain
        // the last known valid fixTs so badge age remains stable without disappearing.
        updateFixTs(res.locationTs);
        if (locationTimeout) {
          clearTimeout(locationTimeout);
          locationTimeout = null;
        }
      }
    }, 10000);

    const firstFetch = async () => {
      const res = await getRiderLocationForOrder(orderId);
      if (cancelled) return;
      if (res && res.success !== false && res.location) {
        acceptFix(res.location);
        updateFixTs(res.locationTs);
        if (locationTimeout) {
          clearTimeout(locationTimeout);
          locationTimeout = null;
        }
      }
    };
    firstFetch();

    return () => {
      cancelled = true;
      if (pollInterval) clearInterval(pollInterval);
      if (locationTimeout) clearTimeout(locationTimeout);
    };
  }, [orderId, status, rapidoBookedAt, disableInternalPolling, updateFixTs, acceptFix]);

  const canRenderMap = orderLat != null && orderLng != null;
  const showWaitingChip =
    status === 'out_for_delivery' && !isRapidoDelivery && !locationTimedOut && !(riderLocation && canRenderMap);
  const showUnavailableChip =
    status === 'out_for_delivery' && !isRapidoDelivery && locationTimedOut;

  const mapLayerContent = (
    <div className="absolute inset-0 pointer-events-none">
      {canRenderMap && onCancel && CANCELLABLE_STATUSES.includes(status) && !showCancelConfirm && (
        <button
          type="button"
          data-testid="floating-cancel-button"
          aria-label="Cancel Order"
          onClick={() => {
            onRefreshPreview?.();
            setShowCancelConfirm(true);
            onRequestExpandSheet?.();
          }}
          className="pointer-events-auto absolute top-56 left-4 z-20 min-h-[44px] min-w-[44px] px-4 py-2.5 bg-red-600 text-white border border-red-700/20 rounded-2xl shadow-lg hover:bg-red-700 active:scale-95 transition-all flex items-center justify-center gap-1.5 text-xs font-black uppercase tracking-wider font-mono"
        >
          Cancel Order
        </button>
      )}
      {canRenderMap && !mapRevealed && (
        <button
          type="button"
          data-testid="show-map-button"
          aria-label="Show live map"
          onClick={() => setMapRevealed(true)}
          className="pointer-events-auto absolute top-40 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 min-h-[44px] px-5 py-3 bg-white/95 border border-slate-200 text-slate-700 rounded-2xl shadow-lg hover:bg-white active:scale-95 transition-all font-black uppercase tracking-wider text-xs font-mono"
        >
          <Map size={16} />
          Show Live Map
        </button>
      )}
      {canRenderMap && mapRevealed && (
        <div className="absolute inset-0 pointer-events-auto">
          <LiveRiderMap
            riderLat={riderLocation ? riderLocation.lat : null}
            riderLng={riderLocation ? riderLocation.lng : null}
            orderLat={orderLat}
            orderLng={orderLng}
            routePolyline={routePolyline}
            recenterSignal={recenterCount}
          />
        </div>
      )}
      {riderLocation && canRenderMap && mapRevealed && (
        <button
          type="button"
          title="Recenter Map"
          onClick={() => setRecenterCount((c) => c + 1)}
          className="pointer-events-auto absolute top-24 right-4 z-20 p-2.5 bg-white border border-slate-200 text-slate-700 rounded-2xl shadow-lg hover:bg-slate-50 active:scale-95 transition-all flex items-center justify-center"
        >
          <Map size={16} />
        </button>
      )}
      {riderLocation && fixTs !== null && Number.isFinite(fixTs) && now !== null &&
        getServerTime() - fixTs > 60000 && (
        <span
          data-testid="rider-fix-age"
          className="absolute bottom-3 left-3 z-20 px-3 py-1.5 rounded-full bg-amber-500/90 text-white text-[8px] font-black uppercase tracking-widest font-mono shadow-lg"
        >
          Location updated {Math.max(1, Math.floor((getServerTime() - fixTs) / 60000))} min ago
        </span>
      )}
      {showWaitingChip && (
        <span className="absolute left-1/2 top-24 z-20 -translate-x-1/2 whitespace-nowrap px-4 py-2 rounded-full bg-white/95 text-slate-400 text-[9px] font-black uppercase tracking-widest shadow-lg">
          Waiting for rider location...
        </span>
      )}
      {showUnavailableChip && (
        <span className="absolute left-1/2 top-24 z-20 -translate-x-1/2 whitespace-nowrap px-4 py-2 rounded-full bg-white/95 text-amber-600 text-[9px] font-black uppercase tracking-widest shadow-lg">
          Rider location unavailable
        </span>
      )}
    </div>
  );

  const currentStepIndex = steps.findIndex((s) => s.id === status);

  return (
    <div className="glass-panel p-6 sm:p-10 rounded-glass flex flex-col gap-8 sm:gap-12 relative overflow-hidden">
      {/* Background Decorator */}
      <div className="absolute -top-24 -right-24 w-64 h-64 bg-primary/5 rounded-full blur-[80px] pointer-events-none" />

      {status === 'cancelled' ? (
        <div className="flex flex-col gap-6 py-6 text-red-500">
          <div className="flex flex-col items-center justify-center gap-4 text-center">
            <AlertCircle size={80} strokeWidth={1} className="animate-pulse" />
            <div>
              <h3 className="text-2xl font-black font-mono tracking-tighter">ORDER CANCELLED</h3>
              {cancelledBy === 'auto' && (
                <p className="text-slate-400 font-bold uppercase tracking-widest text-xs mt-2">
                  Auto-cancelled: Restaurant did not accept in time
                </p>
              )}
              {cancelledBy === 'owner' && (
                <p className="text-slate-400 font-bold uppercase tracking-widest text-xs mt-2">
                  Rejected: The restaurant declined this order
                </p>
              )}
              {cancelledBy === 'customer' && (
                <p className="text-slate-400 font-bold uppercase tracking-widest text-xs mt-2">
                  Cancelled by you
                </p>
              )}
              {!cancelledBy && (
                <p className="text-slate-400 font-bold uppercase tracking-widest text-xs mt-2">
                  Cancelled by support
                </p>
              )}
              {cancelReason && (
                <p className="text-slate-500 font-mono text-xs mt-2 bg-slate-50 border border-slate-100 rounded-xl px-4 py-2 inline-block">
                  Reason: &ldquo;{cancelReason}&rdquo;
                </p>
              )}
              {cancelledRefundText && (
                <p
                  data-testid="cancelled-refund-amount"
                  className="text-slate-600 font-bold text-xs mt-3 bg-white border border-slate-100 rounded-xl px-4 py-2 inline-block"
                >
                  {cancelledRefundText}
                </p>
              )}
              {isOnlinePay && cancellationFeeAmount != null && cancellationFeeAmount > 0 && (
                <p
                  data-testid="cancelled-cancellation-fee"
                  className="text-slate-600 font-bold text-xs mt-2 bg-white border border-slate-100 rounded-xl px-4 py-2 inline-block"
                >
                  Cancellation fee retained: {formatINR(cancellationFeeAmount)}
                </p>
              )}
            </div>
          </div>

          {/* BUG-6/BUG-7: refund notice — the cancelOrder response warning AND a
              server-state-derived persistent notice (survives a reload):
              requires_refund / refund_processing mean the refund is queued. */}
          {(cancelWarning ?? refundPendingNotice) && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl px-5 py-4 flex items-start gap-3">
              <span className="text-amber-500 mt-0.5 flex-shrink-0">⚠️</span>
              <div>
                <p className="text-xs font-black uppercase tracking-widest text-amber-700">Refund Notice</p>
                <p className="text-[11px] font-medium text-amber-800 mt-1 leading-relaxed">{cancelWarning ?? refundPendingNotice}</p>
              </div>
            </div>
          )}

          {/* Help Form */}
          <div className="bg-slate-50 border border-slate-100 p-6 rounded-3xl mt-4 flex flex-col gap-4 text-slate-800">
            <h4 className="text-xs font-black uppercase tracking-widest text-slate-400 flex items-center gap-2">
              💬 Need Help? Tell us what happened:
            </h4>
            
            {customerHelpMessage ? (
              <div className="bg-emerald-50/50 border border-emerald-100/50 text-emerald-800 p-4 rounded-2xl flex flex-col gap-1">
                <span className="text-[9px] font-black uppercase tracking-widest font-mono text-emerald-600">✓ Help Request Sent</span>
                <p className="text-xs font-medium leading-relaxed font-mono">
                  &ldquo;{customerHelpMessage}&rdquo;
                </p>
                <span className="text-[8px] font-bold text-slate-400 uppercase tracking-wider mt-1">
                  We will contact you shortly on your registered phone number.
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <textarea
                  placeholder="Type your issue here (e.g. wrong address, need cancellation update, incorrect items)..."
                  className="w-full min-h-[100px] p-4 bg-white border border-slate-200 rounded-2xl text-xs font-mono placeholder-slate-400 focus:outline-none focus:border-slate-400 focus:ring-1 focus:ring-slate-400 transition-all resize-none text-slate-800"
                  value={helpInput}
                  onChange={(e) => setHelpInput(e.target.value)}
                  disabled={isSendingHelp || helpSuccess}
                />
                
                {helpError && (
                  <p className="text-xs font-bold text-red-500 uppercase tracking-widest font-mono">
                    ⚠️ {helpError}
                  </p>
                )}

                <button
                  onClick={async () => {
                    if (!helpInput.trim()) {
                      setHelpError('Please enter a help message first.');
                      return;
                    }
                    if (!onSendHelp) return;
                    setIsSendingHelp(true);
                    setHelpError(null);
                    try {
                      const res = await onSendHelp(helpInput);
                      if (res.success) {
                        setHelpSuccess(true);
                        setCustomerHelpMessage(helpInput);
                      } else {
                        setHelpError(res.error || 'Failed to send message.');
                      }
                    } catch {
                      setHelpError('Failed to send help message. Try again.');
                    } finally {
                      setIsSendingHelp(false);
                    }
                  }}
                  disabled={isSendingHelp || !helpInput.trim()}
                  className="self-end px-6 py-3 bg-slate-900 text-white rounded-2xl text-[9px] font-black uppercase tracking-[0.2em] hover:bg-slate-800 disabled:opacity-50 transition-all font-mono shadow-md"
                >
                  {isSendingHelp ? 'Sending...' : 'Send Message'}
                </button>
              </div>
            )}
          </div>

          {/* Restaurant Phone support */}
          <div className="border-t border-slate-100 pt-6 flex flex-col items-center gap-3">
            {restaurant.phone ? (
              <>
                <p className="text-[9px] font-bold text-slate-400 uppercase tracking-[0.2em] text-center">
                  📞 Need immediate support? Call Restaurant
                </p>
                <a
                  href={`tel:${restaurant.phone.replace(/\s/g, '')}`}
                  className="flex items-center justify-center gap-2 px-6 py-4 bg-white border border-slate-200 text-slate-800 rounded-2xl text-[9px] font-black uppercase tracking-[0.2em] hover:bg-slate-50 transition-all w-full max-w-xs font-mono shadow-sm"
                >
                  <Phone size={14} className="text-slate-600" />
                  {restaurant.phone}
                </a>
              </>
            ) : null}
            <p className="text-[8px] font-medium text-slate-400 text-center max-w-sm leading-relaxed mt-2 uppercase tracking-wide">
              ℹ️ If you paid online, your manual refund will be processed by the restaurant within 24 hours.
            </p>
          </div>
        </div>
      ) : (
        <div className="relative">
          {/* #214: active customer-unavailable wait warning. Cleared once the
              case resolves (waitActive false), never claims the restaurant read it. */}
          {customerUnavailable?.waitActive && (
            <div
              data-testid="tracker-customer-unavailable-warning"
              role="status"
              className="mb-8 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-amber-900"
            >
              <div className="flex items-start gap-3">
                <AlertCircle size={20} className="mt-0.5 shrink-0 text-amber-500" />
                <div className="space-y-1">
                  <p className="text-xs font-black uppercase tracking-widest text-amber-700">
                    Rider is trying to reach you
                  </p>
                  <p className="text-[11px] font-medium leading-relaxed">
                    Your rider has arrived and is waiting. Please call the rider or contact the restaurant now.
                  </p>
                  {customerUnavailable.waitExpiresAt && (
                    <p className="text-[11px] font-medium text-amber-800">
                      Wait window ends at{' '}
                      {new Date(customerUnavailable.waitExpiresAt).toLocaleTimeString('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        hour: 'numeric',
                        minute: '2-digit',
                        hour12: true,
                      })}{' '}
                      IST.
                    </p>
                  )}
                  <p
                    data-testid="tracker-customer-unavailable-alert-state"
                    className="text-[11px] font-semibold text-amber-800"
                  >
                    Restaurant alert:{' '}
                    {customerUnavailable.alertState === 'sent'
                      ? 'sent'
                      : customerUnavailable.alertState === 'queued'
                        ? 'queued to send'
                        : 'not sent'}
                    .
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ETA Display Box */}
          {status === 'out_for_delivery' && etaMinutesProp != null && !isRapidoDelivery && (
            <motion.div
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              className="mb-12 p-6 bg-white rounded-3xl border border-slate-100 shadow-xl shadow-slate-200/50 flex items-center justify-between relative overflow-hidden"
            >
              <div className="absolute top-0 right-0 w-32 h-32 bg-primary/5 rounded-full blur-[40px] -mr-16 -mt-16 pointer-events-none" />
              <div className="flex items-center gap-4 z-10">
                <div className="w-12 h-12 bg-primary/10 text-primary rounded-2xl flex items-center justify-center shadow-inner">
                  <Clock size={24} />
                </div>
                <div>
                  <h4 className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Estimated Arrival</h4>
                  <div className="flex items-baseline gap-2">
                    <span className="text-2xl font-black text-slate-800 tracking-tighter">
                      {etaMinutesProp > 0 ? etaMinutesProp : 'Soon'}
                    </span>
                    {etaMinutesProp > 0 && <span className="text-xs font-bold text-slate-500 uppercase">Mins</span>}
                  </div>
                </div>
              </div>
            </motion.div>
          )}

          {/* Rapido delivery card — no in-app rider; link lives in WhatsApp */}
          {isRapidoDelivery && (
            <motion.div
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              data-testid="rapido-delivery-card"
              className="mb-12 p-6 bg-white rounded-3xl border border-slate-100 shadow-xl shadow-slate-200/50 flex items-center gap-4"
            >
              <div className="w-14 h-14 bg-orange-100 text-orange-500 rounded-2xl flex items-center justify-center shadow-inner">
                <Bike size={28} />
              </div>
              <div>
                <h4 className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Delivery Partner</h4>
                <p className="text-sm font-black text-slate-800">Arriving via Rapido</p>
                <p className="text-xs font-bold text-slate-400 mt-1">Check WhatsApp for your live tracking link</p>
              </div>
            </motion.div>
          )}

          {/* Customer Delivery Handover Code — revealed only when out for delivery */}
          {status === 'out_for_delivery' && initialDeliveryCode && (
            <motion.div
              initial={{ opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              data-testid="delivery-handover-code-card"
              className="mb-8 p-6 bg-white rounded-3xl border border-primary/20 shadow-xl shadow-slate-200/50 text-center"
            >
              <h4 className="text-xs font-black text-primary uppercase tracking-widest mb-2">
                Share this code with your rider at handover
              </h4>
              <p
                data-testid="delivery-handover-code-value"
                className="text-4xl font-black font-mono tracking-[0.35em] text-slate-900 my-2"
              >
                {initialDeliveryCode}
              </p>
              <p className="text-xs font-medium text-slate-500">
                Give this 6-digit delivery code to your rider only when they hand over your order.
              </p>
            </motion.div>
          )}

          {/* Live map — full-screen background layer behind the sheet.
              `undefined` portal node = standalone render (unit tests); explicit
              null = page hasn't mounted the bg node yet, skip one frame. */}
          {mapPortalNode === undefined ? (
            <div className="relative mt-8 h-[300px] w-full overflow-hidden rounded-3xl border border-slate-100 bg-slate-900">
              {mapLayerContent}
            </div>
          ) : mapPortalNode ? (
            createPortal(mapLayerContent, mapPortalNode)
          ) : null}

          {/* Steps — line hugs the icon column now that the map lives in the bg layer */}
          <div className="relative">
            <div className="absolute left-[23px] top-6 bottom-6 w-[2px] bg-slate-100">
              <motion.div
                initial={{ height: 0 }}
                animate={{ height: `${(currentStepIndex / (steps.length - 1)) * 100}%` }}
                className="w-full bg-primary shadow-[0_0_15px_rgba(225,29,72,0.4)]"
              />
            </div>
            <div className="relative z-10 space-y-12">
              {steps.map((step, index) => {
                const stepStatus = getStepStatus(step.id, index);
                const isCompleted = stepStatus === 'completed';
                const isActive = stepStatus === 'current';

                return (
                  <div
                    key={step.id}
                    data-testid={`tracker-step-${step.id}`}
                    data-step-status={isCompleted ? 'completed' : isActive ? 'current' : 'pending'}
                    className="flex items-start gap-4 sm:gap-8 relative z-10"
                  >
                    <motion.div
                      animate={{
                        backgroundColor: isCompleted || isActive ? 'var(--color-primary)' : 'rgba(241, 245, 249, 1)',
                        scale: isActive ? 1.15 : 1,
                        borderColor: isActive ? 'rgba(225, 29, 72, 0.2)' : 'transparent',
                      }}
                      transition={{ type: 'spring', stiffness: 300, damping: 20 }}
                      className={`w-12 h-12 rounded-2xl flex items-center justify-center shadow-lg border-2 ${isCompleted || isActive ? 'text-white' : 'text-slate-300'}`}
                    >
                      {step.icon}

                      {isActive && status !== 'delivered' && (
                        <motion.div
                          animate={{ scale: [1, 1.6, 1], opacity: [0.5, 0, 0.5] }}
                          transition={{ duration: 2.5, repeat: Infinity, ease: 'easeInOut' }}
                          className="absolute inset-0 bg-primary/30 rounded-2xl -z-10"
                        />
                      )}
                    </motion.div>

                    <div className="flex-1 pb-2">
                      <div className="flex items-center gap-4 mb-2">
                        <h3
                          className={`font-black uppercase tracking-[0.15em] text-sm font-mono transition-colors duration-500 ${
                            isActive ? 'text-primary' : isCompleted ? 'text-slate-800' : 'text-slate-300'
                          }`}
                        >
                          {step.label}
                        </h3>
                        {isActive && <div className="status-glow bg-primary top-1" />}
                      </div>
                      <p
                        className={`text-xs font-bold leading-relaxed transition-colors duration-500 ${
                          isActive ? 'text-slate-600' : isCompleted ? 'text-slate-400' : 'text-slate-200'
                        }`}
                      >
                        {step.id === 'delivered' && status === 'out_for_delivery'
                          ? 'Rider is arriving shortly...'
                          : step.description}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Rider Contact — only when out for delivery */}
          {status === 'out_for_delivery' && !isRapidoDelivery && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className="mt-12 p-6 bg-primary/5 rounded-[2rem] border border-primary/10 flex flex-col gap-6"
            >
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 bg-primary rounded-2xl flex items-center justify-center text-white shadow-lg shadow-primary/20">
                  <Truck size={24} />
                </div>
                <div>
                  <h4 className="text-sm font-black uppercase tracking-widest text-slate-800">Rider On the Way</h4>
                  <p className="text-[9px] font-bold text-slate-400 uppercase tracking-tight">Your food is coming!</p>
                </div>
              </div>

              {riderPhone && (
                <a
                  href={`tel:${riderPhone}`}
                  className="flex items-center justify-center gap-2 px-6 py-4 bg-white border border-slate-200 text-slate-800 rounded-2xl text-[9px] font-black uppercase tracking-[0.2em] hover:bg-slate-50 transition-all font-mono"
                >
                  <Phone size={16} /> Call Rider
                </a>
              )}
            </motion.div>
          )}

          {/* Customer cancel / call support — available until the order is delivered */}
          {CANCELLABLE_STATUSES.includes(status) && (
            <div className="mt-12 p-6 bg-red-50/50 rounded-[2rem] border border-red-100 flex flex-col gap-4">
              {onCancel ? (
                showCancelConfirm ? (
                  <div className="flex flex-col gap-3 font-mono">
                    <h4 className="text-xs font-black uppercase tracking-widest text-red-600">
                      {FREE_CANCEL_STATUSES.includes(status) && timeLeft > 0
                        ? `Are you absolutely sure you want to cancel? (${timeLeft}s)`
                        : 'Are you absolutely sure you want to cancel?'}
                    </h4>
                    <p className="text-[9px] text-slate-500 font-bold uppercase tracking-wider">
                      {FREE_CANCEL_STATUSES.includes(status) && timeLeft > 0
                        ? 'Please provide an optional reason for cancellation:'
                        : 'This is a late cancellation. Any refund may be partial — the cancellation fee and delivery fee can be retained.'}
                    </p>
                    {cancelPreview && (previewRefundText || previewRetainedText) && (
                      <div
                        data-testid="cancel-refund-confirm"
                        className="rounded-xl border border-red-100 bg-white px-4 py-3"
                      >
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-700">
                          Refund if you cancel now:{' '}
                          <span className="text-red-600">{formatINR(cancelPreview.refundAmount)}</span>
                        </p>
                        {previewRetainedText && (
                          <p className="text-[10px] font-bold text-slate-500 mt-1 leading-relaxed">
                            {previewRetainedText}
                          </p>
                        )}
                      </div>
                    )}
                    <textarea
                      placeholder="E.g. ordered wrong items, changed my mind..."
                      className="w-full p-3 bg-white border border-red-100 rounded-xl text-xs font-mono placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-red-400 focus:border-red-400 transition-all resize-none text-slate-800"
                      value={cancelInputReason}
                      onChange={(e) => setCancelInputReason(e.target.value)}
                      disabled={isCancelling}
                    />

                    {cancelError && (
                      <p className="text-xs font-bold text-red-600 uppercase tracking-widest">
                        ⚠️ {cancelError}
                      </p>
                    )}

                    <div className="flex gap-3 mt-2">
                      <button
                        onClick={async () => {
                          setIsCancelling(true);
                          setCancelError(null);
                          try {
                            const reasonToSend = cancelInputReason.trim() || 'No reason provided';
                            const res = await onCancel(reasonToSend);
                            if (res.success) {
                              setStatus('cancelled');
                              setCancelledBy('customer');
                              setCancelReason(reasonToSend);
                              const cancelledAmount =
                                res.data?.cancellation_refund_amount ??
                                cancelPreview?.refundAmount ??
                                null;
                              if (cancelledAmount != null) setRefundAmount(cancelledAmount);
                              const appliedFee =
                                res.data?.cancellation_fee_amount ??
                                cancelPreview?.cancellationFee ??
                                null;
                              if (appliedFee != null) setCancellationFeeAmount(appliedFee);
                              // F4B: store any server warning so we can display it
                              // (e.g. "refund queued for retry", "return leg failed").
                              if (res.warning) setCancelWarning(res.warning);
                            } else {
                              setCancelError(res.error || 'Failed to cancel order.');
                            }
                          } catch {
                            setCancelError('An error occurred while cancelling order.');
                          } finally {
                            setIsCancelling(false);
                          }
                        }}
                        disabled={isCancelling}
                        className="flex-1 py-3 bg-red-600 text-white rounded-xl text-[9px] font-black uppercase tracking-[0.2em] hover:bg-red-700 disabled:opacity-50 transition-all font-mono shadow-sm"
                      >
                        {isCancelling ? 'Cancelling...' : 'Yes, Cancel Order'}
                      </button>
                      <button
                        onClick={() => {
                          setShowCancelConfirm(false);
                          setCancelInputReason('');
                          setCancelError(null);
                          onRequestCollapseSheet?.();
                        }}
                        disabled={isCancelling}
                        className="px-6 py-3 bg-white border border-slate-200 text-slate-600 rounded-xl text-[9px] font-black uppercase tracking-[0.2em] hover:bg-slate-50 transition-all font-mono"
                      >
                        Keep Order
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row items-center justify-between gap-4 font-mono">
                    <div className="text-left">
                      <h4 className="text-xs font-black uppercase tracking-widest text-slate-800">
                        {FREE_CANCEL_STATUSES.includes(status) && timeLeft > 0
                          ? `Need to cancel? (${timeLeft}s remaining)`
                          : 'Need to cancel?'}
                      </h4>
                      <p className="text-[8px] font-bold text-slate-400 uppercase tracking-wider leading-relaxed">
                        {FREE_CANCEL_STATUSES.includes(status) && timeLeft > 0
                          ? 'You can self-cancel within this window for a full refund.'
                          : status === 'out_for_delivery'
                            // S2-06: stage 3 retains the cancellation fee + the
                            // delivery fee (paid once to the rider); GST is refunded.
                            ? 'Your rider is on the way. Cancelling retains the delivery fee and any cancellation fee. The rider will return your food.'
                            // S2-06: stage 1/2 never retains the delivery fee —
                            // only the cancellation fee can be deducted.
                            : riderPhone
                              ? 'A rider is assigned. Cancelling now refunds the delivery fee — only any cancellation fee is deducted.'
                              : 'Your order is being prepared. A full refund (minus any cancellation fee) will be processed.'}
                      </p>
                      {cancelPreview && (previewRefundText || previewRetainedText) && (
                        <p
                          data-testid="cancel-refund-preview"
                          className="text-[9px] font-bold text-red-500 uppercase tracking-wider leading-relaxed mt-1"
                        >
                          {previewRefundText}
                          {previewRetainedText ? ` ${previewRetainedText}` : ''}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-col sm:flex-row items-stretch gap-3 w-full sm:w-auto">
                      <button
                        onClick={() => {
                          onRefreshPreview?.();
                          setShowCancelConfirm(true);
                        }}
                        className="w-full sm:w-auto px-6 py-3 border border-red-200 text-red-600 rounded-xl text-[9px] font-black uppercase tracking-[0.2em] hover:bg-red-50 transition-all font-mono shadow-sm"
                      >
                        Cancel Order
                      </button>
                      {restaurant.phone ? (
                        <a
                          href={`tel:${restaurant.phone.replace(/\s/g, '')}`}
                          className="flex items-center justify-center gap-2 px-6 py-3 bg-red-600 text-white rounded-xl text-[9px] font-black uppercase tracking-[0.2em] hover:bg-red-700 transition-all font-mono shadow-md w-full sm:w-auto text-center"
                        >
                          <Phone size={12} /> Call Restaurant
                        </a>
                      ) : null}
                    </div>
                  </div>
                )
              ) : (
                <div className="flex flex-col sm:flex-row items-center justify-between gap-4 font-mono">
                  <div className="text-left">
                    <h4 className="text-xs font-black uppercase tracking-widest text-slate-800">
                      Need to cancel or change details?
                    </h4>
                    <p className="text-[8px] font-bold text-slate-400 uppercase tracking-wider leading-relaxed">
                      Please call the restaurant directly to request changes.
                    </p>
                  </div>
                  {restaurant.phone ? (
                    <a
                      href={`tel:${restaurant.phone.replace(/\s/g, '')}`}
                      className="flex items-center justify-center gap-2 px-6 py-3 bg-red-600 text-white rounded-xl text-[9px] font-black uppercase tracking-[0.2em] hover:bg-red-700 transition-all font-mono shadow-md w-full sm:w-auto text-center"
                    >
                      <Phone size={12} /> Call Restaurant
                    </a>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Connection Status Footer — BUG-08: shows real connection state */}
      <div className="pt-8 border-t border-slate-100/50 flex flex-col items-center gap-4">
        <div className={`flex items-center gap-3 px-4 py-2 rounded-full border shadow-sm ${
          realtimeConnected
            ? 'bg-emerald-50 border-emerald-100 shadow-emerald-50/50'
            : 'bg-amber-50 border-amber-100 shadow-amber-50/50'
        }`}>
          <div className="relative">
            <div className={`status-glow -top-1 -left-1 ${
              realtimeConnected ? 'bg-emerald-500' : 'bg-amber-500'
            }`} />
            <Wifi size={14} className={realtimeConnected ? 'text-emerald-500' : 'text-amber-500'} />
          </div>
          <span className={`text-[9px] font-black uppercase tracking-widest font-mono ${
            realtimeConnected ? 'text-emerald-600' : 'text-amber-600'
          }`}>
            {realtimeConnected ? 'Live Sync: Active' : 'Reconnecting...'}
          </span>
        </div>
        <p className="text-[8px] font-bold text-slate-300 uppercase tracking-[0.2em] text-center">
          {`${restaurant.name} Delivery Network`}
        </p>
      </div>
    </div>
  );
}