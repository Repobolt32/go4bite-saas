'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Power, TrendingUp, ShoppingBag, Route, Navigation, CheckCircle, AlertCircle,
} from 'lucide-react';
import OrderBroadcast from './OrderBroadcast';
import DeliveryConfirmationModal from './DeliveryConfirmationModal';
import ReturnToRestaurantCard from './ReturnToRestaurantCard';
import PickupCodeEntry from './PickupCodeDisplay';
import UnreachableControls, { type ActiveUnreachableReport } from './UnreachableControls';
import CustomerUnavailablePanel from './CustomerUnavailablePanel';
import type { CustomerUnavailableCaseSummary } from '@/lib/customerUnavailable';
import { DEFAULT_RIDER_PAYOUT, resolveOrderDisplayEarning, type RiderPayoutConfig } from '@/lib/riderPayout';
import { formatFriendlyId } from '@/lib/formatFriendlyId';
import { buildGoogleMapsDirUrl } from '@/lib/navigation';
import type { LatLng } from '@/lib/batch';
import { reportPickupIssue } from '@/app/actions/riderActions';



interface RiderStats {
  todayEarnings: number;
  todayDeliveries: number;
  todayDistanceKm: number;
  weekEarnings?: number;
  weekDeliveries?: number;
}

interface ActiveOrder {
  id: string;
  friendly_id: string | null;
  order_status: string | null;
  customer_name: string;
  customer_phone?: string | null;
  delivery_address: string;
  distance_km: number | null;
  rider_earning: number | null;
  lat: number | null;
  lng: number | null;
  manual_dispatch: boolean | null;
  batch_id: string | null;
  batch_index: number | null;
  rider_accepted_at?: string | null;
  created_at?: string | null;
  delivery_code_required?: boolean | null;
  payment_method?: string | null;
  leave_at_door_enabled?: boolean | null;
  unreachable_report?: ActiveUnreachableReport | null;
  /** #214: pickup proof, DB-recorded arrival, call ledger and wait case. */
  pickup_otp_verified_at?: string | null;
  rider_started_at?: string | null;
  pickup_issue_at?: string | null;
  customer_arrival_at?: string | null;
  customer_arrival_lat?: number | null;
  customer_arrival_lng?: number | null;
  customer_call_attempt_count?: number;
  customer_call_last_attempt_at?: string | null;
  customer_unavailable_case?: CustomerUnavailableCaseSummary | null;}


interface TerminalViewProps {
  riderId: string;
  sessionToken: string;
  isOnline: boolean;
  geoError: string | null;
  stats: RiderStats | null;
  activeOrder?: ActiveOrder | null;
  activeOrders?: ActiveOrder[];
  riderPos?: LatLng | null;
  actionLoading: boolean;
  onToggleOnline: () => void;
  onStartRiding: (orderId: string) => void;
  onDelivered: (orderId: string, deliveryCode?: string) => Promise<{ success: boolean; error?: string }>;
  onAcceptBroadcast: () => void;
  pendingReturns?: {
    returnId: string;
    orderId: string;
    createdAt: string | null;
    friendlyId?: string | null;
    customerName?: string | null;
    customerPhone?: string | null;
    deliveryAddress?: string | null;
    cancelledBy?: string | null;
    cancelReason?: string | null;
  }[];
  /** #214: DB server clock for the wait countdown (no client-clock authority). */
  serverNow?: string | null;
  restoLat?: number | null;
  restoLng?: number | null;
  onReturnVerified?: () => void;
  onPickupVerified?: () => void;
  onPickupIssueReported?: () => void;
  payoutConfig?: RiderPayoutConfig;
}

