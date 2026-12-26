'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { listsEqualById, keyedMapsEqual } from '@/lib/listEquality';
import { logger } from '@/lib/logger';
import { useSearchParams } from 'next/navigation';
import { acceptOrder, markFoodReady, dispatchOrder, markDeliveredByOwner, ownerConfirmDelivery, cancelOrderByOwner, toggleOnlineStatus, combineAndDispatch, combineHeldPair, bookForRapido, unbookRapido } from '@/app/actions/ownerActions';
import type { BatchRecommendationResult, LostBatchAlert, ReturnPenaltyCandidate } from '@/app/actions/ownerActions';
import type { MonthlyUsageData } from '@/lib/monthlyUsage';
import type { OwnerDashboardSnapshotData } from '@/lib/ownerDashboardRead';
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

const ORDERS_POLL_INTERVAL_MS = 15_000;
const ORDERS_FETCH_TIMEOUT_MS = 10_000;
const ORDERS_MAX_BACKOFF_MS = 120_000;
const PENALTY_CANDIDATES_URL =
  '/api/admin/dashboard-snapshot?includeOrders=0&includeRecommendations=0&includeAlerts=0&includeReturns=0';

async function fetchAdminEndpoint<T>(
  url: string,
  options: { controller?: AbortController; timeoutMs?: number } = {},
): Promise<T | null> {
  const controller = options.controller ?? new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? ORDERS_FETCH_TIMEOUT_MS,
  );
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { success?: boolean; data?: T };
    if (!body?.success || body.data === undefined) return null;
    return body.data;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchAdminOrders(options: {
  query?: string;
  controller?: AbortController;
  timeoutMs?: number;
}): Promise<OrderRecord[] | null> {
  const params = new URLSearchParams();
  if (options.query) params.set('q', options.query);
  const qs = params.toString();
  const url = qs ? `/api/admin/orders?${qs}` : '/api/admin/orders';

  const rows = await fetchAdminEndpoint<OrderRecord[]>(url, {
    controller: options.controller,
    timeoutMs: options.timeoutMs,
  });
  if (!Array.isArray(rows)) return null;
  return rows.map(toOrderRecord);
}

function preservePendingOrders(
  currentOrders: OrderRecord[],
  freshOrders: OrderRecord[],
  pendingIds: Set<string>,
): OrderRecord[] {
  if (pendingIds.size === 0) return freshOrders;
  const freshFiltered = freshOrders.filter((o) => !pendingIds.has(o.id));
  const keep = currentOrders.filter((o) => pendingIds.has(o.id));
  const keepIds = new Set(keep.map((o) => o.id));
  return [...freshFiltered.filter((o) => !keepIds.has(o.id)), ...keep];
}

function useAdvisoryPoller<T>(url: string, applyData: (data: T) => void) {
  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const failureStreakRef = useRef(0);
  const backoffUntilRef = useRef(0);
  const applyRef = useRef(applyData);
  useEffect(() => {
    applyRef.current = applyData;
  });

  const refresh = useCallback(async (options?: { ignoreBackoff?: boolean }) => {
    if (inFlightRef.current) return;
    if (!options?.ignoreBackoff && Date.now() < backoffUntilRef.current) return;
    inFlightRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    const recordFailure = () => {
      failureStreakRef.current += 1;
      const delayMs = Math.min(
        ORDERS_MAX_BACKOFF_MS,
        ORDERS_POLL_INTERVAL_MS * 2 ** failureStreakRef.current,
      );
      backoffUntilRef.current = Date.now() + delayMs;
    };
    try {
      const data = await fetchAdminEndpoint<T>(url, { controller });
      if (data === null || controller.signal.aborted) {
        recordFailure();
        return;
      }
      failureStreakRef.current = 0;
      backoffUntilRef.current = 0;
      applyRef.current(data);
    } catch {
      // Advisory only — failed fetches back off silently without blocking the dashboard.
      recordFailure();
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      inFlightRef.current = false;
    }
  }, [url]);

  const abort = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  return { refresh, abort };
}

