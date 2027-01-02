import { useEffect, useRef, useState } from 'react';
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { updateLocation } from '@/app/actions/riderActions';
import { haversineKm } from '@/lib/batch';

interface WindowWithCapacitor extends Window {
  Capacitor?: {
    isNativePlatform(): boolean;
  };
}

/** A single GPS fix forwarded from the native foreground service. */
interface LocationFix {
  lat: number;
  lng: number;
}

/**
 * Shape of the native `LocationSync` plugin (see
 * `LocationSyncPlugin.java`). The service captures GPS AND uploads to the
 * backend on its own thread; JS only subscribes to `locationUpdate` to keep
 * `lastLat`/`lastLng` populated for the UI.
 */
interface LocationSyncPlugin {
  startTracking(options: {
    token: string;
    url: string;
    intervalMillis?: number;
    distanceFilterMeters?: number;
    /** Same-point upload cadence while stationary (S3 heartbeat). */
    stationaryHeartbeatMillis?: number;
  }): Promise<{ started?: boolean; backgroundGranted?: boolean } | void>;
  stopTracking(): Promise<void>;
  addListener(
    eventName: 'locationUpdate',
    listenerFunc: (data: LocationFix) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'uploadError',
    listenerFunc: (data: { code?: number | string }) => void,
  ): Promise<PluginListenerHandle>;
  removeListener(
    eventName: 'locationUpdate',
    listenerFunc: (data: LocationFix) => void,
  ): Promise<void>;
  removeListener(
    eventName: 'uploadError',
    listenerFunc: (data: { code?: number | string }) => void,
  ): Promise<void>;
}

export const LocationSync = registerPlugin<LocationSyncPlugin>('LocationSync');

const MIN_MOVE_KM = 0.025;

/**
 * S3: stationary heartbeat. The native request gates fixes on distance (25 m),
 * so a parked rider uploads nothing and the customer map freezes. This
 * time-based interval keeps an unchanged position flowing (~60 s) while the
 * moving cadence keeps the 25 m gate.
 */
const STATIONARY_HEARTBEAT_MILLIS = 60000;

