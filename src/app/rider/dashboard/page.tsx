'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  startRiding,
  markOrderAsDeliveredRider,
  updateLocation,
  setRiderOnline,
  logoutRider,
  refreshRiderSessionToken,
  getRiderSession,
} from '@/app/actions/riderActions';
import TerminalView from '@/components/rider/TerminalView';
import type { CustomerUnavailableCaseSummary } from '@/lib/customerUnavailable';
import { getRestoCoordinates } from '@/lib/validation';
import { logger } from '@/lib/logger';
import EarningsView from '@/components/rider/EarningsView';
import HistoryView from '@/components/rider/HistoryView';
import { Bike, BarChart3, LogOut, RefreshCw, Clock, AlertCircle, X } from 'lucide-react';
import { useBackgroundLocation, LocationSync } from '@/hooks/useBackgroundLocation';
import { usePushRegistration } from '@/hooks/usePushRegistration';
import { useRiderOnlineSync } from '@/components/rider/useRiderOnlineSync';
import { useToast } from '@/components/ui/ToastProvider';
import { readDashCache, writeDashCache, clearDashCache } from '@/lib/riderDashCache';
import { hideRiderSplash } from '@/lib/capacitorSplash';
import { TimeoutError, withAbortTimeout } from '@/lib/withTimeout';
import type { RiderHistoryRow } from '@/lib/riderHistoryRead';

interface RiderSession {
  id: string;
  name: string;
  phone: string;
  token: string;
  /** S2-11: active tenant, used to key the dashboard cache. */
  restaurantId: string | null;
}

interface RiderStats {
  totalDeliveries: number;
  totalEarnings: number;
  todayDeliveries: number;
  todayEarnings: number;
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
  delivery_code_required?: boolean | null;
  pickup_otp_verified_at?: string | null;
  rider_started_at?: string | null;
  pickup_issue_at?: string | null;
  customer_arrival_at?: string | null;
  customer_arrival_lat?: number | null;
  customer_arrival_lng?: number | null;
  customer_call_attempt_count?: number;
  customer_call_last_attempt_at?: string | null;
  customer_unavailable_case?: CustomerUnavailableCaseSummary | null;
}

interface PendingReturnItem {
  returnId: string;
  orderId: string;
  createdAt: string | null;
  friendlyId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  deliveryAddress?: string | null;
  cancelledBy?: string | null;
  cancelReason?: string | null;}

// BUG-011 (c): the rider session JWT lives ONLY in an httpOnly cookie (set by
// loginRider). No session helper writes to localStorage anymore — the token is
// held in React state only and rehydrated server-side via getRiderSession().

const DASHBOARD_POLL_INTERVAL_MS = 10_000;
const DASHBOARD_REQUEST_TIMEOUT_MS = 10_000;
const DASHBOARD_MAX_BACKOFF_MS = 60_000;
const HISTORY_REQUEST_TIMEOUT_MS = 8_000;
const HISTORY_TTL_MS = 30_000;
// S2 (issue #7): a Deliver tap skips the GPS acquisition + upload round trips
// when the background uploader's last fix is younger than this — the server's
// 0.2 km gate already judges that position. 12 s sits in the ticket's 10–15 s
// band and matches the uploader's 10 s upload cadence.
const DELIVER_GPS_FRESHNESS_MS = 12_000;

interface DashboardApiResponse {
  success: boolean;
  stats?: RiderStats;
  activeOrders?: ActiveOrder[];
  pendingReturns?: PendingReturnItem[];
  serverNow?: string | null;
  penaltyNotice?: { count: number; total: number } | null;
  authExpired?: boolean;
  error?: string;
}

/** Restaurant coords for the return-leg navigation (env-driven; null if unset). */
function safeRestoCoords(): { lat: number | null; lng: number | null } {
  try {
    return getRestoCoordinates();
  } catch {
    return { lat: null, lng: null };
  }
}

