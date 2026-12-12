'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { listsEqualById, keyedMapsEqual } from '@/lib/listEquality';
import { logger } from '@/lib/logger';
import { useSearchParams } from 'next/navigation';
import { acceptOrder, markFoodReady, dispatchOrder, markDeliveredByOwner, ownerConfirmDelivery, ownerUnableToFulfil, toggleOnlineStatus, getOrdersForOwner, getBatchRecommendations, combineAndDispatch, getLostBatchAlerts, combineHeldPair, bookForRapido, unbookRapido, getPendingReturnOrderIds, getReturnPenaltyCandidates } from '@/app/actions/ownerActions';
import type { BatchRecommendationResult, LostBatchAlert, ReturnPenaltyCandidate } from '@/app/actions/ownerActions';
import { AnimatePresence } from 'framer-motion';
import type { OrderRecord } from '@/types/orders';
import { toOrderRecord } from '@/types/orders';
import { ChefHat, Truck, Bell, Undo2 } from 'lucide-react';
import { useToast } from '@/components/ui/ToastProvider';
import { printReceipt, canPrint, PRINT_SKIPPED } from '@/lib/printing/client';
import OrderCard from './OrderCard';
import ReturnPenaltyControl from './ReturnPenaltyControl';
import UnreachableReportsPanel from './UnreachableReportsPanel';
import OnlineToggle from './OnlineToggle';
import RiderPayoutsPanel from './RiderPayoutsPanel';
import PlanUsageBanner from './PlanUsageBanner';

