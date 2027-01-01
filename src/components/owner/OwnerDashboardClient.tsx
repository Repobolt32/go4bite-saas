'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { listsEqualById, keyedMapsEqual } from '@/lib/listEquality';
import { logger } from '@/lib/logger';
import { useSearchParams } from 'next/navigation';
import {
  acceptOrder,
  markFoodReady,
  dispatchOrder,
  markDeliveredByOwner,
  ownerConfirmDelivery,
  cancelOrderByOwner,
  toggleOnlineStatus,
  combineAndDispatch,
  combineHeldPair,
  bookForRapido,
  unbookRapido,
} from '@/app/actions/ownerActions';
import type {
  BatchRecommendationResult,
  LostBatchAlert,
  ReturnPenaltyCandidate,
} from '@/app/actions/ownerActions';
import type { OwnerDashboardSnapshotData } from '@/lib/ownerDashboardRead';
import { AnimatePresence } from 'framer-motion';
import type { OrderRecord } from '@/types/orders';
import { toOrderRecord } from '@/types/orders';
import {
  createEmptyCancelledOrdersPage,
  type CancelledOrdersPage,
} from '@/lib/cancelledOrdersRead';
import type { CompletedOrdersPage } from '@/lib/completedOrdersRead';
import { sanitizeOrderSearchQuery } from '@/lib/orderSearch';
import { useToast } from '@/components/ui/ToastProvider';
import { printReceipt, canPrint, PRINT_SKIPPED } from '@/lib/printing/client';
import OrderCard from './OrderCard';
import ReturnPenaltyControl from './ReturnPenaltyControl';
import UnreachableReportsPanel from './UnreachableReportsPanel';
import OnlineToggle from './OnlineToggle';
import RiderPayoutsPanel from './RiderPayoutsPanel';
import CancelledOrdersSection from './CancelledOrdersSection';
import CompletedOrdersTable from './CompletedOrdersTable';
import { DEFAULT_RETURN_FORCE_CLOSE_MINUTES } from '@/lib/returnPolicy';

const ORDERS_POLL_INTERVAL_MS = 15_000;
const ORDERS_FETCH_TIMEOUT_MS = 10_000;
const ORDERS_MAX_BACKOFF_MS = 120_000;
const SEARCH_DEBOUNCE_MS = 300;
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