interface DashboardSnapshotFetchOptions {
  query?: string;
  includeOrders?: boolean;
  includeRecommendations?: boolean;
  includeLostBatchAlerts?: boolean;
  includePendingReturns?: boolean;
  includePenaltyCandidates?: boolean;
  includeUsage?: boolean;
  controller?: AbortController;
  timeoutMs?: number;
}

async function fetchAdminDashboardSnapshot(
  options: DashboardSnapshotFetchOptions = {},
): Promise<OwnerDashboardSnapshotData | null> {
  const params = new URLSearchParams();
  if (options.query) params.set('q', options.query);
  if (options.includeOrders === false) params.set('includeOrders', '0');
  if (options.includeRecommendations === false) params.set('includeRecommendations', '0');
  if (options.includeLostBatchAlerts === false) params.set('includeAlerts', '0');
  if (options.includePendingReturns === false) params.set('includeReturns', '0');
  if (options.includePenaltyCandidates === false) params.set('includePenalties', '0');
  if (options.includeUsage === true) params.set('includeUsage', '1');
  const qs = params.toString();
  const url = qs ? `/api/admin/dashboard-snapshot?${qs}` : '/api/admin/dashboard-snapshot';

  const controller = options.controller ?? new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? ORDERS_FETCH_TIMEOUT_MS,
  );
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      success?: boolean;
      data?: OwnerDashboardSnapshotData;
    };
    if (!body?.success || !body.data) return null;
    return body.data;
  } finally {
    clearTimeout(timeoutId);
  }
}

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
  const [usage, setUsage] = useState<MonthlyUsageData | null>(null);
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

  const unmountedRef = useRef(false);
  const refreshInFlightRef = useRef(false);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const refreshFailureStreakRef = useRef(0);
  const refreshBackoffUntilRef = useRef(0);
  const mutationEpochRef = useRef(0);
  const usageAbortRef = useRef<AbortController | null>(null);

  const invalidateInflightOrdersPoll = useCallback(() => {
    mutationEpochRef.current += 1;
    refreshAbortRef.current?.abort();
  }, []);

  const applyPenaltyCandidates = useCallback((snapshot: OwnerDashboardSnapshotData) => {
    if (snapshot.failed?.penaltyCandidates || !Array.isArray(snapshot.penaltyCandidates)) return;
    setPenaltyCandidates((prev) => {
      const next = snapshot.penaltyCandidates!;
      const same =
        prev.length === next.length &&
        prev.every(
          (row, i) =>
            row.orderId === next[i].orderId &&
            row.status === next[i].status &&
            row.maxPenalty === next[i].maxPenalty,
        );
      return same ? prev : next;
    });
  }, []);

  const {
    refresh: refreshRecommendations,
    abort: abortRecommendations,
  } = useAdvisoryPoller<BatchRecommendationResult[]>(
    '/api/admin/batch-recommendations',
    (data) => {
      if (!Array.isArray(data)) return;
      setRecommendations((prev) => {
        const next = new Map(data.map((r) => [r.orderBId, r]));
        return keyedMapsEqual(prev, next) ? prev : next;
      });
    },
  );

  const {
    refresh: refreshLostBatchAlerts,
    abort: abortLostBatchAlerts,
  } = useAdvisoryPoller<LostBatchAlert[]>(
    '/api/admin/lost-batch-alerts',
    (data) => {
      if (!Array.isArray(data)) return;
      setLostBatchAlerts((prev) => {
        const next = new Map(data.map((a) => [a.orderAId, a]));
        return keyedMapsEqual(prev, next) ? prev : next;
      });
    },
  );

  const {
    refresh: refreshPendingReturns,
    abort: abortPendingReturns,
  } = useAdvisoryPoller<string[]>(
    '/api/admin/pending-returns',
    (data) => {
      if (!Array.isArray(data)) return;
      setPendingReturnIds((prev) => {
        const next = new Set(data);
        if (prev.size === next.size && [...next].every((id) => prev.has(id))) return prev;
        return next;
      });
    },
  );

  const {
    refresh: refreshPenaltyCandidates,
    abort: abortPenaltyCandidates,
  } = useAdvisoryPoller<OwnerDashboardSnapshotData>(
    PENALTY_CANDIDATES_URL,
    applyPenaltyCandidates,
  );

  const refreshUsage = useCallback(async () => {
    usageAbortRef.current?.abort();
    const controller = new AbortController();
    usageAbortRef.current = controller;
    try {
      const snapshot = await fetchAdminDashboardSnapshot({
        includeOrders: false,
        includeRecommendations: false,
        includeLostBatchAlerts: false,
        includePendingReturns: false,
        includePenaltyCandidates: false,
        includeUsage: true,
        controller,
      });
      if (!snapshot || unmountedRef.current || controller.signal.aborted) return;
      if (!snapshot.failed?.usage) setUsage(snapshot.usage ?? null);
    } catch {
      // Usage is advisory — the banner renders nothing until a later mount.
    } finally {
      if (usageAbortRef.current === controller) usageAbortRef.current = null;
    }
  }, []);

  const handleReturnResolved = useCallback(() => {
    void refreshPendingReturns({ ignoreBackoff: true });
    void refreshPenaltyCandidates({ ignoreBackoff: true });
  }, [refreshPendingReturns, refreshPenaltyCandidates]);

  const handlePenaltyResolved = useCallback(() => {
    void refreshPenaltyCandidates({ ignoreBackoff: true });
  }, [refreshPenaltyCandidates]);

  const refreshOrders = useCallback(async (options?: { ignoreBackoff?: boolean }) => {
    if (refreshInFlightRef.current) return;
    if (!options?.ignoreBackoff && Date.now() < refreshBackoffUntilRef.current) return;
    refreshInFlightRef.current = true;
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    const startEpoch = mutationEpochRef.current;
    const startQuery = queryRef.current;
    const recordFailure = () => {
      refreshFailureStreakRef.current += 1;
      const delayMs = Math.min(
        ORDERS_MAX_BACKOFF_MS,
        ORDERS_POLL_INTERVAL_MS * 2 ** refreshFailureStreakRef.current,
      );
      refreshBackoffUntilRef.current = Date.now() + delayMs;
    };
    try {
      const freshOrders = await fetchAdminOrders({
        query: startQuery || undefined,
        controller,
      });
      if (
        unmountedRef.current ||
        controller.signal.aborted ||
        mutationEpochRef.current !== startEpoch ||
        queryRef.current !== startQuery
      ) {
        return;
      }
      if (!freshOrders) {
        recordFailure();
        return;
      }
      refreshFailureStreakRef.current = 0;
      refreshBackoffUntilRef.current = 0;

      setOrders((prev) => {
        if (pendingOrderIdsRef.current.size === 0) {
          return listsEqualById(prev, freshOrders) ? prev : freshOrders;
        }
        const merged = preservePendingOrders(prev, freshOrders, pendingOrderIdsRef.current);
        return listsEqualById(prev, merged) ? prev : merged;
      });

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
      if (
        unmountedRef.current ||
        (controller.signal.aborted &&
          (mutationEpochRef.current !== startEpoch || queryRef.current !== startQuery))
      ) {
        return;
      }
      recordFailure();
      logger.error('[OwnerDashboardClient] order refresh failed:', err);
    } finally {
      if (refreshAbortRef.current === controller) {
        refreshAbortRef.current = null;
      }
      refreshInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    setOrders(initialOrders);
  }, [initialOrders]);

  // Polling is the sole sync mechanism (Realtime on views never fires; see BUG-021).
  // Passes the active ?q= through so a filtered view survives the poll.
  useEffect(() => {
    unmountedRef.current = false;
    void refreshRecommendations();
    void refreshLostBatchAlerts();
    void refreshPendingReturns();
    void refreshPenaltyCandidates();
    void refreshUsage();
    const pollInterval = setInterval(() => {
      if (document.hidden) return; // F1: backgrounded tab must not spend Google Routes quota
      void refreshOrders();
      void refreshRecommendations();
      void refreshLostBatchAlerts();
      void refreshPendingReturns();
      void refreshPenaltyCandidates();
    }, ORDERS_POLL_INTERVAL_MS);

    return () => {
      unmountedRef.current = true;
      clearInterval(pollInterval);
      refreshAbortRef.current?.abort();
      usageAbortRef.current?.abort();
      abortRecommendations();
      abortLostBatchAlerts();
      abortPendingReturns();
      abortPenaltyCandidates();
    };
  }, [
    refreshOrders,
    refreshRecommendations,
    refreshLostBatchAlerts,
    refreshPendingReturns,
    refreshPenaltyCandidates,
    refreshUsage,
    abortRecommendations,
    abortLostBatchAlerts,
    abortPendingReturns,
    abortPenaltyCandidates,
  ]);

  // F1: when the tab becomes visible again, refresh immediately instead of
  // waiting up to 15s for the next tick.
  useEffect(() => {
    const onVisible = () => {
      if (document.hidden) return;
      void refreshOrders({ ignoreBackoff: true });
      void refreshRecommendations({ ignoreBackoff: true });
      void refreshLostBatchAlerts({ ignoreBackoff: true });
      void refreshPendingReturns({ ignoreBackoff: true });
      void refreshPenaltyCandidates({ ignoreBackoff: true });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [
    refreshOrders,
    refreshRecommendations,
    refreshLostBatchAlerts,
    refreshPendingReturns,
    refreshPenaltyCandidates,
  ]);

  // Polling is the sole sync mechanism (Realtime on views never fires; see BUG-021).

  // Listen for dismiss events from bell popup window
  // Accepted order from bell is handled by AdminLayout now.

  const handleAccept = useCallback(async (orderId: string) => {
    pendingOrderIdsRef.current.add(orderId);
    invalidateInflightOrdersPoll();
    setUpdating(orderId);
    try {
      const result = await acceptOrder(orderId);
      if (result.success) {
        setOrders(prev => prev.filter(o => o.id !== orderId));
      } else {
        push('Failed to accept: ' + result.error, 'error');
      }
    } finally {
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push, invalidateInflightOrdersPoll]);

  const handleFoodReady = useCallback(async (orderId: string) => {
    pendingOrderIdsRef.current.add(orderId);
    invalidateInflightOrdersPoll();
    setUpdating(orderId);
    try {
      const result = await markFoodReady(orderId);
      if (!result.success) push('Failed: ' + result.error, 'error');
    } finally {
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push, invalidateInflightOrdersPoll]);

  const handleCancelOrder = useCallback(async (orderId: string, reason: string) => {
    pendingOrderIdsRef.current.add(orderId);
    invalidateInflightOrdersPoll();
    setUpdating(orderId);
    try {
      const result = await cancelOrderByOwner(orderId, reason);
      if (!result.success) {
        push(result.error ?? 'Order cancellation failed', 'error');
        return false;
      }

      setOrders((prev) => prev.filter((o) => o.id !== orderId));
      const warnings = result.data?.warnings ?? [];
      if (warnings.length > 0) push(warnings.join(' '), 'error');
      else push('Order cancelled', 'success');
      return true;
    } catch {
      push('Could not confirm cancellation. Refresh the order before trying again.', 'error');
      return false;
    } finally {
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push, invalidateInflightOrdersPoll]);

  const handleDispatch = useCallback(async (orderId: string) => {
    pendingOrderIdsRef.current.add(orderId);
    invalidateInflightOrdersPoll();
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
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push, invalidateInflightOrdersPoll]);

  const handleMarkDelivered = useCallback(async (orderId: string) => {
    pendingOrderIdsRef.current.add(orderId);
    invalidateInflightOrdersPoll();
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
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [invalidateInflightOrdersPoll]);

  const handleConfirmDeliveryOverride = useCallback(async (orderId: string) => {
    const reason = window.prompt('Delivery override — why is the rider path not possible?\n(e.g. "rider stuck at door, GPS stale")');
    if (reason === null) return;
    if (reason.trim().length < 3) {
      push('Give a short reason (3–500 characters) for the audit trail.', 'error');
      return;
    }
    pendingOrderIdsRef.current.add(orderId);
    invalidateInflightOrdersPoll();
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
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push, invalidateInflightOrdersPoll]);

  const reloadAfterBatchChange = useCallback(
    async (includeLostBatchAlerts: boolean) => {
      try {
        const freshOrders = await fetchAdminOrders({
          query: queryRef.current || undefined,
        });
        if (freshOrders && !unmountedRef.current) {
          setOrders((prev) => {
            const merged = preservePendingOrders(prev, freshOrders, pendingOrderIdsRef.current);
            return listsEqualById(prev, merged) ? prev : merged;
          });
        }
      } catch (err) {
        logger.error('[OwnerDashboardClient] post-batch-change order reload failed:', err);
      }
      await refreshRecommendations({ ignoreBackoff: true });
      if (includeLostBatchAlerts) {
        await refreshLostBatchAlerts({ ignoreBackoff: true });
      }
    },
    [refreshRecommendations, refreshLostBatchAlerts],
  );

  const handleCombine = useCallback(async (orderAId: string, orderBId: string) => {
    pendingOrderIdsRef.current.add(orderBId);
    pendingOrderIdsRef.current.add(orderAId);
    invalidateInflightOrdersPoll();
    setUpdating(orderBId);
    try {
      const result = await combineAndDispatch(orderAId, orderBId);
      if (result.success && result.data) {
        if (result.data.riderName) {
          setCombinedNames((prev) => new Map(prev).set(orderBId, result.data.riderName));
        }
        pendingOrderIdsRef.current.delete(orderBId);
        pendingOrderIdsRef.current.delete(orderAId);
        await reloadAfterBatchChange(false);
      } else {
        push('Failed to combine: ' + result.error, 'error');
      }
    } finally {
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderBId);
      pendingOrderIdsRef.current.delete(orderAId);
      setUpdating(null);
    }
  }, [push, reloadAfterBatchChange, invalidateInflightOrdersPoll]);

  const handleMerge = useCallback(async (orderAId: string, orderBId: string) => {
    pendingOrderIdsRef.current.add(orderAId);
    pendingOrderIdsRef.current.add(orderBId);
    invalidateInflightOrdersPoll();
    setUpdating(orderAId);
    try {
      const result = await combineHeldPair(orderAId, orderBId);
      if (result.success && result.data) {
        if (result.data.riderName) {
          setCombinedNames((prev) => new Map(prev).set(orderBId, result.data.riderName));
        }
        pendingOrderIdsRef.current.delete(orderAId);
        pendingOrderIdsRef.current.delete(orderBId);
        await reloadAfterBatchChange(true);
      } else {
        push('Failed to merge: ' + result.error, 'error');
      }
    } finally {
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderAId);
      pendingOrderIdsRef.current.delete(orderBId);
      setUpdating(null);
    }
  }, [push, reloadAfterBatchChange, invalidateInflightOrdersPoll]);

  const handleUnbookRapido = useCallback(
    async (orderId: string) => {
      pendingOrderIdsRef.current.add(orderId);
      invalidateInflightOrdersPoll();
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
        invalidateInflightOrdersPoll();
        pendingOrderIdsRef.current.delete(orderId);
        setUpdating(null);
      }
    },
    [push, invalidateInflightOrdersPoll]
  );

  const handleBookRapido = useCallback(async (orderId: string) => {
    if (!window.confirm('Book this order for Rapido delivery?')) return;
    pendingOrderIdsRef.current.add(orderId);
    invalidateInflightOrdersPoll();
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
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push, handleUnbookRapido, invalidateInflightOrdersPoll]);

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
      <PlanUsageBanner usage={usage} snapshotManaged={true} />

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
                  onReturnResolved={handleReturnResolved}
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
                onCancelOrder={handleCancelOrder}
                dispatchError={dispatchErrors.get(order.id) ?? null}
                onPrintBill={printReady ? handlePrintBill : undefined}
                onPrintKot={printReady ? handlePrintKot : undefined}
                hasPendingReturn={pendingReturnIds.has(order.id)}
                onReturnResolved={handleReturnResolved}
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
                  onReturnResolved={handleReturnResolved}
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
                onReturnResolved={handleReturnResolved}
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
                  onDone={handlePenaltyResolved}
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