export default function TerminalView({
  riderId, sessionToken, isOnline, geoError, stats, activeOrder, activeOrders, actionLoading,
  onToggleOnline, onDelivered, onAcceptBroadcast,
  pendingReturns, serverNow, restoLat, restoLng, onReturnVerified, onPickupVerified, onPickupIssueReported, payoutConfig = DEFAULT_RIDER_PAYOUT,}: TerminalViewProps) {
  const router = useRouter();
  const [confirmingOrderId, setConfirmingOrderId] = useState<string | null>(null);
  const [reportingIssueId, setReportingIssueId] = useState<string | null>(null);
  const [pickupIssueError, setPickupIssueError] = useState<{ orderId: string; message: string } | null>(null);

  const canReportPickupIssue = (order: ActiveOrder): boolean =>
    order.order_status === 'ready' &&
    order.pickup_otp_verified_at == null &&
    order.rider_started_at == null &&
    order.pickup_issue_at == null;

  const handleReportPickupIssue = async (orderId: string) => {
    if (reportingIssueId) return;
    setReportingIssueId(orderId);
    setPickupIssueError(null);
    try {
      const res = await reportPickupIssue(sessionToken, orderId, riderId);
      if (!res.success) {
        setPickupIssueError({
          orderId,
          message: res.error ?? 'Could not report pickup issue.',
        });
        if (res.refresh) router.refresh();
        return;
      }
      onPickupIssueReported?.();
      router.refresh();
    } catch {
      setPickupIssueError({
        orderId,
        message: 'Could not report pickup issue. Try again.',
      });
    } finally {
      setReportingIssueId(null);
    }
  };
  const todayEarnings = stats?.todayEarnings ?? 0;
  const todayOrders = stats?.todayDeliveries ?? 0;
  const todayDistance = stats?.todayDistanceKm ?? 0;
  const weekEarnings = stats?.weekEarnings ?? 0;
  const weekDeliveries = stats?.weekDeliveries ?? 0;

  const resolvedActiveOrders = activeOrders
    ? activeOrders
    : activeOrder
      ? [activeOrder]
      : [];

  // Batch trip: active stops share one batch_id → one grouped card with
  // per-stop sections in stop order (batch_index). Null batch_id → independent
  // cards, exactly as before.
  const isBatchTrip =
    resolvedActiveOrders.length >= 2 &&
    resolvedActiveOrders[0].batch_id != null &&
    resolvedActiveOrders.every((o) => o.batch_id === resolvedActiveOrders[0].batch_id);

  const tripStops = isBatchTrip
    ? [...resolvedActiveOrders].sort(
        (a, b) => (a.batch_index ?? 99) - (b.batch_index ?? 99)
      )
    : resolvedActiveOrders;

  const tripEarning = tripStops.reduce(
    (sum, o) => sum + resolveOrderDisplayEarning(o, payoutConfig),
    0,
  );

  const lastStop = isBatchTrip ? tripStops[tripStops.length - 1] : null;
  const earlierStops = isBatchTrip ? tripStops.slice(0, -1) : [];
  const batchNavUrl = (lastStop && lastStop.lat != null && lastStop.lng != null)
    ? buildGoogleMapsDirUrl(
        { lat: lastStop.lat, lng: lastStop.lng },
        earlierStops.map((s) => ({ lat: s.lat, lng: s.lng }))
      )
    : '#';
  const hasOutForDelivery = isBatchTrip && tripStops.some((s) => s.order_status === 'out_for_delivery');

  // Unbatched pair: rider holds exactly 2 orders and the owner has not merged
  // them yet (both batch_id null). Display-only grouping — no DB writes.
  const isUnbatchedPair =
    !isBatchTrip &&
    resolvedActiveOrders.length === 2 &&
    resolvedActiveOrders.every((o) => o.batch_id == null);

  const pairStops = isUnbatchedPair
    ? [...resolvedActiveOrders].sort((a, b) =>
        (a.rider_accepted_at ?? '').localeCompare(b.rider_accepted_at ?? '')
      )
    : [];

  const pairNavUrl = isUnbatchedPair && pairStops[1]?.lat != null && pairStops[1]?.lng != null
    ? buildGoogleMapsDirUrl(
        { lat: pairStops[1].lat, lng: pairStops[1].lng },
        pairStops.slice(0, 1).map((s) => ({ lat: s.lat, lng: s.lng }))
      )
    : '#';
  const hasPairOutForDelivery = isUnbatchedPair && pairStops.some((s) => s.order_status === 'out_for_delivery');

  // Stop order is authoritative trip sequence (batch_index / rider_accepted_at),
  // never proximity: pickup and delivery actions follow the stored sequence.
  const buildStopRanks = (stops: ActiveOrder[]): Map<string, number> =>
    new Map(stops.map((o, idx) => [o.id, idx + 1]));

  const batchStopRanks = buildStopRanks(tripStops);
  const pairStopRanks = buildStopRanks(pairStops);

  const firstBatchStop = isBatchTrip
    ? tripStops.find((s) => s.batch_index === 1)
    : undefined;
  const firstBatchStopUndelivered =
    isBatchTrip && firstBatchStop?.order_status !== 'delivered'
      ? !(firstBatchStop?.unreachable_report?.status === 'open' &&
          firstBatchStop?.unreachable_report?.reported_at)
      : false;

  const survivorDelivered = isBatchTrip
    ? tripStops.find((s) => s.batch_index === 2)?.order_status === 'delivered'
    : false;

  const batchDisplayStops = isBatchTrip ? tripStops : [];
  const pairDisplayStops = isUnbatchedPair ? pairStops : [];

  const renderPerStopNav = (order: ActiveOrder, stopRank: number, totalStops: number) => {
    if (order.lat == null || order.lng == null) return null;
    return (
      <a
        href={buildGoogleMapsDirUrl({ lat: order.lat, lng: order.lng })}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Navigate to Stop ${stopRank} of ${totalStops}`}
        data-testid={`stop-nav-${order.id}`}
        className="w-11 h-11 shrink-0 bg-[#252525] border border-[#363636] hover:bg-[#2C2C2C] text-white rounded-xl flex items-center justify-center transition-colors"
      >
        <Navigation size={16} className="text-[#E23744]" />
      </a>
    );
  };

  const renderOrderDetails = (order: ActiveOrder) => {
    const orderPayout = resolveOrderDisplayEarning(order, payoutConfig);
    return (
      <div className="space-y-3 mb-6">
        <div className="flex justify-between text-xs font-semibold">
          <span className="text-[#9C9C9C] font-medium tracking-wide">Customer</span>
          <span className="text-white">{order.customer_name || 'Premium Guest'}</span>
        </div>
        {order.customer_phone ? (
          <div className="flex justify-between text-xs font-semibold">
            <span className="text-[#9C9C9C] font-medium tracking-wide">Phone</span>
            <a
              href={`tel:${order.customer_phone}`}
              data-testid={`customer-phone-${order.id}`}
              className="text-[#E23744] font-bold"
            >
              {order.customer_phone}
            </a>
          </div>
        ) : null}
        <div className="flex justify-between text-xs font-semibold">
          <span className="text-[#9C9C9C] font-medium tracking-wide">Address</span>
          <span className="text-white text-right max-w-[200px]">{order.delivery_address || 'Loading...'}</span>
        </div>
        <div className="flex justify-between text-xs font-semibold">
          <span className="text-[#9C9C9C] font-medium tracking-wide">Distance</span>
          <span className="text-white">{order.distance_km ?? '?'} km</span>
        </div>
        <div className="flex justify-between text-xs font-semibold">
          <span className="text-[#9C9C9C] font-medium tracking-wide">You earn</span>
          <span className="text-[#3AB757] font-bold">₹{orderPayout}</span>
        </div>
      </div>
    );
  };

  const renderOrderActions = (order: ActiveOrder, isBatch = false) => (
    <>
      {/* Status-based actions */}
      {(order.order_status === 'preparing' || order.order_status === 'ready') && (
        <PickupCodeEntry
          orderId={order.id}
          sessionToken={sessionToken}
          riderId={riderId}
          orderStatus={order.order_status}
          onPickupVerified={onPickupVerified}
        />
      )}

      {canReportPickupIssue(order) && (
        <div className="mt-3 space-y-2">
          <button
            type="button"
            data-testid={`report-pickup-issue-${order.id}`}
            onClick={() => void handleReportPickupIssue(order.id)}
            disabled={actionLoading || reportingIssueId === order.id}
            className="w-full py-3 bg-[#252525] border border-[#363636] hover:bg-[#2C2C2C] text-[#E23744] rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
          >
            <AlertCircle size={16} /> {reportingIssueId === order.id ? 'Reporting…' : 'Cannot collect'}
          </button>
          {pickupIssueError?.orderId === order.id && (
            <p role="alert" className="text-[11px] text-red-400">
              {pickupIssueError.message}
            </p>
          )}
        </div>
      )}

      {order.order_status === 'out_for_delivery' && (
        <>
          {(Boolean(order.batch_id) || Boolean(order.unreachable_report) || order.leave_at_door_enabled) && (
            <UnreachableControls
              order={order}
              riderId={riderId}
              sessionToken={sessionToken}
              survivorDelivered={survivorDelivered}
              onRefresh={onPickupVerified ?? (() => undefined)}
            />
          )}
          {isBatch ? (
            <button
              onClick={() => setConfirmingOrderId(order.id)}
              disabled={actionLoading || (isBatch && order.batch_index === 2 && !!firstBatchStopUndelivered)}
              title={isBatch && order.batch_index === 2 && firstBatchStopUndelivered ? 'Finish stop 1 first' : undefined}
              className="w-full py-4 bg-[#3AB757] hover:bg-[#2b9241] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 transition-all disabled:opacity-50"
            >
              <CheckCircle size={16} /> Delivered
            </button>
          ) : (
            <div className="flex gap-3">
              <a
                href={order.lat != null && order.lng != null
                  ? buildGoogleMapsDirUrl({ lat: order.lat, lng: order.lng })
                  : '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 py-4 bg-[#252525] border border-[#363636] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2"
              >
                <Navigation size={16} /> Navigate
              </a>
              <button
                onClick={() => setConfirmingOrderId(order.id)}
                disabled={actionLoading}
                className="flex-1 py-4 bg-[#3AB757] hover:bg-[#2b9241] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 transition-all disabled:opacity-50"
              >
                <CheckCircle size={16} /> Delivered
              </button>
            </div>
          )}
        </>
      )}
    </>
  );

  return (
    <>
      {/* Geolocation Error */}
      {geoError && (
        <div className="mb-6 p-4 bg-amber-500/10 border border-amber-500/20 rounded-2xl flex items-start gap-3">
          <AlertCircle size={20} className="text-amber-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-bold text-amber-400">{geoError}</p>
            <p className="text-xs text-amber-400/60 mt-1">Location tracking is disabled. You can still accept orders.</p>
          </div>
        </div>
      )}

      {/* Online Toggle */}
      <button
        onClick={onToggleOnline}
        className={`w-full py-4 rounded-2xl flex items-center justify-center gap-4 transition-all active:scale-95 shadow-xl mb-8 border ${
          isOnline
            ? 'bg-[#E23744] hover:bg-[#CB202D] text-white border-transparent'
            : 'bg-[#252525] border-[#363636] text-white hover:bg-[#2C2C2C]'
        }`}
      >
        <Power size={22} className={isOnline ? 'animate-pulse' : ''} />
        <span className="text-sm font-semibold uppercase tracking-wider">
          {isOnline ? 'Go Offline' : 'Go Online'}
        </span>
      </button>

      {/* Stats Grid — 3 cards */}
      <div className="grid grid-cols-3 gap-3 mb-4">
        <div className="bg-[#252525] border border-[#363636] rounded-2xl p-4">
          <div className="w-8 h-8 bg-[#3AB757]/10 rounded-lg flex items-center justify-center mb-3">
            <TrendingUp size={16} className="text-[#3AB757]" />
          </div>
          <p className="text-xs font-medium text-[#9C9C9C] normal-case tracking-wide">Earnings</p>
          <p data-testid="today-earnings" className="text-xl font-bold mt-0.5">₹{todayEarnings}</p>
        </div>
        <div className="bg-[#252525] border border-[#363636] rounded-2xl p-4">
          <div className="w-8 h-8 bg-blue-500/10 rounded-lg flex items-center justify-center mb-3">
            <ShoppingBag size={16} className="text-blue-500" />
          </div>
          <p className="text-xs font-medium text-[#9C9C9C] normal-case tracking-wide">Orders</p>
          <p data-testid="today-orders" className="text-xl font-bold mt-0.5">{todayOrders}</p>
        </div>
        <div className="bg-[#252525] border border-[#363636] rounded-2xl p-4">
          <div className="w-8 h-8 bg-amber-500/10 rounded-lg flex items-center justify-center mb-3">
            <Route size={16} className="text-amber-500" />
          </div>
          <p className="text-xs font-medium text-[#9C9C9C] normal-case tracking-wide">Distance</p>
          <p data-testid="today-distance" className="text-xl font-bold mt-0.5">{todayDistance} km</p>
        </div>
      </div>

      {/* This week summary */}
      <div
        data-testid="week-earnings"
        className="flex items-center justify-between bg-[#252525] border border-[#363636] rounded-2xl px-4 py-3 mb-8"
      >
        <div>
          <p className="text-xs font-medium text-[#9C9C9C] normal-case tracking-wide">This week</p>
          <p className="text-[10px] font-medium text-[#696969] mt-0.5">
            {weekDeliveries} {weekDeliveries === 1 ? 'delivery' : 'deliveries'}
          </p>
        </div>
        <p className="text-lg font-bold text-[#3AB757]">₹{weekEarnings}</p>
      </div>

      {/* Active Order Cards */}
      <AnimatePresence>
        {isBatchTrip ? (
          <motion.div
            key={`batch-${tripStops[0].batch_id}`}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            className="bg-[#2C2C2C] border border-[#363636] rounded-2xl p-6 mb-4"
          >
            <div className="flex items-center gap-4 mb-6">
              <div className="w-12 h-12 bg-[#E23744] rounded-2xl flex items-center justify-center text-white shadow-lg shadow-[#E23744]/20">
                <Route size={24} />
              </div>
              <div>
                <h4 className="text-sm font-semibold tracking-wide text-white">Batch Trip · {tripStops.length} stops</h4>
                <p className="text-xs font-medium text-[#9C9C9C] tracking-wide mt-0.5">
                  Combined by restaurant · 1 trip total ₹{tripEarning}
                </p>
              </div>
            </div>

            {hasOutForDelivery && (
              <a
                href={batchNavUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full mb-6 py-4 bg-[#252525] border border-[#363636] hover:bg-[#2C2C2C] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 transition-colors"
              >
                <Navigation size={16} /> Navigate
              </a>
            )}

            {batchDisplayStops.map((order) => {
              const stopRank = batchStopRanks.get(order.id) ?? 1;
              return (
                <div
                  key={order.id}
                  data-testid={`rider-stop-${order.id}`}
                  className="mt-6 pt-6 border-t border-[#363636] first:mt-0 first:pt-0 first:border-t-0"
                >
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <p className="text-xs font-medium text-[#9C9C9C] tracking-wide">
                      Stop {stopRank} of {tripStops.length} · Order {formatFriendlyId(order.friendly_id, order.id)}
                    </p>
                    {renderPerStopNav(order, stopRank, tripStops.length)}
                  </div>
                  {renderOrderDetails(order)}
                  {order.order_status === 'out_for_delivery' && (
                    <CustomerUnavailablePanel
                      orderId={order.id}
                      riderId={riderId}
                      sessionToken={sessionToken}
                      serverNow={serverNow}
                      customerPhone={order.customer_phone}
                      arrivalAt={order.customer_arrival_at}
                      attemptCount={order.customer_call_attempt_count}
                      caseSummary={order.customer_unavailable_case}
                      onRefresh={onPickupVerified}
                    />
                  )}
                  {renderOrderActions(order, true)}
                </div>
              );
            })}
          </motion.div>
        ) : isUnbatchedPair ? (
          <motion.div
            key={`pair-${pairStops[0].id}-${pairStops[1].id}`}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            data-testid="unbatched-pair-card"
            className="bg-[#2C2C2C] border border-[#363636] rounded-2xl p-6 mb-4"
          >
            <div className="flex items-center gap-4 mb-6">
              <div className="w-12 h-12 bg-[#E23744] rounded-2xl flex items-center justify-center text-white shadow-lg shadow-[#E23744]/20">
                <Route size={24} />
              </div>
              <div>
                <h4 className="text-sm font-semibold tracking-wide text-white">Double Delivery · 2 stops</h4>
                <p className="text-xs font-medium text-[#9C9C9C] tracking-wide mt-0.5">
                  You accepted both orders · 1 trip total ₹{tripEarning}
                </p>
              </div>
            </div>

            {hasPairOutForDelivery && (
              <a
                href={pairNavUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full mb-6 py-4 bg-[#252525] border border-[#363636] hover:bg-[#2C2C2C] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 transition-colors"
              >
                <Navigation size={16} /> Navigate
              </a>
            )}

            {pairDisplayStops.map((order) => {
              const stopRank = pairStopRanks.get(order.id) ?? 1;
              return (
                <div
                  key={order.id}
                  data-testid={`rider-stop-${order.id}`}
                  className="mt-6 pt-6 border-t border-[#363636] first:mt-0 first:pt-0 first:border-t-0"
                >
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <p className="text-xs font-medium text-[#9C9C9C] tracking-wide">
                      Stop {stopRank} of 2 · Order {formatFriendlyId(order.friendly_id, order.id)}
                    </p>
                    {renderPerStopNav(order, stopRank, 2)}
                  </div>
                  {renderOrderDetails(order)}
                  {order.order_status === 'out_for_delivery' && (
                    <CustomerUnavailablePanel
                      orderId={order.id}
                      riderId={riderId}
                      sessionToken={sessionToken}
                      serverNow={serverNow}
                      customerPhone={order.customer_phone}
                      arrivalAt={order.customer_arrival_at}
                      attemptCount={order.customer_call_attempt_count}
                      caseSummary={order.customer_unavailable_case}
                      onRefresh={onPickupVerified}
                    />
                  )}
                  {renderOrderActions(order, true)}
                </div>
              );
            })}
          </motion.div>
        ) : (
          resolvedActiveOrders.map((order) => (
            <motion.div
              key={order.id}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 20 }}
              className="bg-[#2C2C2C] border border-[#363636] rounded-2xl p-6 mb-4"
            >
              <div className="flex items-center gap-4 mb-6">
                <div className="w-12 h-12 bg-[#E23744] rounded-2xl flex items-center justify-center text-white shadow-lg shadow-[#E23744]/20">
                  <ShoppingBag size={24} />
                </div>
                <div>
                  <h4 className="text-sm font-semibold tracking-wide text-white">Active Delivery</h4>
                  <p className="text-xs font-medium text-[#9C9C9C] tracking-wide mt-0.5">
                    Order {formatFriendlyId(order.friendly_id, order.id)}
                  </p>
                </div>
              </div>

              {renderOrderDetails(order)}
              {order.order_status === 'out_for_delivery' && (
                <CustomerUnavailablePanel
                  orderId={order.id}
                  riderId={riderId}
                  sessionToken={sessionToken}
                  serverNow={serverNow}
                  customerPhone={order.customer_phone}
                  arrivalAt={order.customer_arrival_at}
                  attemptCount={order.customer_call_attempt_count}
                  caseSummary={order.customer_unavailable_case}
                  onRefresh={onPickupVerified}
                />
              )}
              {renderOrderActions(order)}
            </motion.div>
          ))
        )}
      </AnimatePresence>

      {/* Part C: pending food-return handbacks */}
      {pendingReturns && pendingReturns.length > 0 && (
        <div className="mb-4 space-y-3">
          {pendingReturns.map((r) => (
            <ReturnToRestaurantCard
              key={r.returnId}
              orderId={r.orderId}
              friendlyId={r.friendlyId}
              customerName={r.customerName}
              customerPhone={r.customerPhone}
              deliveryAddress={r.deliveryAddress}
              cancelledBy={r.cancelledBy}
              cancelReason={r.cancelReason}
              restoLat={restoLat ?? null}
              restoLng={restoLng ?? null}
              sessionToken={sessionToken}
              onVerified={onReturnVerified}
            />
          ))}
        </div>
      )}

      {/* Order Broadcast — server is authoritative for eligibility; hasActiveOrder is only an audio gate */}
      <OrderBroadcast
        riderId={riderId}
        sessionToken={sessionToken}
        hasActiveOrder={activeOrders ? activeOrders.length >= 2 : !!activeOrder}
        isOnline={isOnline}
        onAccept={onAcceptBroadcast}
        payoutConfig={payoutConfig}
      />

      {(() => {
        const confirmingOrder = confirmingOrderId ? resolvedActiveOrders.find(o => o.id === confirmingOrderId) : null;
        if (!confirmingOrder) return null;
        return (
          <DeliveryConfirmationModal
            order={confirmingOrder}
            isOpen={true}
            onClose={() => setConfirmingOrderId(null)}
            onConfirm={(code) => onDelivered(confirmingOrder.id, code)}
            payoutConfig={payoutConfig}
          />
        );
      })()}
    </>
  );
}