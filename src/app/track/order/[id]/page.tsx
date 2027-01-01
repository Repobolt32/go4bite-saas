"use client";

import { useEffect, useState, useRef, useCallback } from 'react';
import { useParams } from 'next/navigation';
import { getOrderTrackingData, getCancelPreview, type RiderLocationResult } from '@/app/actions/trackActions';
import { cancelOrder, sendHelpMessage } from '@/app/actions/orderActions';
import Header from '@/components/Header';
import OrderTracker from '@/components/OrderTracker';
import TrackerSheet from '@/components/TrackerSheet';
import type { OrderRecord } from '@/types/orders';
import type { CancelRefundPreview } from '@/lib/cancellation';
import type { CustomerUnavailableTrackerSummary } from '@/lib/customerUnavailable';
import { ReceiptText, ChevronLeft, Check, Phone } from 'lucide-react';
import Link from 'next/link';
import { logger } from '@/lib/logger';
import { formatFriendlyId } from '@/lib/formatFriendlyId';
import { TRACKER_MUTED_TEXT } from '@/lib/trackerTextStyles';
import DishRatingPrompt from '@/components/DishRatingPrompt';
import { restaurant } from '../../../../../config/restaurant';

function formatDeliveredTime(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
}

export default function SingleOrderPage() {
  const params = useParams();
  const [order, setOrder] = useState<OrderRecord | null>(null);
  const [viewer, setViewer] = useState<'session' | 'link'>('session');
  const [trackingToken, setTrackingToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [expandSignal, setExpandSignal] = useState(0);
  const [collapseSignal, setCollapseSignal] = useState(0);
  const [serverNow, setServerNow] = useState<string | null>(null);
  const [riderLocation, setRiderLocation] = useState<RiderLocationResult | null>(null);
  const [etaMinutes, setEtaMinutes] = useState<number | null>(null);
  const [riderName, setRiderName] = useState<string | null>(null);
  const [showDeliveredBill, setShowDeliveredBill] = useState(false);
  const [showDeliveredRating, setShowDeliveredRating] = useState(false);
  const [showDeliveredHelp, setShowDeliveredHelp] = useState(false);
  const [deliveredHelpInput, setDeliveredHelpInput] = useState('');
  const [deliveredHelpSending, setDeliveredHelpSending] = useState(false);
  const [deliveredHelpSent, setDeliveredHelpSent] = useState(false);
  const [deliveredHelpError, setDeliveredHelpError] = useState<string | null>(null);
  const [freeWindowSeconds, setFreeWindowSeconds] = useState<number>(30);
  const [deliveryCode, setDeliveryCode] = useState<string | null>(null);
  const [customerUnavailable, setCustomerUnavailable] = useState<CustomerUnavailableTrackerSummary | null>(null);
  const [cancelPreview, setCancelPreview] = useState<CancelRefundPreview | null>(null);
  const [bgPortalNode, setBgPortalNode] = useState<HTMLDivElement | null>(null);
  // S6 (#6): a failed poll must be visible, not silent.
  const [reconnecting, setReconnecting] = useState(false);

  // S6 (#6): monotonic ordering guard — only the freshest completed response may
  // render, so a slow stale response never overwrites a newer rendered position.
  const pollSeqRef = useRef(0);
  const lastAppliedSeqRef = useRef(0);

  // BUG-03 fix: Use ref to avoid stale closure in polling callback.
  // This lets the interval always compare against the latest status without
  // being listed as a useEffect dependency (which would tear down the subscription
  // on every status change).
  const orderStatusRef = useRef<string | null>(null);
  useEffect(() => {
    orderStatusRef.current = order?.order_status ?? null;
  }, [order?.order_status]);

  // BUG-07: payment_status changes (requires_refund / refunded) must reach the
  // tracker even when order_status is unchanged.
  const paymentStatusRef = useRef<string | null>(null);
  useEffect(() => {
    paymentStatusRef.current = order?.payment_status ?? null;
  }, [order?.payment_status]);

  const refreshPreview = useCallback(async () => {
    if (!params.id || viewer === 'link') return;
    try {
      const res = await getCancelPreview(params.id as string);
      setCancelPreview(res.success ? res.data : null);
    } catch {
      setCancelPreview(null);
    }
  }, [params.id, viewer]);

  useEffect(() => {
    refreshPreview();
  }, [refreshPreview]);

  const fetchOrder = useCallback(async (tokenOverride?: string | null): Promise<'ok' | 'not_found' | 'server_error' | 'rate_limited'> => {
    if (!params.id) return 'not_found';
    const seq = ++pollSeqRef.current;
    try {
      const activeToken = tokenOverride !== undefined ? tokenOverride : trackingToken;
      const result = await getOrderTrackingData(params.id as string, activeToken || undefined);
      if (result.success) {
        // Stale response (a newer poll already rendered): keep the newer data.
        if (seq > lastAppliedSeqRef.current) {
          lastAppliedSeqRef.current = seq;
          setOrder(result.order);
          setViewer(result.viewer);
          orderStatusRef.current = result.order.order_status;
          setServerNow(result.serverNow);
          setRiderLocation(result.riderLocation);
          setRiderName(result.riderName ?? null);
          setEtaMinutes(result.order.eta_minutes ?? null);
          setFreeWindowSeconds(result.freeWindowSeconds ?? 30);
          setDeliveryCode(result.deliveryCode ?? null);
          setCustomerUnavailable(result.customerUnavailable ?? null);
          setReconnecting(false);
          setLoadError(false);
        }
        setLoading(false);
        return 'ok';
      }
      if (seq > lastAppliedSeqRef.current && result.reason === 'server_error') setLoadError(true);
      return result.reason;
    } catch (err) {
      logger.error('[Track] Fetch error:', err);
      if (seq > lastAppliedSeqRef.current) setLoadError(true);
      return 'server_error';
    }
  }, [params.id, trackingToken]);

  useEffect(() => {
    if (!params.id) return;

    const urlToken = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('t') : null;
    if (urlToken) setTrackingToken(urlToken);

    let attempts = 0;
    const maxAttempts = 5;
    let pollForLoad: ReturnType<typeof setInterval> | null = null;
    let pollInterval: ReturnType<typeof setInterval> | null = null;
    let stopped = false;
    // S6 (#6): deterministic backoff for failed polls; reset on the first success.
    const RETRY_BACKOFF_MS = [2000, 4000, 8000];
    let consecutiveFailures = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const isTerminalStatus = (status?: string | null) =>
      status === 'delivered' || status === 'cancelled';
    const stopPolling = () => {
      stopped = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
    };

    const init = async () => {
      const success = await fetchOrder(urlToken);
      if (success === 'ok') {
        if (isTerminalStatus(orderStatusRef.current)) stopPolling();
        return;
      }

      // Poll until order appears (handles newly placed orders)
      pollForLoad = setInterval(async () => {
        const found = await fetchOrder(urlToken);
        if (found === 'ok') {
          if (pollForLoad) clearInterval(pollForLoad);
          setLoading(false);
          if (isTerminalStatus(orderStatusRef.current)) stopPolling();
          return;
        }
        // BUG-064: rate_limited is transient — keep retrying instead of
        // finalizing to a misleading "Order Not Found".
        if (found === 'rate_limited') return;

        attempts++;
        if (attempts >= maxAttempts) {
          if (pollForLoad) clearInterval(pollForLoad);
          setLoading(false);
        }
      }, 1000);
    };

    init();

    // IB5: Single unified poll chain fetching order + serverNow + rider location together.
    // S6 (#6): a failed poll is no longer dropped silently — it renders the
    // reconnecting indicator and schedules a backoff retry. The 10s cadence and
    // terminal-status stop are unchanged, and a slow stale response is discarded
    // by the seq guard so it can never overwrite a newer rendered position.
    const runPoll = async () => {
      if (stopped) return;
      const seq = ++pollSeqRef.current;
      try {
        const result = await getOrderTrackingData(params.id as string, urlToken || undefined);
        if (result.success) {
          if (seq > lastAppliedSeqRef.current) {
            lastAppliedSeqRef.current = seq;
            consecutiveFailures = 0;
            setReconnecting(false);
            setViewer(result.viewer);
            setServerNow(result.serverNow);
            setRiderLocation(result.riderLocation);
            setRiderName(result.riderName ?? null);
            setEtaMinutes(result.order.eta_minutes ?? null);
            setFreeWindowSeconds(result.freeWindowSeconds ?? 30);
            setDeliveryCode(result.deliveryCode ?? null);
            setCustomerUnavailable(result.customerUnavailable ?? null);
            if (
              result.order.order_status !== orderStatusRef.current ||
              result.order.payment_status !== paymentStatusRef.current
            ) {
              setOrder(result.order);
              orderStatusRef.current = result.order.order_status;
            }
            setLoading(false);
            if (isTerminalStatus(result.order.order_status)) {
              stopPolling();
            }
          }
        } else if (result.reason === 'rate_limited' || result.reason === 'server_error') {
          markPollFailure(seq);
        }
      } catch (err) {
        logger.error('[Track] Poll error:', err);
        markPollFailure(seq);
      }
    };

    const markPollFailure = (seq: number) => {
      // A stale failure is moot when a newer response already rendered.
      if (seq <= lastAppliedSeqRef.current) return;
      consecutiveFailures += 1;
      setReconnecting(true);
      if (retryTimer || stopped) return;
      const delay = RETRY_BACKOFF_MS[
        Math.min(consecutiveFailures - 1, RETRY_BACKOFF_MS.length - 1)
      ];
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void runPoll();
      }, delay);
    };

    if (!stopped) {
      pollInterval = setInterval(() => {
        void runPoll();
      }, 10000);
    }

    return () => {
      if (pollForLoad) clearInterval(pollForLoad);
      stopPolling();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id]); // Intentionally stable — no order.order_status dependency

  if (loading) {
    return (
      <div className="customer-type min-h-screen bg-gray-50">
        <Header />
        <div className="flex items-center justify-center pt-20">
          <div className="w-12 h-12 border-4 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="customer-type min-h-screen bg-gray-50">
        <Header />
        <div className="text-center pt-20">
          <h2 className="font-heading text-2xl font-bold text-gray-900">
            {loadError ? 'Something went wrong loading this order' : 'Order Not Found'}
          </h2>
        </div>
      </div>
    );
  }

  const handleCancel = async (reason?: string) => {
    const res = await cancelOrder(order.id, reason);
    if (res.success && 'data' in res && res.data) {
      setCancelPreview(null);
      setOrder((prev) =>
        prev
          ? {
              ...prev,
              order_status: 'cancelled',
              cancelled_by: 'customer',
              cancellation_stage:
                res.data?.cancellation_stage ?? prev.cancellation_stage,
              cancellation_fee_amount:
                res.data?.cancellation_fee_amount ?? prev.cancellation_fee_amount,
              cancellation_refund_amount:
                res.data?.cancellation_refund_amount ?? prev.cancellation_refund_amount,
            }
          : null
      );
    }
    return res;
  };

  const handleSendHelp = async (message: string) => {
    return await sendHelpMessage(order.id, message);
  };

  const itemsSubtotal = (order.items || []).reduce(
    (sum, item) => sum + (item.price_at_order || item.price || 0) * item.quantity,
    0
  );
  const deliveryFee = order.delivery_fee ?? 0;
  const discountAmount = order.discount_amount ?? 0;
  const taxAmount = Number(order.tax_amount ?? 0);
  const taxRate = Number(order.tax_rate ?? 0);

  if (order.order_status === 'delivered') {
    const deliveredAtLabel = formatDeliveredTime(order.delivered_at);
    const totalItemCount = (order.items || []).reduce((sum, i) => sum + (i.quantity || 1), 0);

    return (
      <div className="customer-type min-h-[100dvh] bg-gray-50 flex flex-col">
        <Header
          variant="light"
          rightSlot={
            <span className="flex items-center gap-2">
              <span
                data-testid="order-status-heading"
                className="whitespace-nowrap rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-black text-emerald-700 uppercase tracking-widest shadow-sm sm:text-sm"
              >
                delivered
              </span>
              <span className="text-xs font-bold text-slate-700">
                {formatFriendlyId(order.friendly_id, order.id)}
              </span>
            </span>
          }
        />

        <main className="mx-auto w-full max-w-lg flex-1 px-4 pt-20 pb-10 flex flex-col gap-5">
          {viewer !== 'link' && (
            <div>
              <Link
                href={`/track/${order.customer_phone}`}
                className={`inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 shadow-sm border border-slate-100 ${TRACKER_MUTED_TEXT} font-bold hover:text-primary transition-colors`}
              >
                <ChevronLeft size={18} />
                Back to List
              </Link>
            </div>
          )}

          {/* Delivered Hero Card */}
          <section className="rounded-3xl bg-white p-6 sm:p-8 border border-slate-100 shadow-sm text-center flex flex-col items-center">
            <div
              data-testid="tracker-step-delivered"
              data-step-status="current"
              className="w-16 h-16 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow-md mb-4"
            >
              <Check size={30} strokeWidth={2.5} aria-hidden="true" />
            </div>
            <h1 className="font-heading text-3xl font-bold text-slate-900">Delivered</h1>
            {deliveredAtLabel && (
              <p className="text-sm font-semibold text-slate-800 mt-1">
                Delivered at {deliveredAtLabel}
              </p>
            )}
            {riderName && (
              <p className="text-xs font-medium text-slate-600 mt-1">
                Delivered by {riderName}
              </p>
            )}
          </section>

          {/* Delivered Order Summary + Expandable Bill */}
          <section className="rounded-3xl bg-white p-6 border border-slate-100 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xs font-black uppercase tracking-widest text-slate-600">
                Order Summary
              </h2>
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                {totalItemCount} {totalItemCount === 1 ? 'Item' : 'Items'}
              </span>
            </div>

            <div className="space-y-3 mb-5">
              {order.items.map((item, idx) => (
                <div key={idx} className="flex items-center justify-between text-sm">
                  <span className="font-medium text-slate-900">
                    {item.name} × {item.quantity}
                  </span>
                  <span className="font-bold text-slate-900 tabular-nums ml-4">
                    Rs {(item.price_at_order || item.price || 0) * item.quantity}
                  </span>
                </div>
              ))}
            </div>

            <div className="pt-4 border-t border-dashed border-slate-200 flex items-end justify-between">
              <div>
                <p className="text-base font-bold text-slate-900">Total paid</p>
                <button
                  type="button"
                  aria-expanded={showDeliveredBill}
                  onClick={() => setShowDeliveredBill((prev) => !prev)}
                  className="text-xs font-black uppercase tracking-widest text-[#E23744] underline underline-offset-4 mt-1"
                >
                  {showDeliveredBill ? 'Hide Bill' : 'View Bill'}
                </button>
              </div>
              <span className="text-2xl font-black text-slate-900 tabular-nums">
                Rs {order.total_amount}
              </span>
            </div>

            {showDeliveredBill && (
              <div className="mt-4 pt-4 border-t border-slate-100 space-y-2 text-sm text-slate-600">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span className="tabular-nums font-semibold">Rs {itemsSubtotal}</span>
                </div>
                <div className="flex justify-between">
                  <span>Delivery Fee</span>
                  <span className="tabular-nums font-semibold">
                    {order.distance_km != null ? `Rs ${deliveryFee}` : 'Included'}
                  </span>
                </div>
                {discountAmount > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Discount</span>
                    <span className="tabular-nums font-semibold">-Rs {discountAmount}</span>
                  </div>
                )}
                {taxAmount > 0 && (
                  <div className="flex justify-between" data-testid="tracking-gst-row">
                    <span>GST ({taxRate}%)</span>
                    <span className="tabular-nums font-semibold">Rs {taxAmount.toFixed(2)}</span>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Actions: Rate Your Order + Need Help? */}
          <div className="mt-auto flex flex-col gap-3">
            {viewer !== 'link' && (
              <>
                <button
                  type="button"
                  aria-expanded={showDeliveredRating}
                  onClick={() => setShowDeliveredRating((prev) => !prev)}
                  className="w-full py-3.5 rounded-2xl bg-[#E23744] text-white text-xs font-black uppercase tracking-widest hover:bg-[#c82d39] transition-colors shadow-sm"
                >
                  Rate Your Order
                </button>
                {showDeliveredRating && (
                  <DishRatingPrompt
                    orderId={order.id}
                    items={order.items
                      .filter((i): i is typeof i & { id: string } => typeof i.id === 'string')
                      .map((i) => ({ id: i.id, name: i.name }))}
                  />
                )}
              </>
            )}

            <button
              type="button"
              aria-expanded={showDeliveredHelp}
              onClick={() => setShowDeliveredHelp((prev) => !prev)}
              className="w-full py-3.5 rounded-2xl bg-white border border-slate-200 text-slate-900 text-xs font-black uppercase tracking-widest hover:bg-slate-50 transition-colors"
            >
              Need Help?
            </button>

            {showDeliveredHelp && (
              <div className="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
                {deliveredHelpSent || order.customer_help_message ? (
                  <p className="text-xs font-semibold text-emerald-700">
                    Help request sent: &ldquo;{order.customer_help_message || deliveredHelpInput}&rdquo;
                  </p>
                ) : (
                  <>
                    <label htmlFor="delivered-help-input" className="sr-only">
                      Describe the issue with your order
                    </label>
                    <textarea
                      id="delivered-help-input"
                      rows={2}
                      placeholder="Describe the issue with your order..."
                      value={deliveredHelpInput}
                      onChange={(e) => setDeliveredHelpInput(e.target.value)}
                      className="w-full p-3 rounded-xl border border-slate-200 text-xs text-slate-800 focus:outline-none focus:border-[#E23744]"
                    />
                    {deliveredHelpError && (
                      <p className="text-xs font-semibold text-red-600">{deliveredHelpError}</p>
                    )}
                    <button
                      type="button"
                      disabled={deliveredHelpSending || !deliveredHelpInput.trim()}
                      onClick={async () => {
                        setDeliveredHelpSending(true);
                        setDeliveredHelpError(null);
                        try {
                          const res = await handleSendHelp(deliveredHelpInput);
                          if (res.success) {
                            setDeliveredHelpSent(true);
                          } else {
                            setDeliveredHelpError(res.error || 'Failed to send help message.');
                          }
                        } catch {
                          setDeliveredHelpError('Failed to send help message.');
                        } finally {
                          setDeliveredHelpSending(false);
                        }
                      }}
                      className="w-full py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold uppercase tracking-wider disabled:opacity-50"
                    >
                      {deliveredHelpSending ? 'Sending...' : 'Send Help Request'}
                    </button>
                  </>
                )}
                {restaurant.phone && (
                  <a
                    href={`tel:${restaurant.phone.replace(/\s/g, '')}`}
                    className="flex items-center justify-center gap-2 py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 hover:bg-slate-50"
                  >
                    <Phone size={14} aria-hidden="true" /> Call Restaurant
                  </a>
                )}
              </div>
            )}
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="customer-type relative min-h-[100dvh] bg-gray-50 flex flex-col">
      {/* Fixed full-screen delivery map background — the sheet slides above it */}
      <div
        id="tracker-map-bg"
        data-testid="tracker-map-bg"
        ref={setBgPortalNode}
        className="fixed inset-0 z-0 bg-gray-50"
      />

      <Header
        variant="light"
        rightSlot={
          <span className="flex items-center gap-2">
            {reconnecting && (
              <span
                data-testid="tracker-reconnecting"
                aria-live="polite"
                className="animate-pulse whitespace-nowrap rounded-full border border-amber-400/30 bg-amber-100/95 px-3 py-1 text-xs font-black text-amber-700 uppercase tracking-widest shadow-md sm:text-sm"
              >
                Reconnecting…
              </span>
            )}
            <span
              data-testid="order-status-heading"
              className="whitespace-nowrap rounded-full border border-primary/10 bg-white/95 px-3 py-1 text-xs font-black text-primary uppercase tracking-widest shadow-md sm:text-sm"
            >
              {(order.order_status || 'created').replace(/_/g, ' ')}
            </span>
          </span>
        }
      />

      {/* Floating order identity over the map (same content/classes as before) */}
      <div className="pointer-events-none absolute inset-x-4 top-20 z-10 flex flex-col items-start gap-3 sm:inset-x-6 md:inset-x-12">
        {viewer !== 'link' && (
          <Link
            href={`/track/${order.customer_phone}`}
            className={`pointer-events-auto inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 shadow-md ${TRACKER_MUTED_TEXT} font-bold hover:text-primary transition-colors`}
          >
            <ChevronLeft size={18} />
            Back to List
          </Link>
        )}
        <div className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-bento bg-white/95 px-5 py-4 shadow-lg">
          <h2 className="font-heading text-3xl sm:text-4xl font-bold text-gray-900 tracking-tight">{formatFriendlyId(order.friendly_id, order.id)}</h2>
        </div>
      </div>

      <TrackerSheet
        expandOnKey={order.order_status || 'created'}
        requestExpandSignal={expandSignal}
        requestCollapseSignal={collapseSignal}
      >
        <div className="px-4 pb-10 sm:px-6">
          <OrderTracker
            orderId={order.id}
            initialStatus={order.order_status || 'created'}
            initialRiderPhone={order.rider_phone}
            riderName={riderName}
            initialRapidoBookedAt={order.rapido_booked_at}
            etaMinutesProp={etaMinutes}
            riderIdProp={riderLocation && riderLocation.success ? riderLocation.riderId : null}
            routePolyline={order.route_polyline}
            orderLat={order.lat}
            orderLng={order.lng}
            initialCancelledBy={order.cancelled_by}
            initialCancelReason={order.cancel_reason}
            initialCustomerHelpMessage={order.customer_help_message}
            initialPaymentStatus={order.payment_status}
            initialPaymentMethod={order.payment_method}
            refundedAmount={order.refunded_amount}
            initialRefundAmount={order.cancellation_refund_amount}
            initialCancellationFee={order.cancellation_fee_amount}
            cancelPreview={viewer === 'link' ? null : cancelPreview}
            onRefreshPreview={viewer === 'link' ? undefined : refreshPreview}
            freeWindowSeconds={freeWindowSeconds}
            initialDeliveryCode={deliveryCode}
            createdAt={order.created_at}
            paidAt={order.paid_at}
            serverNow={serverNow}
            customerUnavailable={customerUnavailable}
            riderLocationProp={riderLocation && riderLocation.success ? riderLocation.location : null}
            locationTsProp={riderLocation && riderLocation.success ? riderLocation.locationTs : null}
            disableInternalPolling={true}
            mapPortalNode={bgPortalNode}
            onRequestExpandSheet={() => setExpandSignal((n) => n + 1)}
            onRequestCollapseSheet={() => setCollapseSignal((n) => n + 1)}
            onCancel={viewer === 'link' ? undefined : handleCancel}
            onSendHelp={viewer === 'link' ? undefined : handleSendHelp}
          />

          <div className="mt-6 bg-white p-5 sm:p-8 rounded-bento shadow-xl shadow-gray-200 border border-gray-100">
            <h3 className="font-heading text-xl font-bold text-gray-900 mb-6 flex items-center gap-3">
              <ReceiptText size={22} className="text-primary" />
              Order Summary
            </h3>

            <div className="space-y-4 mb-8">
              {order.items.map((item, idx) => (
                <div key={idx} className="flex items-center justify-between py-2 border-b border-gray-50 last:border-0">
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 bg-gray-50 rounded-xl flex items-center justify-center text-primary font-black">
                      {item.quantity}
                    </div>
                    <span className="font-bold text-gray-900">{item.name}</span>
                  </div>
                  <span className="font-black text-gray-900 ml-4">Rs {(item.price_at_order || item.price || 0) * item.quantity}</span>
                </div>
              ))}
            </div>

            <div className="space-y-4 pt-4 border-t-2 border-dashed border-gray-100">
              <div className={`flex justify-between items-center ${TRACKER_MUTED_TEXT} font-bold`}>
                <span>Subtotal</span>
                <span>Rs {itemsSubtotal}</span>
              </div>
              <div className={`flex justify-between items-center ${TRACKER_MUTED_TEXT} font-bold`}>
                <span>Delivery Fee</span>
                <span>{order.distance_km != null ? `Rs ${deliveryFee}` : 'Included'}</span>
              </div>
              {discountAmount > 0 && (
                <div className="flex justify-between items-center text-emerald-500 font-bold">
                  <span>Discount</span>
                  <span>-Rs {discountAmount}</span>
                </div>
              )}
              {taxAmount > 0 && (
                <div className={`flex justify-between items-center ${TRACKER_MUTED_TEXT} font-bold`} data-testid="tracking-gst-row">
                  <span>GST ({taxRate}%)</span>
                  <span>Rs {taxAmount.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="text-gray-900 font-black text-lg">Total Payable</span>
                <span className="text-primary font-black text-2xl tracking-tight">Rs {order.total_amount}</span>
              </div>
            </div>

            <div className="mt-8 pt-6 border-t border-gray-50">
              <div className={`flex items-center justify-between text-xs font-black ${TRACKER_MUTED_TEXT} uppercase tracking-widest`}>
                <span>Payment</span>
                <span className="text-gray-900">{order.payment_method}</span>
              </div>
            </div>
          </div>

          {/* Delivery Note */}
          <div className="mt-6 bg-primary/5 p-6 rounded-bento border border-primary/10">
            <h4 className="text-sm font-black text-primary uppercase tracking-widest mb-2">Delivery To</h4>
            <p className="text-gray-900 font-bold leading-relaxed">{order.delivery_address}</p>
          </div>

          {order.order_status === 'delivered' && viewer !== 'link' && (
            <DishRatingPrompt
              orderId={order.id}
              items={order.items
                .filter((i): i is typeof i & { id: string } => typeof i.id === 'string')
                .map((i) => ({ id: i.id, name: i.name }))}
            />
          )}
        </div>
      </TrackerSheet>
    </div>
  );
}
