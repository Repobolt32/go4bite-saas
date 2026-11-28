'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  getRiderDashboardData,
  startRiding,
  markArrivedAtRestaurant,
  markOrderAsDeliveredRider,
  updateLocation,
  setRiderOnline,
  getRider24HHistory,
  logoutRider,
  refreshRiderSessionToken,
  getRiderSession,
} from '@/app/actions/riderActions';
import { redeemRiderJoinCode } from '@/app/actions/riderManagementActions';
import TerminalView from '@/components/rider/TerminalView';
import { getRestoCoordinates } from '@/lib/validation';
import { logger } from '@/lib/logger';
import EarningsView from '@/components/rider/EarningsView';
import HistoryView from '@/components/rider/HistoryView';
import { Bike, BarChart3, LogOut, RefreshCw, Clock } from 'lucide-react';
import { useBackgroundLocation, LocationSync } from '@/hooks/useBackgroundLocation';
import { usePushRegistration } from '@/hooks/usePushRegistration';
import { useRiderOnlineSync } from '@/components/rider/useRiderOnlineSync';
import { useToast } from '@/components/ui/ToastProvider';
import { readDashCache, writeDashCache, clearDashCache } from '@/lib/riderDashCache';

interface RiderSession {
  id: string;
  name: string;
  phone: string;
  token: string;
  /** Active membership tenant; null for an identity-only session. */
  restaurantId?: string | null;
  /** Tenant resolved from the URL path, if any. */
  pathTenantId?: string | null;
}

function hasTenantMismatch(rider: RiderSession): boolean {
  return Boolean(
    rider.restaurantId &&
    rider.pathTenantId &&
    rider.restaurantId !== rider.pathTenantId
  );
}

function joinCodeErrorMessage(error?: string): string {
  if (!error) return 'Could not join this restaurant';
  if (/no tenant in request path|unknown restaurant|restaurant unavailable/i.test(error)) {
    return "Open this restaurant's rider link and enter the code there.";
  }
  return error;
}

interface RiderStats {
  totalDeliveries: number;
  totalEarnings: number;
  todayDeliveries: number;
  todayEarnings: number;
  todayDistanceKm: number;
}

interface ActiveOrder {
  id: string;
  friendly_id: string | null;
  order_status: string | null;
  customer_name: string;
  delivery_address: string;
  distance_km: number | null;
  rider_earning: number | null;
  lat: number | null;
  lng: number | null;
  manual_dispatch: boolean | null;
  batch_id: string | null;
  batch_index: number | null;
  rider_accepted_at?: string | null;
}

interface HistoryOrder {
  id: string;
  friendly_id: string | null;
  customer_name: string;
  delivery_address: string;
  distance_km: number | null;
  rider_earning: number | null;
  delivered_at: string | null;
}