export function useBackgroundLocation(
  riderId: string,
  isOnline: boolean,
  onLocationError?: (message: string) => void,
  sessionToken?: string
) {
  const [geoError, setGeoError] = useState<string | null>(null);
  const [lastLat, setLastLat] = useState<number | null>(null);
  const [lastLng, setLastLng] = useState<number | null>(null);
  // Epoch ms of the latest fix (web watcher, native service, or one-shot).
  // The Deliver tap uses this as its freshness source (issue #7 / S2).
  const [lastFixAt, setLastFixAt] = useState<number | null>(null);
  const consecutiveErrorsRef = useRef(0);
  const lastUpdateRef = useRef<number>(0);
  const lastSentRef = useRef<{ lat: number; lng: number } | null>(null);

  // Latest callback/token read *inside* the tracking effect WITHOUT making them
  // effect deps. A token refresh (or a fresh onLocationError identity from the
  // online-sync hook) used to re-run the effect and fire stopTracking() against
  // a just-started foreground service, racing the OS startForeground() contract
  // and crashing the app (see LocationSyncService.onStartCommand).
  const onLocationErrorRef = useRef(onLocationError);
  const sessionTokenRef = useRef(sessionToken);
  const nativeActiveRef = useRef(false);
  const nativeParamsRef = useRef<{
    url: string;
    intervalMillis: number;
    distanceFilterMeters: number;
    stationaryHeartbeatMillis: number;
  } | null>(null);

  useEffect(() => {
    onLocationErrorRef.current = onLocationError;
  }, [onLocationError]);

  useEffect(() => {
    sessionTokenRef.current = sessionToken;
    // Push a refreshed token to an already-running native session in place. The
    // service re-applies params (startTracking → stopLocationUpdates + new token)
    // without stopping, so there is no pending-start/stop race.
    if (nativeActiveRef.current && nativeParamsRef.current && sessionToken) {
      LocationSync.startTracking({
        ...nativeParamsRef.current,
        token: sessionToken,
      }).catch(() => {});
    }
  }, [sessionToken]);

  const getCurrentPosition = async (): Promise<{ latitude: number; longitude: number }> => {
    return new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || !navigator.geolocation) {
        reject(new Error('Geolocation not supported by this browser/device.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setLastLat(pos.coords.latitude);
          setLastLng(pos.coords.longitude);
          setLastFixAt(Date.now());
          setGeoError(null);
          consecutiveErrorsRef.current = 0;
          resolve({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
          });
        },
        (err) => {
          reject(err);
        },
        { enableHighAccuracy: false, timeout: 5000, maximumAge: 60000 }
      );
    });
  };

  useEffect(() => {
    if (!isOnline || !riderId) {
      consecutiveErrorsRef.current = 0;
      return;
    }

    let isSubscribed = true;
    let cancelled = false;
    let webWatcherId: number | null = null;
    let nativeStarted = false;
    // True once the native foreground service is the active writer. The service
    // uploads on its own; the web watcher must stay off so the two never share
    // the 12/min `rider_location_<id>` budget (429s → surfaced error → offline).
    let nativeMode = false;
    let locationListener: ((data: LocationFix) => void) | null = null;
    let uploadErrorListener: ((data: { code?: number | string }) => void) | null = null;

    const removeNativeListeners = () => {
      if (locationListener) {
        LocationSync.removeListener('locationUpdate', locationListener).catch(() => {});
        locationListener = null;
      }
      if (uploadErrorListener) {
        LocationSync.removeListener('uploadError', uploadErrorListener).catch(() => {});
        uploadErrorListener = null;
      }
    };

    const startWebTracking = () => {
      if (typeof window === 'undefined' || !navigator.geolocation) {
        const errorMsg = 'Geolocation not supported by this browser.';
        setGeoError(errorMsg);
        onLocationErrorRef.current?.(errorMsg);
        return;
      }

      webWatcherId = navigator.geolocation.watchPosition(
        async (position) => {
          if (!isSubscribed) return;
          const { latitude, longitude } = position.coords;
          setLastLat(latitude);
          setLastLng(longitude);
          setLastFixAt(Date.now());
          const now = Date.now();
          if (now - lastUpdateRef.current >= 10000) {
            const movedEnough =
              !lastSentRef.current ||
              haversineKm(lastSentRef.current, { lat: latitude, lng: longitude }) >= MIN_MOVE_KM;
            if (movedEnough) {
              lastUpdateRef.current = now;
              // F12: the server resolves {success:false} on auth/throttle/DB
              // failure — inspect it instead of fire-and-forget.
              const res = await updateLocation(sessionTokenRef.current || '', riderId, latitude, longitude);
              // F12 (review): unmounted while the write was in flight — do not
              // surface a stale result against a dead subscription.
              if (!isSubscribed) return;
              if (!res.success) {
                consecutiveErrorsRef.current += 1;
                // Server rejections are specific (auth/throttle) — surface
                // immediately; the >=3 gate stays for flaky browser errors.
                const errorMsg = res.error || 'Location update rejected by server.';
                setGeoError(errorMsg);
                onLocationErrorRef.current?.(errorMsg);
                return;
              }
              lastSentRef.current = { lat: latitude, lng: longitude };
            }
          }
          setGeoError(null);
          consecutiveErrorsRef.current = 0;
        },
        (err) => {
          if (!isSubscribed) return;
          console.warn('Web geolocation watch error:', err);
          consecutiveErrorsRef.current += 1;
          if (consecutiveErrorsRef.current >= 3) {
            const errorMsg = err.message || 'Location access denied. Enable GPS to go online.';
            setGeoError(errorMsg);
            onLocationErrorRef.current?.(errorMsg);
          }
        },
        { enableHighAccuracy: true, timeout: 10000 }
      );
    };

    const onVisibilityChange = async () => {
      if (document.visibilityState !== 'visible' || !isSubscribed) return;
      // Native foreground service keeps uploading across background/lock and is
      // already the writer; restarting the web watcher here would double-post on
      // the shared rate-limit budget, and the surfaced 429 would flip the rider
      // offline, which tears down the native service. Only recover the web path.
      if (nativeMode) return;
      // Force an immediate location update on resume so rider position is
      // not stale after the screen was locked or app was backgrounded
      if (webWatcherId !== null) {
        navigator.geolocation.clearWatch(webWatcherId);
        webWatcherId = null;
      }
      // Get a fresh fix immediately before restarting the watch
      if (sessionTokenRef.current && riderId) {
        navigator.geolocation.getCurrentPosition(
          async (pos) => {
            if (!isSubscribed) return;
            const { latitude, longitude } = pos.coords;
            setLastLat(latitude);
            setLastLng(longitude);
            setLastFixAt(Date.now());
            lastUpdateRef.current = Date.now();
            const res = await updateLocation(sessionTokenRef.current || '', riderId, latitude, longitude);
            if (!isSubscribed) return;
            if (!res.success) {
              consecutiveErrorsRef.current += 1;
              const errorMsg = res.error || 'Location update rejected by server.';
              setGeoError(errorMsg);
              onLocationErrorRef.current?.(errorMsg);
              return;
            }
            lastSentRef.current = { lat: latitude, lng: longitude };
            setGeoError(null);
            consecutiveErrorsRef.current = 0;
          },
          () => { /* ignore one-shot error, watchPosition will recover */ },
          { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
        );
      }
      startWebTracking();
    };

    const startTracking = async () => {
      const isNative = typeof window !== 'undefined' &&
        !!(window as WindowWithCapacitor).Capacitor?.isNativePlatform();

      if (isNative) {
        nativeMode = true;
        try {
          // The native foreground service uploads each fix to the backend itself,
          // so this listener only mirrors the fix into state for the UI — it does
          // NOT call updateLocation. Upload failures surface through the
          // 'uploadError' event instead of staying in Logcat where the rider can
          // never see them.
          locationListener = (data: LocationFix) => {
            if (!isSubscribed) return;
            setLastLat(data.lat);
            setLastLng(data.lng);
            setLastFixAt(Date.now());
            setGeoError(null);
            consecutiveErrorsRef.current = 0;
          };
          uploadErrorListener = () => {
            if (!isSubscribed) return;
            const uploadErrorMsg = 'Location sync is failing — check your connection or log in again.';
            setGeoError(uploadErrorMsg);
            onLocationErrorRef.current?.(uploadErrorMsg);
          };
          await LocationSync.addListener('locationUpdate', locationListener);
          await LocationSync.addListener('uploadError', uploadErrorListener);
          if (!isSubscribed || cancelled) {
            removeNativeListeners();
            return;
          }

          const rawOrigin = typeof window !== 'undefined' ? window.location.origin : '';
          const isCapacitorLocal =
            !rawOrigin ||
            rawOrigin === 'null' ||
            rawOrigin.startsWith('capacitor://') ||
            rawOrigin.startsWith('ionic://') ||
            rawOrigin === 'http://localhost' ||
            (typeof window !== 'undefined' && window.location.protocol === 'file:');

          // Next.js replaces non-NEXT_PUBLIC_* env vars with an empty string in
          // client bundles, so the build must set NEXT_PUBLIC_CAPACITOR_SERVER_URL.
          // Without a usable http(s) base the service would upload every fix to an
          // unreachable capacitor:// URL and fail silently in Logcat — refuse to
          // start native tracking instead and surface the misconfiguration.
          let targetBaseUrl: string;
          if (isCapacitorLocal) {
            const configured = (process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL || '').trim();
            try {
              targetBaseUrl = configured ? new URL(configured).origin : '';
            } catch {
              targetBaseUrl = '';
            }
            if (!/^https?:\/\//.test(targetBaseUrl) && /^https?:\/\//.test(rawOrigin)) {
              targetBaseUrl = rawOrigin;
            }
          } else {
            targetBaseUrl = rawOrigin;
          }
          if (!/^https?:\/\//.test(targetBaseUrl)) {
            throw new Error('Location tracking is not configured for this app build.');
          }

          nativeParamsRef.current = {
            url: targetBaseUrl + '/api/rider/location',
            intervalMillis: 10000,
            distanceFilterMeters: 25,
            stationaryHeartbeatMillis: STATIONARY_HEARTBEAT_MILLIS,
          };
          const startResult = await LocationSync.startTracking({
            ...nativeParamsRef.current,
            token: sessionTokenRef.current || '',
          });
          if (!isSubscribed || cancelled) {
            LocationSync.stopTracking().catch(() => {});
            return;
          }
          // Android 12+ can refuse a foreground-service start from the background:
          // the plugin resolves {started:false} instead of throwing. Treating that
          // as success leaves ZERO writers (no native uploads, no web fallback).
          if (startResult && startResult.started === false) {
            throw new Error('Background tracking could not start. Keep the app open and try again.');
          }
          nativeStarted = true;
          nativeActiveRef.current = true;

        } catch (err) {
          const errorMsg =
            err instanceof Error && err.message
              ? err.message
              : 'Native location tracking failed to start.';
          console.error('Native location sync failed to start:', err);
          // Surface the reason to the rider — the silent-failure class that let a
          // whole trip produce zero fixes while the app looked online.
          setGeoError(errorMsg);
          onLocationErrorRef.current?.(errorMsg);
          // Native never engaged — fall back to the web writer; re-enable web
          // visibility recovery since the foreground service is not running.
          nativeMode = false;
          removeNativeListeners();
          if (isSubscribed) {
            console.warn('Falling back to web geolocation');
            startWebTracking();
          }
        }
      } else {
        startWebTracking();
      }
    };

    startTracking();
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      isSubscribed = false;
      cancelled = true;
      nativeActiveRef.current = false;
      nativeParamsRef.current = null;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      removeNativeListeners();
      if (nativeStarted) {
        LocationSync.stopTracking().catch((err) => {
          console.warn('Failed to stop native tracking:', err);
        });
      }
      if (webWatcherId !== null && typeof window !== 'undefined') {
        navigator.geolocation.clearWatch(webWatcherId);
      }
    };
  }, [isOnline, riderId]);

  return {
    geoError,
    setGeoError,
    lastLat,
    lastLng,
    lastFixAt,
    getCurrentPosition,
  };
}
