'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import { CheckCircle2, ChefHat, Truck, Package, AlertCircle, Wifi, Phone, Map, Clock, UtensilsCrossed, Bike, Check, X } from 'lucide-react';
import { getRiderLocationForOrder } from '@/app/actions/trackActions';
import dynamic from 'next/dynamic';

const LiveRiderMap = dynamic(() => import('@/components/LiveRiderMap'), { ssr: false });
import { restaurant } from '../../config/restaurant';
import type { CancelRefundPreview } from '@/lib/cancellation';
import type { CustomerUnavailableTrackerSummary } from '@/lib/customerUnavailable';
import { resolveReleaseAnchorMs } from '@/lib/releaseWindow';
import { formatINR } from '@/lib/money';
import { TRACKER_MUTED_TEXT, TRACKER_MUTED_TEXT_ON_TINT, TRACKER_STEP_STYLES } from '@/lib/trackerTextStyles';
import RapidoRoadScene from '@/components/RapidoRoadScene';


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

// ADR-0001 D3: fix age above which the tracker shows its recalibrating state.
const RECALIBRATING_FIX_AGE_MS = 90_000;

function getRiderInitials(name?: string | null): string {
  if (!name) return 'DR';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'DR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export default function OrderTracker({
  orderId,
  initialStatus,
  initialRiderPhone,
  riderName = null,
  initialRapidoBookedAt,
  etaMinutesProp = null,
  riderIdProp = null,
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
  paidAt = null,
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
  riderName?: string | null;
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
  /** Payment capture time — the free-cancel countdown anchor for online orders. */
  paidAt?: string | null;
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
  const previewRetainedParts = isOnlinePay && cancelPreview
    ? [
        cancelPreview.cancellationFee > 0
          ? `${formatINR(cancelPreview.cancellationFee)} cancellation fee`
          : null,
        cancelPreview.keptDeliveryFee > 0
          ? `${formatINR(cancelPreview.keptDeliveryFee)} delivery fee`
          : null,
      ].filter((part): part is string => Boolean(part))
    : [];
  const previewRetainedText =
    previewRetainedParts.length === 0
      ? null
      : `${
          previewRetainedParts.length > 1
            ? `${previewRetainedParts.slice(0, -1).join(', ')} and ${previewRetainedParts[previewRetainedParts.length - 1]}`
            : previewRetainedParts[0]
        } ${previewRetainedParts.length > 1 ? 'are' : 'is'} retained.`;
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

    const createdTime =
      resolveReleaseAnchorMs({
        payment_method: initialPaymentMethod,
        paid_at: paidAt,
        created_at: createdAt,
      }) ?? getServerTime();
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
  }, [createdAt, paidAt, initialPaymentMethod, status, getServerTime, freeWindowMs]);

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

  // ADR-0001 D2/D3: the customer-facing state while the velocity guard holds
  // the last trusted fix. Trigger uses only the existing poll payload.
  const fixAgeMs =
    fixTs !== null && Number.isFinite(fixTs) ? getServerTime() - fixTs : null;
  const showRecalibrating =
    now !== null &&
    status === 'out_for_delivery' &&
    !rapidoBookedAt &&
    riderLocation !== null &&
    fixAgeMs !== null &&
    fixAgeMs > RECALIBRATING_FIX_AGE_MS;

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
      {showRecalibrating && (
        <div
          data-testid="tracker-recalibrating"
          role="status"
          aria-live="polite"
          className="absolute left-1/2 top-1/2 z-30 w-80 max-w-[90%] -translate-x-1/2 -translate-y-1/2 rounded-3xl border border-amber-200 bg-white/95 px-6 py-5 text-center shadow-xl"
        >
          <p className="text-[10px] font-black uppercase tracking-[0.2em] text-amber-600">
            Recalibrating position
          </p>
          <p className="mt-2 text-xs font-medium leading-relaxed text-slate-600">
            {"We're re-establishing the rider's live location — the map will catch up shortly."}
          </p>
        </div>
      )}
      {showWaitingChip && (
        <span className={`absolute left-1/2 top-24 z-20 -translate-x-1/2 whitespace-nowrap px-4 py-2 rounded-full bg-white/95 ${TRACKER_MUTED_TEXT_ON_TINT} text-[9px] font-black uppercase tracking-widest shadow-lg`}>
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

  const currentStepIndex = Math.max(0, steps.findIndex((s) => s.id === status));
  const progressPct = (currentStepIndex / (steps.length - 1)) * 100;
  const isPostAssignment =
    !isRapidoDelivery &&
    (status === 'ready' ||
      status === 'out_for_delivery' ||
      (status === 'preparing' && Boolean(riderIdProp || riderPhone || riderName)));
  const isOutForDelivery = status === 'out_for_delivery';

  return (
    <div
      className={`glass-panel rounded-glass flex flex-col relative overflow-hidden ${
        isPostAssignment || isRapidoDelivery ? 'p-4 sm:p-6 gap-4 sm:gap-5' : 'p-6 sm:p-10 gap-8 sm:gap-12'
      }`}
    >
      {/* Background Decorator */}
      <div className="absolute -top-24 -right-24 w-64 h-64 bg-primary/5 rounded-full blur-[80px] pointer-events-none" />

      {status === 'cancelled' ? (
        <div className="flex flex-col gap-6 py-6 text-red-500">
          <div className="flex flex-col items-center justify-center gap-4 text-center">
            <AlertCircle size={80} strokeWidth={1} className="animate-pulse" />
            <div>
              <h3 className="text-2xl font-black font-mono tracking-tighter">ORDER CANCELLED</h3>
              {cancelledBy === 'auto' && (
                <p className={`${TRACKER_MUTED_TEXT} font-bold uppercase tracking-widest text-xs mt-2`}>
                  Auto-cancelled: Restaurant did not accept in time
                </p>
              )}
              {cancelledBy === 'owner' && (
                <p className={`${TRACKER_MUTED_TEXT} font-bold uppercase tracking-widest text-xs mt-2`}>
                  Rejected: The restaurant declined this order
                </p>
              )}
              {cancelledBy === 'customer' && (
                <p className={`${TRACKER_MUTED_TEXT} font-bold uppercase tracking-widest text-xs mt-2`}>
                  Cancelled by you
                </p>
              )}
              {!cancelledBy && (
                <p className={`${TRACKER_MUTED_TEXT} font-bold uppercase tracking-widest text-xs mt-2`}>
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
            <h4 className={`text-xs font-black uppercase tracking-widest ${TRACKER_MUTED_TEXT_ON_TINT} flex items-center gap-2`}>
              💬 Need Help? Tell us what happened:
            </h4>
            
            {customerHelpMessage ? (
              <div className="bg-emerald-50/50 border border-emerald-100/50 text-emerald-800 p-4 rounded-2xl flex flex-col gap-1">
                <span className="text-[9px] font-black uppercase tracking-widest font-mono text-emerald-600">✓ Help Request Sent</span>
                <p className="text-xs font-medium leading-relaxed font-mono">
                  &ldquo;{customerHelpMessage}&rdquo;
                </p>
                <span className={`text-[8px] font-bold ${TRACKER_MUTED_TEXT_ON_TINT} uppercase tracking-wider mt-1`}>
                  We will contact you shortly on your registered phone number.
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <textarea
                  placeholder="Type your issue here (e.g. wrong address, need cancellation update, incorrect items)..."
                  className="w-full min-h-[100px] p-4 bg-white border border-slate-200 rounded-2xl text-xs font-mono placeholder-slate-500 focus:outline-none focus:border-slate-400 focus:ring-1 focus:ring-slate-400 transition-all resize-none text-slate-800"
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
                <p className={`text-[9px] font-bold ${TRACKER_MUTED_TEXT} uppercase tracking-[0.2em] text-center`}>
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
            <p className={`text-[8px] font-medium ${TRACKER_MUTED_TEXT} text-center max-w-sm leading-relaxed mt-2 uppercase tracking-wide`}>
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
            <div className="mb-6 p-4 bg-white rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-slate-900 text-white rounded-xl flex items-center justify-center">
                  <Clock size={18} />
                </div>
                <div>
                  <h4 className={`text-[11px] font-black ${TRACKER_MUTED_TEXT} uppercase tracking-widest`}>Estimated Arrival</h4>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-2xl font-black text-slate-900 tracking-tighter">
                      {etaMinutesProp > 0 ? etaMinutesProp : 'Soon'}
                    </span>
                    {etaMinutesProp > 0 && <span className="text-xs font-bold text-slate-500 uppercase">Mins</span>}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Rapido delivery card — no in-app rider, SMS holds tracking link and OTP */}
          {isRapidoDelivery && (
            <motion.div
              initial={{ opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              data-testid="rapido-delivery-card"
              className="p-5 bg-white rounded-2xl border border-slate-200 shadow-sm space-y-1.5"
            >
              <p className="text-[11px] font-bold uppercase tracking-widest text-slate-500">
                DELIVERY PARTNER
              </p>
              <h4 className="font-heading text-xl font-bold text-slate-900">
                Arriving via Rapido
              </h4>
              <p className="text-sm font-medium text-slate-700 pt-1">
                Your order is coming by Rapido.
              </p>
              <p className="text-xs font-medium text-slate-600 leading-relaxed">
                Check your SMS from Rapido for the tracking link and delivery OTP. Share the OTP only after you receive the parcel.
              </p>
            </motion.div>
          )}

          {/* Live map — full-screen background layer behind the sheet.
              For Rapido OFD, render decorative road art instead of any map layer.
              `undefined` portal node = standalone render (unit tests); explicit
              null = page hasn't mounted the bg node yet, skip one frame. */}
          {mapPortalNode === undefined ? (
            <div
              className={`relative mb-6 h-[300px] w-full overflow-hidden rounded-3xl border border-slate-100 ${
                isRapidoDelivery ? 'bg-slate-100' : 'bg-slate-900'
              }`}
            >
              {isRapidoDelivery ? <RapidoRoadScene /> : mapLayerContent}
            </div>
          ) : mapPortalNode ? (
            createPortal(isRapidoDelivery ? <RapidoRoadScene /> : mapLayerContent, mapPortalNode)
          ) : null}

          {isRapidoDelivery ? null : isPostAssignment ? (
            <div className="flex flex-col gap-4">
              {/* Rider Identity Header (Ready & Out-for-Delivery) */}
              <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-100">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-12 h-12 rounded-full bg-slate-900 text-white font-black text-sm flex items-center justify-center shrink-0">
                    {getRiderInitials(riderName)}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-heading text-lg font-bold text-slate-900 truncate">
                      {riderName || 'Delivery Partner'}
                    </h3>
                    <p className="text-xs font-medium text-slate-600">
                      {isOutForDelivery ? 'Rider is arriving shortly...' : 'Assigned to your order'}
                    </p>
                  </div>
                </div>
                {riderPhone && (
                  <a
                    href={`tel:${riderPhone}`}
                    aria-label="Call Rider"
                    className="w-11 h-11 rounded-full bg-[#E23744] text-white flex items-center justify-center shrink-0 shadow-md hover:bg-[#c82d39] transition-colors"
                  >
                    <Phone size={18} aria-hidden="true" />
                    <span className="sr-only">Call Rider</span>
                  </a>
                )}
              </div>

              {/* Compact 3-stage line: Confirmed -> On the way · NOW -> Delivered */}
              <div
                data-testid="compact-stage-progress"
                className="flex items-start justify-between gap-2 px-1"
              >
                <div
                  data-testid="tracker-step-confirmed"
                  data-step-status="completed"
                  className="flex flex-col items-center gap-2 text-center"
                >
                  <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-sm">
                    <Check size={20} strokeWidth={2.5} aria-hidden="true" />
                  </div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-900">
                    Confirmed
                  </span>
                </div>

                <div className="flex-1 h-0.5 mt-5 rounded-full bg-emerald-500" />

                <div
                  data-testid="tracker-step-out_for_delivery"
                  data-step-status={isOutForDelivery ? 'current' : 'pending'}
                  className="flex flex-col items-center gap-2 text-center"
                >
                  <div className="w-11 h-11 rounded-xl bg-[#E23744] text-white flex items-center justify-center shadow-sm">
                    <Bike size={20} aria-hidden="true" />
                  </div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-[#E23744]">
                    On the way · NOW
                  </span>
                </div>

                <div className="flex-1 h-0.5 mt-5 rounded-full bg-slate-200" />

                <div
                  data-testid="tracker-step-delivered"
                  data-step-status="pending"
                  className="flex flex-col items-center gap-2 text-center"
                >
                  <div className="w-11 h-11 rounded-xl bg-white border-2 border-slate-300 text-slate-600 flex items-center justify-center">
                    <Package size={18} aria-hidden="true" />
                  </div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-600">
                    Delivered
                  </span>
                </div>
              </div>

              {/* Delivery code card: placeholder before pickup, 4 digit boxes at out_for_delivery */}
              {isOutForDelivery ? (
                initialDeliveryCode ? (
                  <div
                    data-testid="delivery-handover-code-card"
                    className="p-5 bg-white rounded-2xl border border-slate-200 shadow-sm text-center"
                  >
                    <h4 className="text-[11px] font-black text-slate-600 uppercase tracking-widest mb-3">
                      Share this code with your rider at handover
                    </h4>
                    <span className="sr-only">{initialDeliveryCode}</span>
                    <div
                      data-testid="delivery-handover-code-value"
                      aria-hidden="true"
                      className="flex items-center justify-center gap-2.5 my-3"
                    >
                      {initialDeliveryCode
                        .trim()
                        .slice(0, 4)
                        .split('')
                        .map((digit, idx) => (
                          <span
                            key={idx}
                            data-testid={`delivery-code-digit-${idx}`}
                            className="w-12 h-14 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center text-2xl font-black font-mono text-slate-900"
                          >
                            {digit}
                          </span>
                        ))}
                    </div>
                    <p className="text-xs font-medium text-slate-500 mt-2">
                      Give this 4-digit delivery code to your rider only when they hand over your order.
                    </p>
                  </div>
                ) : null
              ) : (
                <div
                  data-testid="delivery-code-placeholder"
                  className="p-4 bg-white rounded-2xl border border-slate-200"
                >
                  <p className="text-[11px] font-black uppercase tracking-widest text-slate-600 mb-1">
                    Delivery Code
                  </p>
                  <p className="text-sm font-medium text-slate-700">
                    Your code appears here when the rider picks up your order.
                  </p>
                </div>
              )}
            </div>
          ) : (
            /* Pre-assignment 5-row stepper (confirmed / cooking / created) */
            <div className="relative">
              <div className="absolute left-[23px] top-6 bottom-6 w-[2px] bg-slate-100">
                <motion.div
                  data-testid="tracker-progress-fill"
                  initial={{ height: 0 }}
                  animate={{ height: `${progressPct}%` }}
                  style={{ height: `${progressPct}%` }}
                  className="w-full bg-primary shadow-[0_0_15px_rgba(225,29,72,0.4)]"
                />
              </div>
              <div className="relative z-10 space-y-12">
                {steps.map((step, index) => {
                  const stepStatus = getStepStatus(step.id, index);
                  const isCompleted = stepStatus === 'completed';
                  const isActive = stepStatus === 'current';
                  const stepStyle = TRACKER_STEP_STYLES[stepStatus];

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
                        className={`w-12 h-12 rounded-2xl flex items-center justify-center shadow-lg border-2 ${stepStyle.icon}`}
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
                            className={`uppercase tracking-[0.15em] text-sm font-mono transition-colors duration-500 ${stepStyle.label}`}
                          >
                            {step.label}
                          </h3>
                          {isActive && <div className="status-glow bg-primary top-1" />}
                        </div>
                        <p
                          className={`text-xs leading-relaxed transition-colors duration-500 ${stepStyle.description}`}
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
          )}

          {/* Customer cancel / call support — available until the order is delivered */}
          {CANCELLABLE_STATUSES.includes(status) && (
            <div className="mt-8">
              {onCancel ? (
                showCancelConfirm ? (
                  <div
                    data-testid="cancel-confirmation-sheet"
                    className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xl flex flex-col gap-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="font-heading text-xl font-bold text-slate-900">
                          Cancel this order?
                        </h3>
                        <p className="text-xs font-medium text-slate-600 mt-1">
                          {FREE_CANCEL_STATUSES.includes(status) && timeLeft > 0
                            ? `Are you absolutely sure you want to cancel? (${timeLeft}s) — Please provide an optional reason for cancellation:`
                            : 'Are you absolutely sure you want to cancel? Late cancellation — refund may be partial. Cancellation and delivery fees may be retained; food GST is refunded.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label="Close cancel sheet"
                        onClick={() => {
                          setShowCancelConfirm(false);
                          setCancelInputReason('');
                          setCancelError(null);
                          onRequestCollapseSheet?.();
                        }}
                        className="w-11 h-11 rounded-full border border-slate-200 text-slate-600 flex items-center justify-center hover:bg-slate-50 shrink-0"
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    </div>

                    {isOnlinePay && cancelPreview && (previewRefundText || previewRetainedText) && (
                      <div data-testid="cancel-refund-confirm" className="space-y-4">
                        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4">
                          <p className="text-[11px] font-black uppercase tracking-widest text-slate-700">
                            Refund if you cancel now
                          </p>
                          <p className="text-2xl font-black text-emerald-700 tabular-nums mt-1">
                            {formatINR(cancelPreview.refundAmount)}
                          </p>
                          <p className="text-xs font-medium text-slate-700 mt-1">
                            {status === 'out_for_delivery'
                              ? isRapidoDelivery
                                ? 'Your order is out for delivery with Rapido. Cancelling may retain the delivery fee and food GST.'
                                : 'The rider will return your food.'
                              : cancelPreview.keptDeliveryFee > 0 || cancelPreview.cancellationFee > 0
                                ? cancelPreview.taxEnabled && cancelPreview.foodGst > 0
                                  ? 'Food and GST are refunded; retained fees are itemized below.'
                                  : 'Retained fees are itemized below.'
                                : 'Full refund to your original payment method.'}
                          </p>
                        </div>

                        {cancelPreview.itemsSubtotal == null && previewRetainedText && (
                          <p className="text-xs font-medium text-slate-600 leading-relaxed">
                            {previewRetainedText}
                          </p>
                        )}

                        {cancelPreview.itemsSubtotal != null && (
                          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2.5 text-sm text-slate-700">
                            <div className="flex justify-between">
                              <span>Sub Total</span>
                              <span className="tabular-nums font-semibold">{formatINR(cancelPreview.itemsSubtotal)}</span>
                            </div>
                            {(cancelPreview.discountAmount ?? 0) > 0 && (
                              <div className="flex justify-between text-emerald-700">
                                <span>Discount</span>
                                <span className="tabular-nums font-semibold">-{formatINR(cancelPreview.discountAmount ?? 0)}</span>
                              </div>
                            )}
                            {cancelPreview.taxEnabled && cancelPreview.foodGst > 0 && (
                              <div className="flex justify-between">
                                <span>GST ({cancelPreview.taxRate || 5}%)</span>
                                <span className="tabular-nums font-semibold">{formatINR(cancelPreview.foodGst)}</span>
                              </div>
                            )}
                            {cancelPreview.deliveryFee != null && (
                              <div className="flex justify-between">
                                <span>Delivery fee</span>
                                <span className="tabular-nums font-semibold">{formatINR(cancelPreview.deliveryFee)}</span>
                              </div>
                            )}
                            <div className="flex justify-between font-bold text-slate-900 border-t border-slate-100 pt-2">
                              <span>Order total</span>
                              <span className="tabular-nums">{formatINR(cancelPreview.totalAmount)}</span>
                            </div>
                            {cancelPreview.cancellationFee > 0 && (
                              <div className="flex justify-between text-red-700">
                                <span>Cancellation fee retained</span>
                                <span className="tabular-nums">-{formatINR(cancelPreview.cancellationFee)}</span>
                              </div>
                            )}
                            {cancelPreview.keptDeliveryFee > 0 && (
                              <div className="flex justify-between text-red-700">
                                <span>Delivery fee retained</span>
                                <span className="tabular-nums">-{formatINR(cancelPreview.keptDeliveryFee)}</span>
                              </div>
                            )}
                            <div className="flex justify-between font-black text-emerald-700 border-t border-slate-200 pt-2.5 text-base">
                              <span>Refund to you</span>
                              <span className="tabular-nums">{formatINR(cancelPreview.refundAmount)}</span>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <label
                        htmlFor="cancel-reason-input"
                        className="block text-[11px] font-black uppercase tracking-widest text-slate-600"
                      >
                        Reason (optional)
                      </label>
                      <textarea
                        id="cancel-reason-input"
                        rows={2}
                        placeholder="E.g. ordered wrong items, changed my mind..."
                        className="w-full p-3 bg-white border border-slate-200 rounded-xl text-xs placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-[#E23744] focus:border-[#E23744] transition-all resize-none text-slate-800"
                        value={cancelInputReason}
                        onChange={(e) => setCancelInputReason(e.target.value)}
                        disabled={isCancelling}
                      />
                    </div>

                    {cancelError && (
                      <p className="text-xs font-bold text-red-600">
                        {cancelError}
                      </p>
                    )}

                    <div className="flex flex-col gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setShowCancelConfirm(false);
                          setCancelInputReason('');
                          setCancelError(null);
                          onRequestCollapseSheet?.();
                        }}
                        disabled={isCancelling}
                        className="w-full py-3 bg-white border border-slate-200 text-slate-800 rounded-xl text-xs font-black uppercase tracking-widest hover:bg-slate-50 transition-colors"
                      >
                        Keep Order
                      </button>
                      <button
                        type="button"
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
                        className="w-full py-3 bg-[#E23744] text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[#c82d39] disabled:opacity-50 transition-colors shadow-sm"
                      >
                        {isCancelling ? 'Cancelling...' : 'Yes, Cancel Order'}
                      </button>
                    </div>
                  </div>
                ) : isRapidoDelivery ? (
                  <div className="flex flex-col gap-3">
                    <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3">
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">
                          Need to cancel?
                        </h4>
                        <p className="text-xs font-medium text-slate-600 mt-1 leading-relaxed">
                          Your order is out for delivery with Rapido. Cancelling may retain the delivery fee and food GST.
                        </p>
                        {cancelPreview && (previewRefundText || previewRetainedText) && (
                          <p
                            data-testid="cancel-refund-preview"
                            className="text-xs font-semibold text-red-600 mt-1"
                          >
                            {previewRefundText}
                            {previewRetainedText ? ` ${previewRetainedText}` : ''}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onRefreshPreview?.();
                          setShowCancelConfirm(true);
                        }}
                        className="w-full py-3 bg-white border border-slate-200 text-slate-900 rounded-xl text-xs font-black uppercase tracking-widest hover:bg-slate-50 transition-colors"
                      >
                        Cancel order
                      </button>
                    </div>
                    {restaurant.phone ? (
                      <a
                        href={`tel:${restaurant.phone.replace(/\s/g, '')}`}
                        className="flex items-center justify-center gap-2 w-full py-3.5 bg-[#E23744] text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[#c82d39] transition-colors shadow-sm"
                      >
                        <Phone size={14} aria-hidden="true" /> Call Restaurant
                      </a>
                    ) : null}
                  </div>
                ) : isPostAssignment ? (
                  isOutForDelivery ? (
                    <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3">
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">
                          Need to cancel?
                        </h4>
                        <p className="text-xs font-medium text-slate-600 mt-1 leading-relaxed">
                          Your rider is on the way. Cancelling retains the delivery fee; food GST is refunded. The rider will return your food.
                        </p>
                        {cancelPreview && (previewRefundText || previewRetainedText) && (
                          <p
                            data-testid="cancel-refund-preview"
                            className="text-xs font-semibold text-red-600 mt-1"
                          >
                            {previewRefundText}
                            {previewRetainedText ? ` ${previewRetainedText}` : ''}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onRefreshPreview?.();
                          setShowCancelConfirm(true);
                        }}
                        className="w-full py-3 border border-slate-200 text-slate-900 rounded-xl text-xs font-black uppercase tracking-widest hover:bg-slate-50 transition-colors"
                      >
                        Cancel Order
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {cancelPreview && (previewRefundText || previewRetainedText) && (
                        <p
                          data-testid="cancel-refund-preview"
                          className="text-xs font-semibold text-red-600 text-center"
                        >
                          {previewRefundText}
                          {previewRetainedText ? ` ${previewRetainedText}` : ''}
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onRefreshPreview?.();
                          setShowCancelConfirm(true);
                        }}
                        className="w-full py-3.5 bg-white border border-slate-200 text-slate-900 rounded-xl text-xs font-black uppercase tracking-widest hover:bg-slate-50 transition-colors"
                      >
                        Cancel Order
                      </button>
                      {restaurant.phone ? (
                        <a
                          href={`tel:${restaurant.phone.replace(/\s/g, '')}`}
                          className="flex items-center justify-center gap-2 w-full py-3.5 bg-[#E23744] text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[#c82d39] transition-colors shadow-sm"
                        >
                          <Phone size={14} aria-hidden="true" /> Call Restaurant
                        </a>
                      ) : null}
                    </div>
                  )
                ) : (
                  <div className="p-6 bg-red-50/50 rounded-[2rem] border border-red-100 flex flex-col sm:flex-row items-center justify-between gap-4 font-mono">
                    <div className="text-left">
                      <h4 className="text-xs font-black uppercase tracking-widest text-slate-800">
                        {FREE_CANCEL_STATUSES.includes(status) && timeLeft > 0
                          ? `Need to cancel? (${timeLeft}s remaining)`
                          : 'Need to cancel?'}
                      </h4>
                      <p className={`text-[8px] font-bold ${TRACKER_MUTED_TEXT_ON_TINT} uppercase tracking-wider leading-relaxed`}>
                        {FREE_CANCEL_STATUSES.includes(status) && timeLeft > 0
                          ? 'You can self-cancel within this window for a full refund.'
                          : riderPhone
                            ? 'A rider is assigned. Cancelling now retains the delivery fee; your food amount and GST will be refunded.'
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
                <div className="p-6 bg-red-50/50 rounded-[2rem] border border-red-100 flex flex-col sm:flex-row items-center justify-between gap-4 font-mono">
                  <div className="text-left">
                    <h4 className="text-xs font-black uppercase tracking-widest text-slate-800">
                      Need to cancel or change details?
                    </h4>
                    <p className={`text-[8px] font-bold ${TRACKER_MUTED_TEXT_ON_TINT} uppercase tracking-wider leading-relaxed`}>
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
        {!isRapidoDelivery && (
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
        )}
        <p className={`text-[8px] font-bold ${TRACKER_MUTED_TEXT} uppercase tracking-[0.2em] text-center`}>
          {`${restaurant.name} Delivery Network`}
        </p>
      </div>
    </div>
  );
}