export default function OwnerDashboardClient({
  initialOrders,
  initialOnlineStatus,
  initialCancelledData,
  returnForceCloseMinutes = DEFAULT_RETURN_FORCE_CLOSE_MINUTES,
}: {
  initialOrders: OrderRecord[];
  initialOnlineStatus: boolean;
  initialCancelledData?: CancelledOrdersPage;
  /** Server-configured force-close window (env-driven). */
  returnForceCloseMinutes?: number;
}) {
  const { push } = useToast();
  const [orders, setOrders] = useState<OrderRecord[]>(initialOrders);
  const [updating, setUpdating] = useState<string | null>(null);
  const [online, setOnline] = useState(initialOnlineStatus);
  const [toggleLoading, setToggleLoading] = useState(false);
  const [recommendations, setRecommendations] = useState<Map<string, BatchRecommendationResult>>(new Map());
  const [lostBatchAlerts, setLostBatchAlerts] = useState<Map<string, LostBatchAlert>>(new Map());
  const [combinedNames, setCombinedNames] = useState<Map<string, string>>(new Map());
  const pendingOrderIdsRef = useRef<Set<string>>(new Set());
  const [dispatchErrors, setDispatchErrors] = useState<Map<string, string>>(new Map());
  const [printReady, setPrintReady] = useState(false);
  const [, setPendingReturnIds] = useState<Set<string>>(new Set());
  const [penaltyCandidates, setPenaltyCandidates] = useState<ReturnPenaltyCandidate[]>([]);
  useEffect(() => { setPrintReady(canPrint()); }, []);

  const searchParams = useSearchParams();
  const searchQuery = searchParams?.get('q') || '';
  const urlView = searchParams?.get('view') || '';
  const linkedOrderParam = searchParams?.get('order') || '';
  const linkedOrderIdParam = searchParams?.get('orderId') || '';
  const [activeView, setActiveView] = useState<string>(urlView);
  useEffect(() => {
    setActiveView(urlView);
  }, [urlView]);
  const isAllView = activeView === 'all' || activeView === 'completed';
  const isCancelledView = activeView === 'cancelled';

  // Cancelled view: unresolved cancelled orders by default; independent search
  // (`cancelled_q`) separated from the active-board ?q= and All Orders search.
  const initialCancelledQuery = sanitizeOrderSearchQuery(initialCancelledData?.query ?? '');
  const [cancelledData, setCancelledData] = useState<CancelledOrdersPage>(
    () => initialCancelledData ?? createEmptyCancelledOrdersPage(''),
  );
  const [cancelledSearchInput, setCancelledSearchInput] = useState(
    () => initialCancelledData?.query ?? '',
  );
  const [appliedCancelledQuery, setAppliedCancelledQuery] = useState(
    () => initialCancelledQuery,
  );
  const [cancelledFetchTick, setCancelledFetchTick] = useState(0);
  const cancelledFetchTickRef = useRef(0);
  useEffect(() => {
    cancelledFetchTickRef.current = cancelledFetchTick;
  }, [cancelledFetchTick]);
  const [cancelledSearching, setCancelledSearching] = useState(false);
  const [loadingMoreCancelled, setLoadingMoreCancelled] = useState(false);
  const [loadMoreCancelledError, setLoadMoreCancelledError] = useState<string | null>(null);
  const cancelledFetchAbortRef = useRef<AbortController | null>(null);
  const cancelledLoadMoreAbortRef = useRef<AbortController | null>(null);
  const appliedCancelledRequestRef = useRef<string>(
    `${initialCancelledQuery}|${linkedOrderParam}|${linkedOrderIdParam}|0`,
  );
  const cancelledActiveRequestRef = useRef<string>(
    `${initialCancelledQuery}|${linkedOrderParam}|${linkedOrderIdParam}|0`,
  );

  useEffect(() => {
    if (!initialCancelledData) return;
    cancelledFetchAbortRef.current?.abort();
    cancelledFetchAbortRef.current = null;
    cancelledLoadMoreAbortRef.current?.abort();
    cancelledLoadMoreAbortRef.current = null;
    setCancelledSearching(false);
    setLoadingMoreCancelled(false);
    setCancelledData(initialCancelledData);
    setLoadMoreCancelledError(null);
    const q = sanitizeOrderSearchQuery(initialCancelledData.query ?? '');
    setCancelledSearchInput(initialCancelledData.query ?? '');
    setAppliedCancelledQuery(q);
    const key = `${q}|${linkedOrderParam}|${linkedOrderIdParam}|${cancelledFetchTickRef.current}`;
    appliedCancelledRequestRef.current = key;
    cancelledActiveRequestRef.current = key;
  }, [initialCancelledData, linkedOrderParam, linkedOrderIdParam]);

  const cancelledSearchInputRef = useRef(cancelledSearchInput);
  useEffect(() => {
    if (cancelledSearchInputRef.current === cancelledSearchInput) return;
    cancelledSearchInputRef.current = cancelledSearchInput;
    // Any keystroke cancels an in-flight cancelled request immediately.
    cancelledFetchAbortRef.current?.abort();
    cancelledLoadMoreAbortRef.current?.abort();
    cancelledLoadMoreAbortRef.current = null;
    cancelledActiveRequestRef.current = '';
    setLoadingMoreCancelled(false);
    setLoadMoreCancelledError(null);
    const trimmed = cancelledSearchInput.trim();
    if (!trimmed) {
      setAppliedCancelledQuery('');
      setCancelledFetchTick((n) => n + 1);
      return;
    }
    const timer = setTimeout(() => {
      setAppliedCancelledQuery(sanitizeOrderSearchQuery(cancelledSearchInput));
      setCancelledFetchTick((n) => n + 1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [cancelledSearchInput]);

  useEffect(() => {
    const requestId = `${appliedCancelledQuery}|${linkedOrderParam}|${linkedOrderIdParam}|${cancelledFetchTick}`;
    cancelledActiveRequestRef.current = requestId;
    // StrictMode duplicate-refetch guard: one logical request per key.
    if (requestId === appliedCancelledRequestRef.current) {
      setCancelledSearching(false);
      return;
    }
    cancelledLoadMoreAbortRef.current?.abort();
    cancelledLoadMoreAbortRef.current = null;
    setLoadingMoreCancelled(false);
    setLoadMoreCancelledError(null);
    const controller = new AbortController();
    cancelledFetchAbortRef.current?.abort();
    cancelledFetchAbortRef.current = controller;
    const params = new URLSearchParams({ view: 'cancelled' });
    if (appliedCancelledQuery) params.set('cancelled_q', appliedCancelledQuery);
    if (linkedOrderParam) params.set('order', linkedOrderParam);
    if (linkedOrderIdParam) params.set('orderId', linkedOrderIdParam);

    setCancelledSearching(true);

    fetch(`/api/admin/orders?${params.toString()}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { success?: boolean; data?: CancelledOrdersPage };
      })
      .then((body) => {
        if (controller.signal.aborted) return;
        if (body?.success && body.data) {
          setCancelledData(body.data);
          setLoadMoreCancelledError(null);
          appliedCancelledRequestRef.current = requestId;
        }
        setCancelledSearching(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setCancelledSearching(false);
      });

    return () => controller.abort();
  }, [appliedCancelledQuery, cancelledFetchTick, linkedOrderParam, linkedOrderIdParam]);

  // All Orders: lazy, fetched only when its tab is opened/changed.
  const [allData, setAllData] = useState<CompletedOrdersPage | null>(null);
  const [allSearchInput, setAllSearchInput] = useState(() => searchQuery);
  const [allAppliedQuery, setAllAppliedQuery] = useState(() =>
    sanitizeOrderSearchQuery(searchQuery),
  );
  const [allFetchTick, setAllFetchTick] = useState(0);
  const [allRange, setAllRange] = useState<{ start: string; end: string } | null>(null);
  const [allLoading, setAllLoading] = useState(false);
  const [allError, setAllError] = useState<string | null>(null);
  const [loadingMoreAll, setLoadingMoreAll] = useState(false);
  const [loadMoreAllError, setLoadMoreAllError] = useState<string | null>(null);
  const allFetchAbortRef = useRef<AbortController | null>(null);
  const allLoadMoreAbortRef = useRef<AbortController | null>(null);
  const allAppliedKeyRef = useRef<string | null>(null);
  const allActiveKeyRef = useRef<string | null>(null);

  const allSearchInputRef = useRef(allSearchInput);
  useEffect(() => {
    if (allSearchInputRef.current === allSearchInput) return;
    allSearchInputRef.current = allSearchInput;
    allFetchAbortRef.current?.abort();
    allLoadMoreAbortRef.current?.abort();
    allLoadMoreAbortRef.current = null;
    allActiveKeyRef.current = null;
    setLoadingMoreAll(false);
    setLoadMoreAllError(null);
    const trimmed = allSearchInput.trim();
    if (!trimmed) {
      setAllAppliedQuery('');
      setAllFetchTick((n) => n + 1);
      return;
    }
    const timer = setTimeout(() => {
      setAllAppliedQuery(sanitizeOrderSearchQuery(allSearchInput));
      setAllFetchTick((n) => n + 1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [allSearchInput]);

  useEffect(() => {
    if (!isAllView) {
      allLoadMoreAbortRef.current?.abort();
      allLoadMoreAbortRef.current = null;
      allActiveKeyRef.current = null;
      setLoadingMoreAll(false);
      setLoadMoreAllError(null);
      return;
    }
    const rangeKey = allRange ? `${allRange.start}..${allRange.end}` : '';
    const requestKey = `${allAppliedQuery}|${rangeKey}|${allFetchTick}`;
    allActiveKeyRef.current = requestKey;
    if (allAppliedKeyRef.current === requestKey) return;
    allLoadMoreAbortRef.current?.abort();
    allLoadMoreAbortRef.current = null;
    setLoadingMoreAll(false);
    setLoadMoreAllError(null);
    const controller = new AbortController();
    allFetchAbortRef.current?.abort();
    allFetchAbortRef.current = controller;
    const params = new URLSearchParams({ view: 'all' });
    if (allAppliedQuery) params.set('q', allAppliedQuery);
    if (allRange) {
      params.set('start', allRange.start);
      params.set('end', allRange.end);
    }

    setAllLoading(true);
    setAllError(null);
    setLoadMoreAllError(null);
    setAllData(null);

    fetch(`/api/admin/orders?${params.toString()}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { success?: boolean; data?: CompletedOrdersPage };
      })
      .then((body) => {
        if (controller.signal.aborted) return;
        if (!body?.success || !body.data) {
          setAllError('Failed to load all orders.');
          setAllLoading(false);
          return;
        }
        setAllData(body.data);
        setAllError(null);
        setLoadMoreAllError(null);
        allAppliedKeyRef.current = requestKey;
        setAllLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setAllError('Failed to load all orders.');
        setAllLoading(false);
      });

    return () => controller.abort();
  }, [isAllView, allAppliedQuery, allRange, allFetchTick]);

  const queryRef = useRef(searchQuery);
  const unmountedRef = useRef(false);
  const refreshInFlightRef = useRef(false);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const refreshFailureStreakRef = useRef(0);
  const refreshBackoffUntilRef = useRef(0);
  const mutationEpochRef = useRef(0);
  const lastCancelledFingerprintRef = useRef<string | null>(null);

  useEffect(() => {
    queryRef.current = searchQuery;
    refreshAbortRef.current?.abort();
  }, [searchQuery, initialOrders]);

  const invalidateInflightOrdersPoll = useCallback(() => {
    mutationEpochRef.current += 1;
    refreshAbortRef.current?.abort();
  }, []);

  const applyPenaltyCandidates = useCallback((snapshot: OwnerDashboardSnapshotData) => {
    if (!snapshot.failed?.penaltyCandidates && Array.isArray(snapshot.penaltyCandidates)) {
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
    }
    // Fingerprint polling: refetch unresolved-cancelled only when its
    // fingerprint changes (or on explicit visibility/mutation refresh).
    const fingerprint = snapshot.cancelledFingerprint;
    if (typeof fingerprint === 'string' && !snapshot.failed?.cancelled) {
      const previous = lastCancelledFingerprintRef.current;
      lastCancelledFingerprintRef.current = fingerprint;
      if (previous !== null && previous !== fingerprint) {
        setCancelledFetchTick((n) => n + 1);
      }
    }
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

  const handleReturnResolved = useCallback(() => {
    setCancelledFetchTick((n) => n + 1);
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

  useEffect(() => {
    unmountedRef.current = false;
    void refreshRecommendations();
    void refreshLostBatchAlerts();
    void refreshPendingReturns();
    void refreshPenaltyCandidates();
    const pollInterval = setInterval(() => {
      if (document.hidden) return;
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
      abortRecommendations();
      abortLostBatchAlerts();
      abortPendingReturns();
      abortPenaltyCandidates();
      cancelledFetchAbortRef.current?.abort();
      allFetchAbortRef.current?.abort();
    };
  }, [
    refreshOrders,
    refreshRecommendations,
    refreshLostBatchAlerts,
    refreshPendingReturns,
    refreshPenaltyCandidates,
    abortRecommendations,
    abortLostBatchAlerts,
    abortPendingReturns,
    abortPenaltyCandidates,
  ]);

  useEffect(() => {
    const onVisible = () => {
      if (document.hidden) return;
      setCancelledFetchTick((n) => n + 1);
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

  const handleAccept = useCallback(async (orderId: string) => {
    pendingOrderIdsRef.current.add(orderId);
    invalidateInflightOrdersPoll();
    setUpdating(orderId);
    try {
      const result = await acceptOrder(orderId);
      if (result.success) {
        setOrders((prev) => prev.filter((o) => o.id !== orderId));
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
      if (!result.success) {
        push('Failed: ' + result.error, 'error');
      } else {
        const updatedRow = 'data' in result ? result.data : undefined;
        setOrders((prev) =>
          prev.map((o) =>
            o.id === orderId
              ? ({
                  ...o,
                  order_status: updatedRow?.order_status ?? 'ready',
                  food_ready_at:
                    updatedRow?.food_ready_at ?? o.food_ready_at ?? new Date().toISOString(),
                  pickup_issue_at: null,
                } as OrderRecord)
              : o,
          ),
        );
      }
    } finally {
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push, invalidateInflightOrdersPoll]);

  const refreshAfterCancel = useCallback(() => {
    setCancelledFetchTick((n) => n + 1);
    void refreshPenaltyCandidates({ ignoreBackoff: true });
  }, [refreshPenaltyCandidates]);

  const handleCancelOrder = useCallback(async (orderId: string, reason: string) => {
    pendingOrderIdsRef.current.add(orderId);
    invalidateInflightOrdersPoll();
    setUpdating(orderId);
    let dissolvedBatchId: string | null = null;
    try {
      const result = await cancelOrderByOwner(orderId, reason);
      if (!result.success) {
        push(result.error ?? 'Order cancellation failed', 'error');
        return false;
      }

      dissolvedBatchId =
        (result.data as { batch_id?: string | null } | undefined)?.batch_id ?? null;
      setOrders((prev) => {
        const batchId =
          dissolvedBatchId ?? prev.find((o) => o.id === orderId)?.batch_id ?? null;
        return prev
          .filter((o) => o.id !== orderId)
          .map((o) =>
            batchId && o.batch_id === batchId
              ? ({ ...o, batch_id: null, batch_index: null } as OrderRecord)
              : o,
          );
      });
      refreshAfterCancel();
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
      if (dissolvedBatchId) {
        void refreshOrders({ ignoreBackoff: true });
      }
    }
  }, [push, invalidateInflightOrdersPoll, refreshOrders, refreshAfterCancel]);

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
        setOrders((prev) =>
          prev.map((o) =>
            o.id === orderId
              ? ({
                  ...o,
                  order_status: 'out_for_delivery',
                  manual_dispatch: true,
                  pickup_otp_verified_at: o.pickup_otp_verified_at ?? new Date().toISOString(),
                  rider_started_at:
                    o.rider_started_at ?? (o.rider_id ? new Date().toISOString() : null),
                } as OrderRecord)
              : o,
          ),
        );
        push(
          result.dispatchedVia === 'owner'
            ? 'Manual dispatch recorded - no rider assigned'
            : 'Manual dispatch recorded with the assigned rider',
          'success',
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
              ? ({ ...o, order_status: 'delivered', delivered_at: new Date().toISOString() } as OrderRecord)
              : o,
          ),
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
              : o,
          ),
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
    async (orderId: string): Promise<{ success: boolean; error?: string }> => {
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
          return { success: false, error: result.error || 'Failed to unbook Rapido' };
        }
        push('Rapido booking removed', 'success');
        return { success: true };
      } catch (err) {
        logger.error('unbookRapido failed', err);
        setOrders((prev) => prev.map((o) => (o.id === orderId ? ({ ...o, rapido_booked_at: prevTime } as OrderRecord) : o)));
        push('Failed to unbook Rapido', 'error');
        return { success: false, error: 'Failed to unbook Rapido' };
      } finally {
        invalidateInflightOrdersPoll();
        pendingOrderIdsRef.current.delete(orderId);
        setUpdating(null);
      }
    },
    [push, invalidateInflightOrdersPoll],
  );

  const handleBookRapido = useCallback(async (orderId: string): Promise<{ success: boolean; error?: string }> => {
    pendingOrderIdsRef.current.add(orderId);
    invalidateInflightOrdersPoll();
    setUpdating(orderId);
    const nowIso = new Date().toISOString();
    setOrders((prev) =>
      prev.map((o) => (o.id === orderId ? ({ ...o, rapido_booked_at: nowIso } as OrderRecord) : o)),
    );
    try {
      const result = await bookForRapido(orderId);
      if (!result.success) {
        setOrders((prev) =>
          prev.map((o) => (o.id === orderId ? ({ ...o, rapido_booked_at: null } as OrderRecord) : o)),
        );
        push('Failed to book Rapido: ' + result.error, 'error');
        return { success: false, error: result.error || 'Failed to book Rapido' };
      }
      const serverBookedAt =
        'data' in result && result.data && typeof (result.data as { rapido_booked_at?: unknown }).rapido_booked_at === 'string'
          ? (result.data as { rapido_booked_at: string }).rapido_booked_at
          : null;
      if (serverBookedAt) {
        setOrders((prev) =>
          prev.map((o) =>
            o.id === orderId ? ({ ...o, rapido_booked_at: serverBookedAt } as OrderRecord) : o,
          ),
        );
      }
      push('Order booked for Rapido', 'success', {
        label: 'Undo',
        onClick: () => { void handleUnbookRapido(orderId); },
      });
      return { success: true };
    } catch {
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? ({ ...o, rapido_booked_at: null } as OrderRecord) : o)),
      );
      push('Failed to book Rapido', 'error');
      return { success: false, error: 'Failed to book Rapido' };
    } finally {
      invalidateInflightOrdersPoll();
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push, handleUnbookRapido, invalidateInflightOrdersPoll]);

  const handleToggleOnline = useCallback(async (newState: boolean) => {
    setToggleLoading(true);
    setOnline(newState);
    const result = await toggleOnlineStatus(newState);
    if (!result.success) {
      setOnline(!newState);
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

  const handleSelectView = useCallback(
    (nextView: '' | 'all' | 'cancelled') => {
      const params = new URLSearchParams(
        searchParams?.toString() ??
          (typeof window !== 'undefined' ? window.location.search : ''),
      );
      if (nextView === 'all') {
        params.set('view', 'all');
      } else if (nextView === 'cancelled') {
        params.set('view', 'cancelled');
      } else {
        params.delete('view');
      }
      const qs = params.toString();
      if (typeof window !== 'undefined') {
        const pathname = window.location.pathname;
        const basePath = pathname.endsWith('/admin/orders') ? pathname : '/admin/orders';
        window.history.pushState(null, '', qs ? `${basePath}?${qs}` : basePath);
      }
      setActiveView(nextView);
    },
    [searchParams],
  );

  const handleLoadMoreCancelled = useCallback(async () => {
    if (loadingMoreCancelled || cancelledData.nextPage === null) return;
    const requestId = cancelledActiveRequestRef.current;
    if (!requestId) return;
    const controller = new AbortController();
    cancelledLoadMoreAbortRef.current?.abort();
    cancelledLoadMoreAbortRef.current = controller;
    setLoadingMoreCancelled(true);
    setLoadMoreCancelledError(null);
    try {
      const params = new URLSearchParams({
        view: 'cancelled',
        page: String(cancelledData.nextPage),
      });
      if (cancelledData.query) params.set('cancelled_q', cancelledData.query);
      const res = await fetch(`/api/admin/orders?${params.toString()}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (controller.signal.aborted || cancelledActiveRequestRef.current !== requestId) return;
      if (!res.ok) {
        setLoadMoreCancelledError('Failed to load more cancelled orders.');
        return;
      }
      const body = (await res.json()) as { success?: boolean; data?: CancelledOrdersPage };
      if (controller.signal.aborted || cancelledActiveRequestRef.current !== requestId) return;
      if (!body?.success || !body.data) {
        setLoadMoreCancelledError('Failed to load more cancelled orders.');
        return;
      }
      const incoming = body.data;
      setCancelledData((prev) => {
        const seen = new Set(prev.orders.map((o) => o.id));
        const appended = incoming.orders.filter((o) => !seen.has(o.id));
        return {
          ...prev,
          orders: [...prev.orders, ...appended],
          returns: { ...prev.returns, ...incoming.returns },
          page: incoming.page,
          nextPage: incoming.nextPage,
        };
      });
    } catch {
      if (controller.signal.aborted || cancelledActiveRequestRef.current !== requestId) return;
      setLoadMoreCancelledError('Failed to load more cancelled orders.');
    } finally {
      if (cancelledLoadMoreAbortRef.current === controller) {
        cancelledLoadMoreAbortRef.current = null;
        setLoadingMoreCancelled(false);
      }
    }
  }, [loadingMoreCancelled, cancelledData.nextPage, cancelledData.query]);

  const handleRetryAll = useCallback(() => {
    allAppliedKeyRef.current = null;
    setAllFetchTick((n) => n + 1);
  }, []);

  const handleLoadMoreAll = useCallback(async () => {
    if (loadingMoreAll || !allData || allData.nextPage === null) return;
    const requestKey = allActiveKeyRef.current;
    if (!requestKey) return;
    const controller = new AbortController();
    allLoadMoreAbortRef.current?.abort();
    allLoadMoreAbortRef.current = controller;
    setLoadingMoreAll(true);
    setLoadMoreAllError(null);
    try {
      const params = new URLSearchParams({
        view: 'all',
        page: String(allData.nextPage),
      });
      if (allData.query) params.set('q', allData.query);
      if (allData.start) params.set('start', allData.start);
      if (allData.end) params.set('end', allData.end);
      const res = await fetch(`/api/admin/orders?${params.toString()}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (controller.signal.aborted || allActiveKeyRef.current !== requestKey) return;
      if (!res.ok) {
        setLoadMoreAllError('Failed to load more orders.');
        return;
      }
      const body = (await res.json()) as { success?: boolean; data?: CompletedOrdersPage };
      if (controller.signal.aborted || allActiveKeyRef.current !== requestKey) return;
      if (!body?.success || !body.data) {
        setLoadMoreAllError('Failed to load more orders.');
        return;
      }
      const incoming = body.data;
      setAllData((prev) => {
        if (!prev) return incoming;
        const seen = new Set(prev.orders.map((o) => o.id));
        const appended = incoming.orders.filter((o) => !seen.has(o.id));
        return {
          ...prev,
          orders: [...prev.orders, ...appended],
          page: incoming.page,
          nextPage: incoming.nextPage,
        };
      });
    } catch {
      if (controller.signal.aborted || allActiveKeyRef.current !== requestKey) return;
      setLoadMoreAllError('Failed to load more orders.');
    } finally {
      if (allLoadMoreAbortRef.current === controller) {
        allLoadMoreAbortRef.current = null;
        setLoadingMoreAll(false);
      }
    }
  }, [loadingMoreAll, allData]);

  const handleSelectAllRange = useCallback((range: { start: string; end: string }) => {
    setAllRange(range);
  }, []);

  const prevIsAllViewRef = useRef(isAllView);
  useEffect(() => {
    if (isAllView && !prevIsAllViewRef.current) {
      const clean = sanitizeOrderSearchQuery(searchQuery);
      if (allSearchInput !== searchQuery || allAppliedQuery !== clean) {
        setAllSearchInput(searchQuery);
        setAllAppliedQuery(clean);
        setAllFetchTick((n) => n + 1);
      }
    }
    prevIsAllViewRef.current = isAllView;
  }, [isAllView, searchQuery, allSearchInput, allAppliedQuery]);

  const currentOrders = [
    ...orders.filter((o) => o.order_status === 'confirmed'),
    ...orders.filter((o) => o.order_status === 'preparing'),
    ...orders.filter((o) => o.order_status === 'ready'),
    ...orders.filter((o) => o.order_status === 'out_for_delivery'),
  ];

  return (
    <div className="space-y-8 pb-32 relative">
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

      {/* S3: informational customer-unreachable alerts (never approval-blocking) */}
      <UnreachableReportsPanel />

      {/* Three-view switcher: live Orders board, Cancelled handoffs, lazy All Orders log */}
      <div role="tablist" aria-label="Orders views" className="inline-flex items-center gap-1 rounded-full bg-slate-100 p-1">
        <button
          type="button"
          role="tab"
          aria-selected={!isAllView && !isCancelledView}
          onClick={() => handleSelectView('')}
          className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all ${
            !isAllView && !isCancelledView
              ? 'bg-[#E61D49] text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Orders
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={isCancelledView}
          onClick={() => handleSelectView('cancelled')}
          className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all ${
            isCancelledView
              ? 'bg-[#E61D49] text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Cancelled
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={isAllView}
          onClick={() => handleSelectView('all')}
          className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all ${
            isAllView
              ? 'bg-[#E61D49] text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          All Orders
        </button>
      </div>

      {isAllView ? (
        <CompletedOrdersTable
          data={allData}
          loading={allLoading}
          error={allError}
          onRetry={handleRetryAll}
          onLoadMore={handleLoadMoreAll}
          loadingMore={loadingMoreAll}
          loadMoreError={loadMoreAllError}
          searchValue={allSearchInput}
          onSearchValueChange={setAllSearchInput}
          range={
            allRange ??
            (allData?.start && allData.end
              ? { start: allData.start, end: allData.end }
              : null)
          }
          onRangeSelect={handleSelectAllRange}
        />
      ) : isCancelledView ? (
        <div id="cancelled-orders-section" tabIndex={-1} className="space-y-8">
          <CancelledOrdersSection
            data={cancelledData}
            searchValue={cancelledSearchInput}
            onSearchValueChange={setCancelledSearchInput}
            searching={cancelledSearching}
            onLoadMore={handleLoadMoreCancelled}
            loadingMore={loadingMoreCancelled}
            loadMoreError={loadMoreCancelledError}
            onReturnResolved={handleReturnResolved}
            forceCloseMinutes={returnForceCloseMinutes}
          />
        </div>
      ) : (
        <>
          <section id="current-orders-section">
            <h3 className="text-sm font-semibold text-slate-400 uppercase tracking-[0.08em] mb-6">
              Current Orders ({currentOrders.length})
            </h3>
            {currentOrders.length === 0 ? (
              <div className="text-center py-20 bg-slate-50/50 rounded-[2.5rem] border border-dashed border-slate-200">
                <p className="text-slate-400 font-bold uppercase tracking-wide text-xs">No active orders in kitchen</p>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <AnimatePresence mode="popLayout">
                  {currentOrders.map((order) => (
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
                    />
                  ))}
                </AnimatePresence>
              </div>
            )}
          </section>

          {/* S2-07: resolved returns still inside the seven-day penalty window */}
          {penaltyCandidates.length > 0 && (
            <section>
              <h3 className="text-sm font-semibold text-red-500 uppercase tracking-[0.08em] mb-6">
                Return Penalties ({penaltyCandidates.length})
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

          <div id="rider-payouts" className="scroll-mt-24">
            <RiderPayoutsPanel />
          </div>
        </>
      )}
    </div>
  );
}