// BUG-011 (c): the rider session JWT lives ONLY in an httpOnly cookie (set by
// loginRider). No session helper writes to localStorage anymore — the token is
// held in React state only and rehydrated server-side via getRiderSession().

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
  const [pendingReturns, setPendingReturns] = useState<{ returnId: string; orderId: string; createdAt: string | null }[]>([]);
  const [stats, setStats] = useState<RiderStats | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'terminal' | 'earnings' | 'history'>('terminal');
  const [historyOrders, setHistoryOrders] = useState<HistoryOrder[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinLoading, setJoinLoading] = useState(false);
  const router = useRouter();
  const { push } = useToast();

  // Ref to latest rider so async callbacks always see current state without re-subscribing
  const riderRef = useRef<RiderSession | null>(null);
  useEffect(() => {
    riderRef.current = rider;
  }, [rider]);

  // Consecutive *definitive* auth-expiry results. Transient/network failures
  // never increment this — a single hiccup must not log the rider out.
  const authExpiryStreak = useRef(0);
  const isLoggingOutRef = useRef(false);

  // ─── Online state sync (F13: optimistic + rollback) ───────────────────────
  // Identity-only sessions (no membership) must not write online state: tenant
  // actions reject them. `undefined` is legacy/cached state and stays allowed.
  const membershipReady = rider !== null && rider.restaurantId !== null && !hasTenantMismatch(rider);
  const { isOnline, setIsOnline } = useRiderOnlineSync(
    rider && membershipReady ? { token: rider.token, id: rider.id } : null,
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
    getCurrentPosition,
  } = useBackgroundLocation(
    rider?.id ?? '',
    trackingActive,
    handleLocationError,
    rider?.token ?? ''
  );

  // Best-effort push registration — rings the phone when the app/tab is closed.
  // Tenant push registration requires a membership, so identity-only sessions skip it.
  usePushRegistration(membershipReady);

  // ─── Session hydration (httpOnly cookie via getRiderSession) ───────────────
  useEffect(() => {
    let cancelled = false;

    (async () => {
      const cached = readDashCache();
      if (cached) {
        setRider({ id: cached.rider.id, name: cached.rider.name, phone: cached.rider.phone, token: '' });
        setStats(cached.stats as RiderStats);
        // activeOrders are intentionally NOT cached/hydrated — they carry
        // actionable order_status (e.g. an already-delivered stop) that must
        // only ever come from a fresh server read. See stale-order regression.
      }

      const result = await getRiderSession();
      if (cancelled) return;
      if (!result.success || !result.rider || !result.token) {
        clearDashCache();
        router.push('/rider/login');
        return;
      }
      setRider({
        id: result.rider.id,
        name: result.rider.name,
        phone: result.rider.phone,
        token: result.token,
        restaurantId: result.restaurantId,
        pathTenantId: result.pathTenantId,
      });

      const savedOnline = localStorage.getItem('rider_isOnline') === 'true';
      setIsOnline(savedOnline);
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
  const refreshData = useCallback(async () => {
    const currentRider = riderRef.current;
    if (!currentRider?.token || isLoggingOutRef.current) return;
    // Identity-only / foreign-path sessions have no tenant to read.
    if (currentRider.restaurantId === null || hasTenantMismatch(currentRider)) return;

    try {
      const res = await getRiderDashboardData(currentRider.token, currentRider.id);
      if (isLoggingOutRef.current || !riderRef.current) return;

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
      authExpiryStreak.current = 0;

      if (res.stats) setStats(res.stats as RiderStats);
      setActiveOrders((res.activeOrders as unknown as ActiveOrder[]) || []);
      setPendingReturns(res.pendingReturns ?? []);

      if (!isLoggingOutRef.current) {
        writeDashCache({
          rider: { id: currentRider.id, name: currentRider.name, phone: currentRider.phone },
          stats: res.stats ?? null,
        });
      }
    } catch (err) {
      // Transient/network failure — do NOT count toward logout; retry next poll.
      logger.error('[RiderDashboard] refreshData transient error (not logging out):', err);
    }
  }, [handleAuthExpired]);

  const HISTORY_TTL_MS = 30_000;
  const historyFetchedAtRef = useRef(0);
  const fetchHistory = useCallback(async (force = false) => {
    const current = riderRef.current;
    if (!current?.token) return;
    if (!force && Date.now() - historyFetchedAtRef.current < HISTORY_TTL_MS) return;
    historyFetchedAtRef.current = Date.now();
    setHistoryLoading(true);
    try {
      const res = await getRider24HHistory(current.token, current.id);
      if (res?.success) setHistoryOrders(res.data || []);
    } catch { /* transient — keep last list */ }
    finally { setHistoryLoading(false); }
  }, []);

  // Run refresh when rider loads (deduped so token refresh does not re-trigger it)
  const initialRefreshRiderIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!rider?.id || !rider?.token || !membershipReady) return;
    if (initialRefreshRiderIdRef.current === rider.id) return;
    initialRefreshRiderIdRef.current = rider.id;
    refreshData();
  }, [rider?.id, rider?.token, membershipReady, refreshData]);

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
    if (!rider?.id || !rider?.token || !membershipReady) return;
    const pollInterval = setInterval(() => {
      refreshDataRef.current();
    }, 10000);
    return () => clearInterval(pollInterval);
  }, [rider?.id, rider?.token, membershipReady]);

  // ─── App resume handler (BUG-02: background/foreground cycle) ─────────────
  useEffect(() => {
    if (!rider?.id || !rider?.token || !membershipReady) return;

    const onVisibilityChange = async () => {
      if (document.visibilityState !== 'visible') return;
      logger.log('[RiderDashboard] App resumed — syncing data and online state');

      // Re-fetch latest orders (channel may have missed events while backgrounded)
      refreshDataRef.current();

      const currentRider = riderRef.current;
      if (!currentRider) return;
      const savedOnline = localStorage.getItem('rider_isOnline') === 'true';
      setRiderOnline(currentRider.token, currentRider.id, savedOnline).then((res) => {
        if (!res.success) logger.warn('[RiderDashboard] Failed to re-sync online state on resume:', res.error);
      }).catch((err) => {
        logger.warn('[RiderDashboard] Failed to re-sync online state on resume:', err);
      });
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [rider?.id, rider?.token, membershipReady]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshData();
      if (activeTab === 'history') await fetchHistory(true);
    } finally { setRefreshing(false); }
  };

  const handleLogout = async () => {
    isLoggingOutRef.current = true;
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

  const handleRedeemJoinCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinError(null);

    const code = joinCodeInput.trim();
    if (!/^\d{6}$/.test(code)) {
      setJoinError('Enter the six-digit code');
      return;
    }

    setJoinLoading(true);
    try {
      const result = await redeemRiderJoinCode(code);
      if (!result.success) {
        setJoinError(joinCodeErrorMessage(result.error));
        return;
      }

      const newToken = result.token;
      const newRestaurantId = result.restaurantId;
      if (!newToken || !newRestaurantId) {
        setJoinError('Could not join this restaurant');
        return;
      }

      // The action re-minted the JWT and wrote the httpOnly cookie; mirror it in
      // memory and reload so the dashboard hydrates with the new membership.
      setRider((prev) =>
        prev
          ? { ...prev, token: newToken, restaurantId: newRestaurantId, pathTenantId: newRestaurantId }
          : prev
      );
      window.location.reload();
    } catch (err) {
      logger.error('[RiderDashboard] join code redeem failed:', err);
      setJoinError(
        err instanceof Error
          ? err.message
          : 'A connection or server error occurred. Please try again.'
      );
    } finally {
      setJoinLoading(false);
    }
  };

  const handleStartRiding = async (orderId: string) => {
    if (!rider) return;
    setActionLoading(true);
    try {
      const lat = lastLat ?? undefined;
      const lng = lastLng ?? undefined;
      const result = await startRiding(rider.token, orderId, rider.id, lat, lng);
      if (result.success) {
        try { await refreshData(); } catch (e) {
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

  const handleArrived = async (orderId: string) => {
    if (!rider) return;
    setActionLoading(true);
    try {
      const result = await markArrivedAtRestaurant(rider.token, orderId, rider.id);
      if (result.success) {
        try { await refreshData(); } catch (e) {
          logger.error('[RiderDashboard] refreshData after markArrived failed:', e);
        }
      } else {
        push(result.error || 'Failed to mark arrival', 'error');
      }
    } catch (err) {
      logger.error('[RiderDashboard] handleArrived error:', err);
      push('A network error occurred. Please try again.', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const handleDelivered = async (orderId: string): Promise<{ success: boolean; error?: string }> => {
    if (!rider) return { success: false, error: 'No active session' };
    setActionLoading(true);
    try {
      // Best-effort fresh fix so the server's 0.2 km gate judges the CURRENT
      // position, not the last background write. Server stays fail-closed.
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
      const result = await markOrderAsDeliveredRider(rider.token, orderId, rider.id);
      if (result.success) {
        try { await refreshData(); } catch (e) {
          logger.error('[RiderDashboard] refreshData after delivery failed (delivery succeeded):', e);
        }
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
    await refreshData();
  };

  const handleReturnVerified = useCallback(() => {
    refreshData();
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

  // ─── Membership gate ───────────────────────────────────────────────────────
  // An identity-only session (restaurantId null) must redeem a join code before
  // it can work. A rider active with another restaurant sees disconnect-first
  // guidance: redeeming this path tenant would need a disconnect there first.
  if (rider.restaurantId === null || hasTenantMismatch(rider)) {
    const mismatch = hasTenantMismatch(rider);

    return (
      <div className="min-h-screen bg-[#1C1C1C] text-white p-6 pb-24">
        <header className="flex items-center justify-between mb-8">
          <div>
            <h1 className="font-heading text-2xl font-bold tracking-tight">Hi, {rider.name}</h1>
            <p className="text-[#9C9C9C] text-xs font-medium tracking-wide mt-1">Membership required</p>
          </div>
          <button
            onClick={handleLogout}
            aria-label="Logout"
            className="p-3 bg-[#252525] border border-[#363636] rounded-xl text-[#9C9C9C] hover:text-white transition-colors"
          >
            <LogOut size={20} />
          </button>
        </header>

        <div className="max-w-md mx-auto bg-[#252525] border border-[#363636] rounded-2xl p-6">
          {mismatch ? (
            <>
              <h2 className="font-heading text-xl font-bold tracking-tight">Active with another restaurant</h2>
              <p className="text-[#9C9C9C] text-sm mt-3 leading-relaxed">
                Your rider account is linked to a different restaurant. Ask that restaurant to disconnect you,
                then open this restaurant&apos;s rider link again and enter its join code.
              </p>
            </>
          ) : rider.pathTenantId ? (
            <>
              <h2 className="font-heading text-xl font-bold tracking-tight">Join this restaurant</h2>
              <p className="text-[#9C9C9C] text-sm mt-3 leading-relaxed">
                Enter the six-digit join code from the restaurant owner. Codes expire after 10 minutes.
              </p>

              {joinError && (
                <div
                  role="status"
                  aria-live="polite"
                  className="mt-5 p-4 bg-[#E23744]/10 border border-[#E23744]/20 rounded-xl text-[#E23744] text-xs font-medium"
                >
                  {joinError}
                </div>
              )}

              <form onSubmit={handleRedeemJoinCode} className="mt-6 space-y-4">
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  aria-label="Six-digit join code"
                  value={joinCodeInput}
                  onChange={(e) => setJoinCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  disabled={joinLoading}
                  className="w-full px-4 py-3.5 bg-[#2C2C2C] border border-[#363636] rounded-xl text-white text-center text-2xl font-mono tracking-[0.4em] outline-none focus:ring-1 focus:ring-[#E23744]/50 transition-all placeholder:text-[#696969] disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={joinLoading}
                  className="w-full py-4 bg-[#E23744] hover:bg-[#CB202D] text-white rounded-xl font-semibold uppercase tracking-wider text-xs hover:scale-[1.02] active:scale-[0.98] transition-all shadow-xl shadow-[#E23744]/10 disabled:opacity-50"
                >
                  {joinLoading ? 'Joining...' : 'Join Restaurant'}
                </button>
              </form>
            </>
          ) : (
            <>
              <h2 className="font-heading text-xl font-bold tracking-tight">Open your restaurant&apos;s rider link</h2>
              <p className="text-[#9C9C9C] text-sm mt-3 leading-relaxed">
                This page is not linked to a restaurant. Open the rider link your restaurant shared with you,
                then enter the six-digit join code there.
              </p>
            </>
          )}
        </div>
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
          onArrived={handleArrived}
          onDelivered={handleDelivered}
          onAcceptBroadcast={handleAcceptBroadcast}
          pendingReturns={pendingReturns}
          restoLat={restoCoords.lat}
          restoLng={restoCoords.lng}
          onReturnVerified={handleReturnVerified}
        />
      ) : activeTab === 'earnings' ? (
        <EarningsView
          riderId={rider.id}
          todayEarnings={stats?.todayEarnings ?? 0}
          todayDeliveries={stats?.todayDeliveries ?? 0}
          todayDistanceKm={stats?.todayDistanceKm ?? 0}
        />
      ) : (
        <HistoryView
          orders={historyOrders}
          loading={historyLoading}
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