export default function OwnerDashboardClient({
  initialOrders,
  initialOnlineStatus,
}: {
  initialOrders: OrderRecord[];
  initialOnlineStatus: boolean;
}) {
  const { push } = useToast();
  const [orders, setOrders] = useState<OrderRecord[]>(initialOrders);
  const [updating, setUpdating] = useState<string | null>(null);
  const [online, setOnline] = useState(initialOnlineStatus);
  const [toggleLoading, setToggleLoading] = useState(false);
  const [recommendations, setRecommendations] = useState<Map<string, BatchRecommendationResult>>(new Map());
  // Post-hoc merge alerts live in a SEPARATE map (keyed orderAId → alert).
  // Never overloaded onto `recommendations`: combine and merge are different
  // actions with different banners, pay math, and server paths.
  const [lostBatchAlerts, setLostBatchAlerts] = useState<Map<string, LostBatchAlert>>(new Map());
  const [combinedNames, setCombinedNames] = useState<Map<string, string>>(new Map());
  const pendingOrderIdsRef = useRef<Set<string>>(new Set());
  // Card-level dispatch failures, rendered inline (no alert()).
  const [dispatchErrors, setDispatchErrors] = useState<Map<string, string>>(new Map());
  const [printReady, setPrintReady] = useState(false);
  // Order ids awaiting a rider food-return handback — drives the owner's
  // ReturnControl card. Kept as a Set so OrderCard can look up in O(1).
  const [pendingReturnIds, setPendingReturnIds] = useState<Set<string>>(new Set());
  // S2-07: resolved returns still inside the seven-day penalty window.
  const [penaltyCandidates, setPenaltyCandidates] = useState<ReturnPenaltyCandidate[]>([]);
  useEffect(() => { setPrintReady(canPrint()); }, []);

  // Active ?q= search, read through a ref so the 15s poll effect below keeps
  // its [] deps (no interval teardown per keystroke) yet always polls with
  // the latest query. useSearchParams() is null outside a Suspense boundary
  // (unit tests) — treat as no filter.
  const searchParams = useSearchParams();
  const searchQuery = searchParams?.get('q') || '';
  const queryRef = useRef(searchQuery);
  useEffect(() => {
    queryRef.current = searchQuery;
  }, [searchQuery]);

  const refreshRecommendations = useCallback(async () => {
    try {
      const res = await getBatchRecommendations();
      if (res.success && res.data) {
        setRecommendations((prev) => {
          const next = new Map(res.data!.map((r) => [r.orderBId, r]));
          return keyedMapsEqual(prev, next) ? prev : next;
        });
      }
    } catch {
      // Advisory only — a failed recommendation fetch never blocks the dashboard.
    }
  }, []);

  const refreshLostBatchAlerts = useCallback(async () => {
    try {
      const res = await getLostBatchAlerts();
      if (res.success && res.data) {
        setLostBatchAlerts((prev) => {
          const next = new Map(res.data!.map((a) => [a.orderAId, a]));
          return keyedMapsEqual(prev, next) ? prev : next;
        });
      }
    } catch {
      // Advisory only — a failed alert fetch never blocks the dashboard.
    }
  }, []);

  const refreshPendingReturns = useCallback(async () => {
    try {
      const res = await getPendingReturnOrderIds();
      if (res.success && res.data) {
        setPendingReturnIds((prev) => {
          const next = new Set(res.data);
          if (prev.size === next.size && [...next].every((id) => prev.has(id))) return prev;
          return next;
        });
      }
    } catch {
      // Advisory only — a failed return fetch never blocks the dashboard.
    }
  }, []);

  const refreshPenaltyCandidates = useCallback(async () => {
    try {
      const res = await getReturnPenaltyCandidates();
      if (res.success && res.data) {
        setPenaltyCandidates((prev) => {
          const same =
            prev.length === res.data!.length &&
            prev.every(
              (row, i) =>
                row.orderId === res.data![i].orderId &&
                row.status === res.data![i].status &&
                row.maxPenalty === res.data![i].maxPenalty,
            );
          return same ? prev : res.data!;
        });
      }
    } catch {
      // Advisory only — a failed penalty fetch never blocks the dashboard.
    }
  }, []);

  const refreshOrders = useCallback(async () => {
    try {
      const res = await getOrdersForOwner(undefined, queryRef.current || undefined);
      if (!res.success || !res.data) return;
      const freshOrders = res.data.map(toOrderRecord);

      if (pendingOrderIdsRef.current.size === 0) {
        setOrders((prev) => (listsEqualById(prev, freshOrders) ? prev : freshOrders));
      } else {
        setOrders((prev) => {
          const pending = pendingOrderIdsRef.current;
          const freshFiltered = freshOrders.filter((o) => !pending.has(o.id));
          const keep = prev.filter((o) => pending.has(o.id));
          const keepIds = new Set(keep.map((o) => o.id));
          const merged = [...freshFiltered.filter((o) => !keepIds.has(o.id)), ...keep];
          return listsEqualById(prev, merged) ? prev : merged;
        });
      }

      // A dispatch error is stale once its order leaves ready.
      setDispatchErrors((prev) => {
        if (prev.size === 0) return prev;
        const readyIds = new Set(
          freshOrders.filter((o) => o.order_status === 'ready').map((o) => o.id),
        );
        let changed = false;
        const next = new Map(prev);
        for (const id of next.keys()) {
          if (!readyIds.has(id)) {
            next.delete(id);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    } catch (err) {
      logger.error('[OwnerDashboardClient] order refresh failed:', err);
    }
  }, []);

  useEffect(() => {
    setOrders(initialOrders);
  }, [initialOrders]);

  // Polling fallback to keep orders in sync if WebSockets are blocked.
  // Passes the active ?q= through so a filtered view survives the poll.
  useEffect(() => {
    refreshRecommendations();
    refreshLostBatchAlerts();
    refreshPendingReturns();
    refreshPenaltyCandidates();
    let cancelled = false;
    const pollInterval = setInterval(async () => {
      if (document.hidden) return; // F1: backgrounded tab must not spend Google Routes quota
      await refreshOrders();
      if (!cancelled) await refreshRecommendations();
      if (!cancelled) await refreshLostBatchAlerts();
      if (!cancelled) await refreshPendingReturns();
      if (!cancelled) await refreshPenaltyCandidates();
    }, 15000);

    return () => {
      cancelled = true;
      clearInterval(pollInterval);
    };
  }, [refreshOrders, refreshRecommendations, refreshLostBatchAlerts, refreshPendingReturns, refreshPenaltyCandidates]);

  // F1: when the tab becomes visible again, refresh immediately instead of
  // waiting up to 15s for the next tick.
  useEffect(() => {
    const onVisible = () => {
      if (document.hidden) return;
      void refreshOrders();
      refreshRecommendations();
      refreshLostBatchAlerts();
      refreshPendingReturns();
      refreshPenaltyCandidates();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshOrders, refreshLostBatchAlerts, refreshRecommendations, refreshPendingReturns, refreshPenaltyCandidates]);

  // Polling is the sole sync mechanism (Realtime on views never fires; see BUG-021).

  // Listen for dismiss events from bell popup window
  // Accepted order from bell is handled by AdminLayout now.

  const handleAccept = useCallback(async (orderId: string) => {
    pendingOrderIdsRef.current.add(orderId);
    setUpdating(orderId);
    try {
      const result = await acceptOrder(orderId);
      if (result.success) {
        setOrders(prev => prev.filter(o => o.id !== orderId));
      } else {
        push('Failed to accept: ' + result.error, 'error');
      }
    } finally {
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push]);

  const handleFoodReady = useCallback(async (orderId: string) => {
    pendingOrderIdsRef.current.add(orderId);
    setUpdating(orderId);
    try {
      const result = await markFoodReady(orderId);
      if (!result.success) push('Failed: ' + result.error, 'error');
    } finally {
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push]);

  // S1-06: audited post-accept exit. The order card enforces the confirm-twice
  // step; this handler runs the server action and removes the order on success.
  const handleUnableToFulfil = useCallback(async (orderId: string, reason: string) => {
    pendingOrderIdsRef.current.add(orderId);
    setUpdating(orderId);
    try {
      const result = await ownerUnableToFulfil(orderId, reason);
      if (!result.success) {
        push('Failed to declare unable to fulfil: ' + result.error, 'error');
      } else {
        setOrders((prev) => prev.filter((o) => o.id !== orderId));
        push('Order cancelled — customer refunded in full', 'success');
      }
    } finally {
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push]);

  const handleDispatch = useCallback(async (orderId: string) => {
    pendingOrderIdsRef.current.add(orderId);
    setUpdating(orderId);
    setDispatchErrors((prev) => {
      if (!prev.has(orderId)) return prev;
      const next = new Map(prev);
      next.delete(orderId);
      return next;
    });
    try {
      const result = await dispatchOrder(orderId);
      if (!result.success) {
        setDispatchErrors((prev) => new Map(prev).set(orderId, `Dispatch failed: ${result.error}`));
      } else {
        setOrders((prev) => {
          const target = prev.find((o) => o.id === orderId);
          const batchId = target?.batch_id ?? null;
          return prev.map((o) => {
            const inSameBatch = batchId != null && o.batch_id === batchId;
            if (o.id !== orderId && !inSameBatch) return o;
            return {
              ...o,
              order_status: 'out_for_delivery',
              manual_dispatch: true,
              pickup_otp_verified_at: o.pickup_otp_verified_at ?? new Date().toISOString(),
              rider_started_at:
                o.rider_started_at ?? (o.rider_id ? new Date().toISOString() : null),
            } as OrderRecord;
          });
        });
        push(
          result.dispatchedVia === 'owner'
            ? 'Manual dispatch recorded - no rider assigned'
            : 'Manual dispatch recorded with the assigned rider',
          'success'
        );
      }
    } finally {
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push]);

  const handleMarkDelivered = useCallback(async (orderId: string) => {
    pendingOrderIdsRef.current.add(orderId);
    setUpdating(orderId);
    setDispatchErrors((prev) => {
      if (!prev.has(orderId)) return prev;
      const next = new Map(prev);
      next.delete(orderId);
      return next;
    });
    try {
      const result = await markDeliveredByOwner(orderId);
      if (!result.success) {
        setDispatchErrors((prev) => new Map(prev).set(orderId, `Delivered failed: ${result.error}`));
      } else {
        setOrders((prev) =>
          prev.map((o) =>
            o.id === orderId
              ? { ...o, order_status: 'delivered', delivered_at: new Date().toISOString() } as OrderRecord
              : o
          )
        );
      }
    } finally {
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push]);

  const handleConfirmDeliveryOverride = useCallback(async (orderId: string) => {
    const reason = window.prompt('Delivery override — why is the rider path not possible?\n(e.g. "rider stuck at door, GPS stale")');
    if (reason === null) return;
    if (reason.trim().length < 3) {
      push('Give a short reason (3–500 characters) for the audit trail.', 'error');
      return;
    }
    pendingOrderIdsRef.current.add(orderId);
    setUpdating(orderId);
    setDispatchErrors((prev) => {
      if (!prev.has(orderId)) return prev;
      const next = new Map(prev);
      next.delete(orderId);
      return next;
    });
    try {
      const result = await ownerConfirmDelivery(orderId, reason.trim());
      if (!result.success) {
        setDispatchErrors((prev) => new Map(prev).set(orderId, `Override failed: ${result.error}`));
      } else {
        const nowIso = new Date().toISOString();
        setOrders((prev) =>
          prev.map((o) =>
            o.id === orderId
              ? ({
                  ...o,
                  order_status: 'delivered',
                  rider_earning: o.rider_earning && o.rider_earning > 0 ? o.rider_earning : null,
                  delivery_override_at: nowIso,
                  delivery_override_reason: reason.trim(),
                  delivery_override_by: 'owner',
                } as OrderRecord)
              : o
          )
        );
      }
    } finally {
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push]);

  const handleCombine = useCallback(async (orderAId: string, orderBId: string) => {
    pendingOrderIdsRef.current.add(orderBId);
    pendingOrderIdsRef.current.add(orderAId);
    setUpdating(orderBId);
    try {
      const result = await combineAndDispatch(orderAId, orderBId);
      if (result.success && result.data) {
        if (result.data.riderName) {
          setCombinedNames((prev) => new Map(prev).set(orderBId, result.data.riderName));
        }
        const res = await getOrdersForOwner(undefined, queryRef.current || undefined);
        if (res.success && res.data) {
          setOrders((prev) => {
            const next = res.data.map(toOrderRecord);
            return listsEqualById(prev, next) ? prev : next;
          });
        }
        await refreshRecommendations();
      } else {
        push('Failed to combine: ' + result.error, 'error');
      }
    } finally {
      pendingOrderIdsRef.current.delete(orderBId);
      pendingOrderIdsRef.current.delete(orderAId);
      setUpdating(null);
    }
  }, [push, refreshRecommendations]);

  const handleMerge = useCallback(async (orderAId: string, orderBId: string) => {
    pendingOrderIdsRef.current.add(orderAId);
    pendingOrderIdsRef.current.add(orderBId);
    setUpdating(orderAId);
    try {
      const result = await combineHeldPair(orderAId, orderBId);
      if (result.success && result.data) {
        if (result.data.riderName) {
          setCombinedNames((prev) => new Map(prev).set(orderBId, result.data.riderName));
        }
        const res = await getOrdersForOwner(undefined, queryRef.current || undefined);
        if (res.success && res.data) {
          setOrders((prev) => {
            const next = res.data.map(toOrderRecord);
            return listsEqualById(prev, next) ? prev : next;
          });
        }
        await refreshRecommendations();
        await refreshLostBatchAlerts();
      } else {
        push('Failed to merge: ' + result.error, 'error');
      }
    } finally {
      pendingOrderIdsRef.current.delete(orderAId);
      pendingOrderIdsRef.current.delete(orderBId);
      setUpdating(null);
    }
  }, [push, refreshRecommendations, refreshLostBatchAlerts]);

  const handleUnbookRapido = useCallback(
    async (orderId: string) => {
      pendingOrderIdsRef.current.add(orderId);
      setUpdating(orderId);
      let prevTime: string | null = null;
      setOrders((prev) => {
        const found = prev.find((o) => o.id === orderId);
        prevTime = found?.rapido_booked_at ?? null;
        return prev.map((o) => (o.id === orderId ? ({ ...o, rapido_booked_at: null } as OrderRecord) : o));
      });
      try {
        const result = await unbookRapido(orderId);
        if (!result.success) {
          setOrders((prev) => prev.map((o) => (o.id === orderId ? ({ ...o, rapido_booked_at: prevTime } as OrderRecord) : o)));
          push(result.error ? `Failed to unbook Rapido: ${result.error}` : 'Unbook failed', 'error');
        } else {
          push('Rapido booking removed', 'success');
        }
      } catch (err) {
        logger.error('unbookRapido failed', err);
        setOrders((prev) => prev.map((o) => (o.id === orderId ? ({ ...o, rapido_booked_at: prevTime } as OrderRecord) : o)));
        push('Failed to unbook Rapido', 'error');
      } finally {
        pendingOrderIdsRef.current.delete(orderId);
        setUpdating(null);
      }
    },
    [push]
  );

  const handleBookRapido = useCallback(async (orderId: string) => {
    if (!window.confirm('Book this order for Rapido delivery?')) return;
    pendingOrderIdsRef.current.add(orderId);
    setUpdating(orderId);
    const nowIso = new Date().toISOString();
    setOrders((prev) =>
      prev.map((o) => (o.id === orderId ? ({ ...o, rapido_booked_at: nowIso } as OrderRecord) : o))
    );
    try {
      const result = await bookForRapido(orderId);
      if (!result.success) {
        setOrders((prev) =>
          prev.map((o) => (o.id === orderId ? ({ ...o, rapido_booked_at: null } as OrderRecord) : o))
        );
        push('Failed to book Rapido: ' + result.error, 'error');
      } else {
        push('Order booked for Rapido', 'success', {
          label: 'Undo',
          onClick: () => { void handleUnbookRapido(orderId); },
        });
      }
    } catch {
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? ({ ...o, rapido_booked_at: null } as OrderRecord) : o))
      );
      push('Failed to book Rapido', 'error');
    } finally {
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push, handleUnbookRapido]);

  const handleToggleOnline = useCallback(async (newState: boolean) => {
    setToggleLoading(true);
    setOnline(newState); // Optimistic
    const result = await toggleOnlineStatus(newState);
    if (!result.success) {
      setOnline(!newState); // Rollback
      push('Failed to update status', 'error');
    }
    setToggleLoading(false);
  }, [push]);

  const handlePrintBill = useCallback(async (orderId: string) => {
    const res = await printReceipt('bill', orderId);
    if (!res.ok) {
      push(res.error === PRINT_SKIPPED ? 'Printing requires the desktop app' : 'Print failed: ' + res.error, 'error');
    }
  }, [push]);

  const handlePrintKot = useCallback(async (orderId: string) => {
    const res = await printReceipt('kot', orderId);
    if (!res.ok) {
      push(res.error === PRINT_SKIPPED ? 'Printing requires the desktop app' : 'Print failed: ' + res.error, 'error');
    }
  }, [push]);

  const confirmedOrders = orders.filter(o => o.order_status === 'confirmed');
  const activeOrders = orders.filter(o => o.order_status === 'preparing' || o.order_status === 'ready');
  const dispatchedOrders = orders.filter(o => o.order_status === 'out_for_delivery');
  const pendingReturnOrders = orders.filter((o) => pendingReturnIds.has(o.id));

  return (
    <div className="space-y-8 pb-32 relative">
      {/* Online Toggle */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-heading text-3xl font-bold tracking-tight text-slate-900">Owner Dashboard</h1>
          <p className="text-slate-500 font-medium tracking-wide">Manage orders, prep, and dispatch</p>
          <a
            href="#rider-payouts"
            className="text-xs font-semibold uppercase tracking-wide text-primary hover:text-primary/80 underline underline-offset-4"
          >
            View Rider Payouts
          </a>
        </div>
        <OnlineToggle online={online} loading={toggleLoading} onChange={handleToggleOnline} />
      </div>

      {/* Plan usage meter — advisory; renders nothing if usage is unavailable */}
      <PlanUsageBanner />

      {/* S3: informational customer-unreachable alerts (never approval-blocking) */}
      <UnreachableReportsPanel />

      {/* Confirmed Orders (Bell Ringing) */}
      {confirmedOrders.length > 0 && (
        <section>
          <h3 className="text-sm font-semibold text-red-500 uppercase tracking-[0.08em] mb-6 flex items-center gap-3">
            <Bell size={16} className="animate-pulse" /> Pending Acceptance ({confirmedOrders.length})
          </h3>
          <div className="flex flex-col gap-4">
            <AnimatePresence mode="popLayout">
              {confirmedOrders.map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  updating={updating === order.id}
                  onAccept={handleAccept}
                  onFoodReady={handleFoodReady}
                  onDispatch={handleDispatch}
                  dispatchError={dispatchErrors.get(order.id) ?? null}
                  onPrintBill={printReady ? handlePrintBill : undefined}
                  onPrintKot={printReady ? handlePrintKot : undefined}
                  hasPendingReturn={pendingReturnIds.has(order.id)}
                  onReturnResolved={refreshPendingReturns}
                />
              ))}
            </AnimatePresence>
          </div>
        </section>
      )}

      {/* Active Kitchen */}
      <section>
        <h3 className="text-sm font-semibold text-slate-400 uppercase tracking-[0.08em] mb-6 flex items-center gap-3">
          <ChefHat size={16} className="text-primary" /> Kitchen ({activeOrders.length})
        </h3>
        <div className="flex flex-col gap-4">
          <AnimatePresence mode="popLayout">
            {activeOrders.map((order) => (
              <OrderCard
                key={order.id}
                order={order}
                updating={updating === order.id}
                onAccept={handleAccept}
                onFoodReady={handleFoodReady}
                onDispatch={handleDispatch}
                onMarkDelivered={handleMarkDelivered}
                onConfirmDeliveryOverride={handleConfirmDeliveryOverride}
                recommendation={recommendations.get(order.id)}
                anchorFriendlyId={
                  (() => {
                    const rec = recommendations.get(order.id);
                    if (!rec) return undefined;
                    return orders.find((o) => o.id === rec.orderAId)?.friendly_id || undefined;
                  })()
                }
                onCombine={handleCombine}
                combinedRiderName={combinedNames.get(order.id)}
                mergeAlert={lostBatchAlerts.get(order.id)}
                onMerge={handleMerge}
                onBookRapido={handleBookRapido}
                onUnbookRapido={handleUnbookRapido}
                onUnableToFulfil={handleUnableToFulfil}
                dispatchError={dispatchErrors.get(order.id) ?? null}
                onPrintBill={printReady ? handlePrintBill : undefined}
                onPrintKot={printReady ? handlePrintKot : undefined}
                hasPendingReturn={pendingReturnIds.has(order.id)}
                onReturnResolved={refreshPendingReturns}
              />
            ))}
          </AnimatePresence>
        </div>
        {activeOrders.length === 0 && (
          <div className="text-center py-20 bg-slate-50/50 rounded-[2.5rem] border border-dashed border-slate-200">
            <p className="text-slate-400 font-bold uppercase tracking-wide text-xs">No active orders in kitchen</p>
          </div>
        )}
      </section>

      {/* Dispatched */}
      {dispatchedOrders.length > 0 && (
        <section>
          <h3 className="text-sm font-semibold text-slate-400 uppercase tracking-[0.08em] mb-6 flex items-center gap-3">
            <Truck size={16} /> Out for Delivery ({dispatchedOrders.length})
          </h3>
          <div className="flex flex-col gap-4 opacity-70 hover:opacity-100 transition-opacity">
            <AnimatePresence mode="popLayout">
              {dispatchedOrders.map((order) => (
                <OrderCard
                  key={order.id}
                  order={order}
                  updating={updating === order.id}
                  onAccept={handleAccept}
                  onFoodReady={handleFoodReady}
                  onDispatch={handleDispatch}
                  onMarkDelivered={handleMarkDelivered}
                  onConfirmDeliveryOverride={handleConfirmDeliveryOverride}
                  onBookRapido={handleBookRapido}
                  onUnbookRapido={handleUnbookRapido}
                  dispatchError={dispatchErrors.get(order.id) ?? null}
                  onPrintBill={printReady ? handlePrintBill : undefined}
                  hasPendingReturn={pendingReturnIds.has(order.id)}
                  onReturnResolved={refreshPendingReturns}
                />
              ))}
            </AnimatePresence>
          </div>
        </section>
      )}

      {/* Part C: food handbacks awaiting owner resolution */}
      {pendingReturnOrders.length > 0 && (
        <section>
          <h3 className="text-sm font-semibold text-red-500 uppercase tracking-[0.08em] mb-6 flex items-center gap-3">
            <Undo2 size={16} /> Food Returns ({pendingReturnOrders.length})
          </h3>
          <div className="flex flex-col gap-4">
            {pendingReturnOrders.map((order) => (
              <OrderCard
                key={order.id}
                order={order}
                updating={updating === order.id}
                // Cancelled-order Food Returns cards omit lifecycle handlers by design;
                // all other callers (Kitchen/Dispatched) must pass onAccept/onFoodReady/onDispatch.
                hasPendingReturn={true}
                onReturnResolved={refreshPendingReturns}
                showReturnOtp={true}
              />
            ))}
          </div>
        </section>
      )}

      {/* S2-07: resolved returns still inside the seven-day penalty window */}
      {penaltyCandidates.length > 0 && (
        <section>
          <h3 className="text-sm font-semibold text-red-500 uppercase tracking-[0.08em] mb-6 flex items-center gap-3">
            <Undo2 size={16} /> Return Penalties ({penaltyCandidates.length})
          </h3>
          <div className="flex flex-col gap-4">
            {penaltyCandidates.map((candidate) => (
              <div key={candidate.orderId} data-testid={`return-penalty-${candidate.orderId}`}>
                <ReturnPenaltyControl
                  orderId={candidate.orderId}
                  maxPenalty={candidate.maxPenalty}
                  onDone={refreshPenaltyCandidates}
                />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Rider Payouts */}
      <div id="rider-payouts" className="scroll-mt-24">
        <RiderPayoutsPanel />
      </div>
    </div>
  );
}