export default function RiderDashboardPage() {
  const [rider, setRider] = useState<RiderSession | null>(null);
  const [activeOrders, setActiveOrders] = useState<ActiveOrder[]>([]);
  const [pendingReturns, setPendingReturns] = useState<PendingReturnItem[]>([]);
  const [serverNow, setServerNow] = useState<string | null>(null);
  const [stats, setStats] = useState<RiderStats | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'terminal' | 'earnings' | 'history'>('terminal');
  const [historyOrders, setHistoryOrders] = useState<RiderHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [penaltyNotice, setPenaltyNotice] = useState<{ count: number; total: number } | null>(null);
  const [penaltyDismissed, setPenaltyDismissed] = useState(false);
  const router = useRouter();
  const { push } = useToast();

  // Ref to latest rider so async callbacks always see current state without re-subscribing
  const riderRef = useRef<RiderSession | null>(null);
  useEffect(() => {
    riderRef.current = rider;
  }, [rider]);

  useEffect(() => {
    setPenaltyNotice(null);
    setPenaltyDismissed(false);
  }, [rider?.id]);

  // Consecutive *definitive* auth-expiry results. Transient/network failures
  // never increment this — a single hiccup must not log the rider out.
  const authExpiryStreak = useRef(0);
  const isLoggingOutRef = useRef(false);
  const isMountedRef = useRef(true);
  const activeControllerRef = useRef<AbortController | null>(null);
  const pollInFlightRef = useRef(false);
  const historyControllerRef = useRef<AbortController | null>(null);
  const historyInFlightRef = useRef(false);
  const consecutiveFailuresRef = useRef(0);
  const nextPollAtRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      pollInFlightRef.current = false;
      historyControllerRef.current?.abort();
      historyControllerRef.current = null;
      historyInFlightRef.current = false;
    };
  }, []);

  // ─── Online state sync (F13: optimistic + rollback) ───────────────────────
  const { isOnline, setIsOnline, hydrateOnline } = useRiderOnlineSync(
    rider ? { token: rider.token, id: rider.id } : null,
  );

  const handleLocationError = useCallback(() => {
    setIsOnline(false);
  }, [setIsOnline]);

  const trackingActive = isOnline && activeOrders.length > 0;
  const restoCoords = safeRestoCoords();

  const {
    geoError,
    setGeoError,
    lastLat,
    lastLng,
    lastFixAt,
    getCurrentPosition,
  } = useBackgroundLocation(
    rider?.id ?? '',
    trackingActive,
    handleLocationError,
    rider?.token ?? ''
  );

  // Best-effort push registration — rings the phone when the app/tab is closed.
  usePushRegistration(Boolean(rider));

  // ─── Session hydration (httpOnly cookie via getRiderSession) ───────────────
  useEffect(() => {
    let cancelled = false;

    (async () => {
      // The native splash must not wait for the session round trip.
      void hideRiderSplash();

      const result = await getRiderSession();
      if (cancelled) return;
      if (!result.success || !result.rider || !result.token) {
        clearDashCache();
        router.push('/rider/login');
        return;
      }

      // S2-11: the cache is keyed by the rider's active tenant. The tenant is
      // only known after the session resolves, so the previous tenant's stats
      // can never seed this dashboard. activeOrders are intentionally NOT
      // cached/hydrated — they carry actionable order_status that must only
      // ever come from a fresh server read.
      const tenantId = result.rider.restaurantId ?? null;
      const cached = readDashCache(tenantId);
      if (cached && cached.rider.id === result.rider.id) {
        setStats(cached.stats as RiderStats);
      }

      setRider({
        id: result.rider.id,
        name: result.rider.name,
        phone: result.rider.phone,
        token: result.token,
        restaurantId: tenantId,
      });

      hydrateOnline(result.rider.is_online === true);
    })();

    return () => { cancelled = true; };
    // Mount-only session hydration: setIsOnline identity must not re-trigger it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  // ─── Token refresh ─────────────────────────────────────────────────────────
  const tryRefreshToken = useCallback(async (currentRider: RiderSession): Promise<RiderSession> => {
    try {
      const result = await refreshRiderSessionToken(currentRider.token);
      if (result.success && result.token) {
        // In-memory only — the httpOnly cookie stays authoritative server-side.
        const updated = { ...currentRider, token: result.token };
        setRider(updated);
        return updated;
      }
    } catch {
      // Non-fatal — keep using existing token
    }
    return currentRider;
  }, []);

  // ─── Auth-expired redirect ─────────────────────────────────────────────────
  const handleAuthExpired = useCallback(() => {
    logger.warn('[RiderDashboard] Session expired — redirecting to login');
    setSessionError('Your session has expired. Please log in again.');
    try {
      localStorage.removeItem('rider_isOnline');
    } catch { /* ignore */ }
    setTimeout(() => router.push('/rider/login'), 1500);
  }, [router]);

  // ─── Data refresh ─────────────────────────────────────────────────────────
  const refreshData = useCallback(async (options?: { force?: boolean }) => {
    const currentRider = riderRef.current;
    if (!currentRider?.token || isLoggingOutRef.current) return;

    const force = options?.force === true;
    if (!force && (pollInFlightRef.current || activeControllerRef.current !== null)) {
      return;
    }

    if (force) {
      nextPollAtRef.current = 0;
    }

    const previousController = activeControllerRef.current;
    const controller = new AbortController();
    activeControllerRef.current = controller;
    pollInFlightRef.current = true;
    if (previousController) {
      previousController.abort();
    }

    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, DASHBOARD_REQUEST_TIMEOUT_MS);

    const recordTransientFailure = () => {
      consecutiveFailuresRef.current += 1;
      const delayMs = Math.min(
        DASHBOARD_POLL_INTERVAL_MS * 2 ** consecutiveFailuresRef.current,
        DASHBOARD_MAX_BACKOFF_MS,
      );
      nextPollAtRef.current = Date.now() + delayMs;
    };

    try {
      const response = await fetch(
        `/api/rider/dashboard?riderId=${encodeURIComponent(currentRider.id)}`,
        {
          headers: { Authorization: `Bearer ${currentRider.token}` },
          cache: 'no-store',
          signal: controller.signal,
        },
      );
      if (
        !isMountedRef.current ||
        isLoggingOutRef.current ||
        !riderRef.current ||
        activeControllerRef.current !== controller
      ) {
        return;
      }

      if (response.status === 401) {
        authExpiryStreak.current += 1;
        logger.warn(`[RiderDashboard] authExpired (${authExpiryStreak.current}/3)`);
        if (authExpiryStreak.current >= 3) {
          handleAuthExpired();
        }
        return;
      }

      if (!response.ok) {
        recordTransientFailure();
        logger.warn(`[RiderDashboard] refreshData HTTP ${response.status} (keeping existing state)`);
        return;
      }

      const res = (await response.json()) as DashboardApiResponse;
      if (
        !isMountedRef.current ||
        isLoggingOutRef.current ||
        !riderRef.current ||
        activeControllerRef.current !== controller
      ) {
        return;
      }

      // Detect auth expiry from combined response. Only a run of
      // consecutive *definitive* expiries (epoch bump / deactivation) logs the
      // rider out — a single result, or a thrown network error below, does not.
      if (res.authExpired) {
        authExpiryStreak.current += 1;
        logger.warn(`[RiderDashboard] authExpired (${authExpiryStreak.current}/3)`);
        if (authExpiryStreak.current >= 3) {
          handleAuthExpired();
        }
        return;
      }

      if (!res.success) {
        recordTransientFailure();
        return;
      }

      authExpiryStreak.current = 0;
      consecutiveFailuresRef.current = 0;
      nextPollAtRef.current = 0;

      if (res.stats !== undefined) setStats(res.stats as RiderStats);
      if (res.activeOrders !== undefined) {
        setActiveOrders(res.activeOrders as unknown as ActiveOrder[]);
      }
      if (res.pendingReturns !== undefined) setPendingReturns(res.pendingReturns);
      if (res.serverNow !== undefined) setServerNow(res.serverNow);
      if (res.penaltyNotice !== undefined) setPenaltyNotice(res.penaltyNotice);

      if (!isLoggingOutRef.current && currentRider.restaurantId) {
        writeDashCache(currentRider.restaurantId, {
          rider: { id: currentRider.id, name: currentRider.name, phone: currentRider.phone },
          stats: res.stats ?? null,
        });
      }
    } catch (err) {
      if (
        !isMountedRef.current ||
        isLoggingOutRef.current ||
        !riderRef.current ||
        activeControllerRef.current !== controller
      ) {
        return;
      }
      if (controller.signal.aborted && !timedOut) {
        return;
      }
      // Transient/network/timeout failure — do NOT count toward logout; back off poll.
      recordTransientFailure();
      logger.error('[RiderDashboard] refreshData transient error (not logging out):', err);
    } finally {
      clearTimeout(timeoutId);
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
        pollInFlightRef.current = false;
      }
    }
  }, [handleAuthExpired]);

  const historyFetchedAtRef = useRef(0);
  const historyOrdersRef = useRef<RiderHistoryRow[]>([]);
  const historyErrorRef = useRef<string | null>(null);
  useEffect(() => {
    historyOrdersRef.current = historyOrders;
  }, [historyOrders]);
  useEffect(() => {
    historyErrorRef.current = historyError;
  }, [historyError]);

  const fetchHistory = useCallback(async (force = false) => {
    const current = riderRef.current;
    if (!current?.token || isLoggingOutRef.current) return;
    if (!force && historyInFlightRef.current) return;
    if (!force && Date.now() - historyFetchedAtRef.current < HISTORY_TTL_MS) return;

    const previousController = historyControllerRef.current;
    const controller = new AbortController();
    historyControllerRef.current = controller;
    historyInFlightRef.current = true;
    if (previousController) {
      previousController.abort();
    }

    const isStale = () =>
      !isMountedRef.current ||
      isLoggingOutRef.current ||
      !riderRef.current ||
      historyControllerRef.current !== controller;

    historyErrorRef.current = null;
    setHistoryError(null);
    // Cold loads show the skeleton; refetches keep the previous list on screen.
    setHistoryLoading(historyOrdersRef.current.length === 0);

    try {
      const { response, res } = await withAbortTimeout(
        async (signal) => {
          const resp = await fetch(
            `/api/rider/history?riderId=${encodeURIComponent(current.id)}`,
            {
              headers: { Authorization: `Bearer ${current.token}` },
              cache: 'no-store',
              signal,
            },
          );
          let json: {
            success: boolean;
            data?: RiderHistoryRow[];
            error?: string;
          } | null = null;
          if (resp.ok) {
            json = (await resp.json()) as {
              success: boolean;
              data?: RiderHistoryRow[];
              error?: string;
            };
          }
          return { response: resp, res: json };
        },
        HISTORY_REQUEST_TIMEOUT_MS,
        'rider 24h history',
        controller.signal,
      );
      if (isStale()) return;

      if (response.status === 401) {
        const msg = 'Session expired. Please refresh or log in again.';
        historyErrorRef.current = msg;
        setHistoryError(msg);
        return;
      }

      if (!response.ok) {
        const msg = 'Could not load trip history. Please try again.';
        historyErrorRef.current = msg;
        setHistoryError(msg);
        return;
      }

      if (!res?.success) {
        const msg = res?.error || 'Could not load trip history. Please try again.';
        historyErrorRef.current = msg;
        setHistoryError(msg);
        return;
      }

      historyFetchedAtRef.current = Date.now();
      setHistoryOrders(res.data || []);
      historyErrorRef.current = null;
      setHistoryError(null);
    } catch (err) {
      if (isStale()) return;
      if (controller.signal.aborted) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      const msg = err instanceof TimeoutError
        ? 'History request timed out. Please try again.'
        : 'Could not load trip history. Please try again.';
      historyErrorRef.current = msg;
      setHistoryError(msg);
    } finally {
      if (historyControllerRef.current === controller) {
        historyControllerRef.current = null;
        historyInFlightRef.current = false;
        if (isMountedRef.current) {
          setHistoryLoading(false);
        }
      }
    }
  }, []);

  // If the rider tapped History while cached placeholder (token === '') was
  // still hydrating, trigger the history read as soon as the token arrives.
  useEffect(() => {
    if (
      activeTab === 'history' &&
      rider?.token &&
      historyFetchedAtRef.current === 0 &&
      !historyInFlightRef.current &&
      !historyErrorRef.current
    ) {
      void fetchHistory();
    }
  }, [activeTab, rider?.token, fetchHistory]);
  // Run refresh when rider loads (deduped so token refresh does not re-trigger it)
  const initialRefreshRiderIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!rider?.id || !rider?.token) return;
    if (initialRefreshRiderIdRef.current === rider.id) return;
    initialRefreshRiderIdRef.current = rider.id;
    refreshData();
  }, [rider?.id, rider?.token, refreshData]);

  // Silently refresh the JWT on mount and periodically (24h) so the sliding
  // cookie never lapses for a rider who keeps the app open. Keyed on rider id
  // ONLY — tryRefreshToken replaces the token in state, so including rider.token
  // here re-runs this effect on every refresh and mints a new JWT in an endless
  // loop (each pass churned the background-location hook → stop/start the
  // foreground service → crash when backgrounded).
  useEffect(() => {
    if (!rider?.id || !rider?.token) return;
    const refresh = () => {
      const current = riderRef.current;
      if (current) tryRefreshToken(current).catch(() => {});
    };
    refresh();
    const interval = setInterval(refresh, 24 * 60 * 60 * 1000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rider?.id, tryRefreshToken]);

  // Keep a stable ref to refreshData to prevent subscription recreation loops
  const refreshDataRef = useRef(refreshData);
  useEffect(() => {
    refreshDataRef.current = refreshData;
  }, [refreshData]);

  // ─── Polling (Realtime on orders is anon-blocked; polling only BUG-021) ──────
  useEffect(() => {
    if (!rider?.id || !rider?.token) return;
    const pollInterval = setInterval(() => {
      if (
        document.visibilityState === 'hidden' ||
        pollInFlightRef.current ||
        Date.now() < nextPollAtRef.current
      ) {
        return;
      }
      void refreshDataRef.current();
    }, DASHBOARD_POLL_INTERVAL_MS);
    return () => clearInterval(pollInterval);
  }, [rider?.id, rider?.token]);

  // ─── App resume handler (BUG-02: background/foreground cycle) ─────────────
  useEffect(() => {
    if (!rider?.id || !rider?.token) return;

    const onVisibilityChange = async () => {
      if (document.visibilityState !== 'visible') return;
      logger.log('[RiderDashboard] App resumed — syncing data and online state');

      // Re-fetch latest orders (channel may have missed events while backgrounded)
      void refreshDataRef.current({ force: true });

      const currentRider = riderRef.current;
      if (!currentRider) return;
      const session = await getRiderSession();
      if (session.success && session.rider) {
        hydrateOnline(session.rider.is_online === true);
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [rider?.id, rider?.token, hydrateOnline]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      if (activeTab === 'history') {
        await Promise.all([refreshData({ force: true }), fetchHistory(true)]);
      } else {
        await refreshData({ force: true });
      }
    } finally { setRefreshing(false); }
  };

  const handleLogout = async () => {
    isLoggingOutRef.current = true;
    activeControllerRef.current?.abort();
    activeControllerRef.current = null;
    pollInFlightRef.current = false;
    historyControllerRef.current?.abort();
    historyControllerRef.current = null;
    historyInFlightRef.current = false;
    try {
      localStorage.removeItem('rider_isOnline');
      clearDashCache();
    } catch { /* ignore */ }
    try { await LocationSync.stopTracking(); } catch { /* not on native */ }
    const current = riderRef.current;
    riderRef.current = null;
    initialRefreshRiderIdRef.current = null;
    try {
      if (current) await setRiderOnline(current.token, current.id, false);
    } catch { /* ignore */ }
    // BUG-011 (d): server-side invalidation — bump the token epoch AND clear
    // the httpOnly cookie, so outstanding JWTs stop verifying immediately.
    if (current) await logoutRider(current.id);
    router.push('/rider/login');
  };

  const handleStartRiding = async (orderId: string) => {
    if (!rider) return;
    setActionLoading(true);
    try {
      const lat = lastLat ?? undefined;
      const lng = lastLng ?? undefined;
      const result = await startRiding(rider.token, orderId, rider.id, lat, lng);
      if (result.success) {
        try { await refreshData({ force: true }); } catch (e) {
          logger.error('[RiderDashboard] refreshData after startRiding failed:', e);
        }
      } else {
        push(result.error || 'Failed to start riding', 'error');
      }
    } catch (err) {
      logger.error('[RiderDashboard] handleStartRiding error:', err);
      push('A network error occurred. Please try again.', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const handleDelivered = async (
    orderId: string,
    deliveryCode?: string,
  ): Promise<{ success: boolean; error?: string }> => {
    if (!rider) return { success: false, error: 'No active session' };
    setActionLoading(true);
    try {
      // Best-effort fresh fix so the server's 0.2 km gate judges the CURRENT
      // position, not the last background write. Server stays fail-closed.
      // S2 (issue #7): when the background uploader's fix is already fresh, the
      // acquisition + upload round trips are skipped — the server is judging
      // that same position, so re-sending it buys nothing.
      const fixIsFresh =
        lastFixAt != null && Date.now() - lastFixAt < DELIVER_GPS_FRESHNESS_MS;
      if (!fixIsFresh) {
        try {
          const coords = await getCurrentPosition();
          try {
            const res = await updateLocation(rider.token, rider.id, coords.latitude, coords.longitude);
            if (!res.success) {
              logger.warn('[RiderDashboard] Deliver-tap GPS upload rejected; using last stored fix:', res.error);
            }
          } catch (uploadErr) {
            logger.warn('[RiderDashboard] Deliver-tap GPS upload failed; using last stored fix:', uploadErr);
          }
        } catch (gpsErr) {
          logger.warn('[RiderDashboard] Deliver-tap GPS refresh failed; using last known fix:', gpsErr);
        }
      }
      const result = await markOrderAsDeliveredRider(rider.token, orderId, rider.id, deliveryCode);
      // S2 (issue #7): the spinner covers only acquisition + upload + delivery
      // write. The stats refresh runs afterward in the background so the tap
      // returns (and the confirmation modal closes) immediately.
      if (result.success) {
        void refreshData({ force: true });
      }
      return result;
    } catch (err) {
      logger.error('[RiderDashboard] handleDelivered error:', err);
      return { success: false, error: 'A network error occurred. Please try again.' };
    } finally {
      setActionLoading(false);
    }
  };

  const handleAcceptBroadcast = async () => {
    await refreshData({ force: true });
  };

  const handleReturnVerified = useCallback(() => {
    void refreshData({ force: true });
  }, [refreshData]);

  const handlePickupVerified = useCallback(() => {
    void refreshData({ force: true });
  }, [refreshData]);

  const toggleOnline = useCallback(async () => {
    if (!rider) return;
    const goingOnline = !isOnline;
    if (goingOnline) {
      try {
        await getCurrentPosition();
      } catch {
        setGeoError('Location unavailable. Going online without tracking.');
      }
    }
    setIsOnline(goingOnline);
  }, [rider, isOnline, setIsOnline, getCurrentPosition, setGeoError]);

  // Session error overlay
  if (sessionError) {
    return (
      <div className="min-h-screen bg-[#1C1C1C] flex items-center justify-center p-6">
        <div className="bg-[#252525] border border-[#E23744]/30 rounded-2xl p-8 max-w-sm w-full text-center">
          <p className="text-[#E23744] font-semibold text-sm mb-2">Session Expired</p>
          <p className="text-[#9C9C9C] text-xs">{sessionError}</p>
          <div className="mt-4 w-6 h-6 border-2 border-[#E23744]/30 border-t-[#E23744] rounded-full animate-spin mx-auto" />
        </div>
      </div>
    );
  }

  if (!rider) {
    return (
      <div className="min-h-screen bg-[#1C1C1C] text-white p-6 pb-24 flex flex-col items-center justify-center">
        <div className="w-6 h-6 border-2 border-[#E23744]/30 border-t-[#E23744] rounded-full animate-spin" />
        <p className="mt-4 text-[#9C9C9C] text-xs">Loading your dashboard…</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#1C1C1C] text-white p-6 pb-24">
      {/* Header */}
      <header className="flex items-center justify-between mb-8">
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight">Hi, {rider.name}</h1>
          <p className="text-[#9C9C9C] text-xs font-medium tracking-wide mt-1">
            {isOnline ? '● Online & Ready' : '○ Currently Offline'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            className="p-3 bg-[#252525] border border-[#363636] rounded-xl text-[#9C9C9C] hover:text-white transition-colors disabled:opacity-50"
            title="Refresh"
          >
            <RefreshCw size={20} className={refreshing ? 'animate-spin' : ''} />
          </button>
          <button
            onClick={handleLogout}
            aria-label="Logout"
            className="p-3 bg-[#252525] border border-[#363636] rounded-xl text-[#9C9C9C] hover:text-white transition-colors"
          >
            <LogOut size={20} />
          </button>
        </div>
      </header>

      {penaltyNotice && penaltyNotice.total > 0 && !penaltyDismissed && (
        <div
          data-testid="penalty-banner"
          role="alert"
          className="mb-6 bg-[#252525] border border-[#E23744]/40 border-l-4 border-l-[#E23744] rounded-2xl p-4 flex items-start gap-3"
        >
          <AlertCircle size={20} className="text-[#E23744] shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-white">
              Penalty this week: ₹{penaltyNotice.total}
            </p>
            <p className="text-xs text-[#9C9C9C] font-medium mt-1">
              Deducted from your payout —{' '}
              <button
                type="button"
                onClick={() => setActiveTab('earnings')}
                className="text-[#3AB757] underline font-bold"
              >
                see the Earnings tab
              </button>
              .
            </p>
          </div>
          <button
            type="button"
            aria-label="Dismiss penalty notice"
            onClick={() => setPenaltyDismissed(true)}
            className="p-1 text-[#9C9C9C] hover:text-white transition-colors"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Tab Content */}
      {activeTab === 'terminal' ? (
        <TerminalView
          riderId={rider.id}
          sessionToken={rider.token}
          isOnline={isOnline}
          geoError={geoError}
          stats={stats}
          activeOrders={activeOrders}
          riderPos={lastLat != null && lastLng != null ? { lat: lastLat, lng: lastLng } : null}
          actionLoading={actionLoading}
          onToggleOnline={toggleOnline}
          onStartRiding={handleStartRiding}
          onDelivered={handleDelivered}
          onAcceptBroadcast={handleAcceptBroadcast}
          pendingReturns={pendingReturns}
          serverNow={serverNow}
          restoLat={restoCoords.lat}
          restoLng={restoCoords.lng}
          onReturnVerified={handleReturnVerified}
          onPickupVerified={handlePickupVerified}
          onPickupIssueReported={handlePickupVerified}
        />
      ) : activeTab === 'earnings' ? (
        <EarningsView
          riderId={rider.id}
          sessionToken={rider.token}
          todayEarnings={stats?.todayEarnings ?? 0}
          todayDeliveries={stats?.todayDeliveries ?? 0}
          todayDistanceKm={stats?.todayDistanceKm ?? 0}
        />
      ) : (
        <HistoryView
          orders={historyOrders}
          loading={historyLoading || (!rider.token && historyOrders.length === 0 && !historyError)}
          error={historyError}
          onRetry={() => void fetchHistory(true)}
        />
      )}

      {/* Bottom Tab Bar */}
      <div className="fixed bottom-0 left-0 right-0 bg-[#1C1C1C] border-t border-[#363636] z-40">
        <div className="flex max-w-lg mx-auto">
          <button
            onClick={() => setActiveTab('terminal')}
            className={`flex-1 py-4 flex flex-col items-center gap-1 transition-colors ${activeTab === 'terminal' ? 'text-[#E23744]' : 'text-[#696969]'
              }`}
          >
            <Bike size={20} />
            <span className="text-xs font-medium tracking-wide normal-case">Terminal</span>
          </button>
          <button
            onClick={() => {
              setActiveTab('history');
              fetchHistory();
            }}
            className={`flex-1 py-4 flex flex-col items-center gap-1 transition-colors ${activeTab === 'history' ? 'text-[#E23744]' : 'text-[#696969]'
              }`}
          >
            <Clock size={20} />
            <span className="text-xs font-medium tracking-wide normal-case">History</span>
          </button>
          <button
            onClick={() => setActiveTab('earnings')}
            className={`flex-1 py-4 flex flex-col items-center gap-1 transition-colors ${activeTab === 'earnings' ? 'text-[#E23744]' : 'text-[#696969]'
              }`}
          >
            <BarChart3 size={20} />
            <span className="text-xs font-medium tracking-wide normal-case">Earnings</span>
          </button>
        </div>
      </div>
    </div>
  );
}