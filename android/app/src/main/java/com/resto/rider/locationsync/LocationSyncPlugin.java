package com.resto.rider.locationsync;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Capacitor plugin that bridges JS to the native {@link LocationSyncService}.
 *
 * The actual GPS capture + HTTP upload lives in the foreground service so it
 * keeps running when the WebView is frozen (app backgrounded / screen off).
 * This plugin only starts/stops the service and forwards each fix back to JS
 * via the {@code locationUpdate} event (so lastLat/lastLng stay populated while
 * the rider is actively using the app).
 *
 * Permission flow (Android 10+ separates these into two runtime grants):
 * 1. Fine location missing  → request COARSE+FINE; on grant continue.
 * 2. Background missing (Q+)→ request ACCESS_BACKGROUND_LOCATION; on grant
 *    continue; on deny still start the service (foreground type=location keeps
 *    streaming while the app is in use) but report {@code backgroundGranted:false}.
 */
@CapacitorPlugin(
    name = "LocationSync",
    permissions = {
        @Permission(
            alias = "fineLocation",
            strings = { Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION }
        ),
        @Permission(
            alias = "backgroundLocation",
            strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }
        )
    }
)
public class LocationSyncPlugin extends Plugin {

    /** JS event name for each new location fix: { lat: double, lng: double }. */
    public static final String EVENT_LOCATION_UPDATE = "locationUpdate";

    /** JS event name for a persistent upload failure: { code: int }. */
    public static final String EVENT_UPLOAD_ERROR = "uploadError";

    @Override
    public void load() {
        // Register as the service's fix listener so each GPS fix is forwarded to JS.
        // Held via a WeakReference by the service, so it never keeps the plugin alive.
        LocationSyncService.setFixListener((lat, lng) -> emitLocation(lat, lng));
        // Upload failures must reach the rider UI (they used to be Logcat-only).
        LocationSyncService.setUploadErrorListener(this::emitUploadError);
    }

    /**
     * Start the foreground location-sync service.
     *
     * Options (all from JS):
     *   token              String  Rider JWT, sent as `Authorization: Bearer <token>`
     *   url                String  Absolute URL to POST {lat,lng} to
     *   intervalMillis     int     GPS sample interval (default 8000)
     *   distanceFilterMeters int    Min distance between fixes (default 10)
     *   stationaryHeartbeatMillis int Same-point upload cadence while stationary,
     *                              so a parked rider's map ages honestly (default 60000)
     *
     * Resolves with { backgroundGranted: boolean } once the service is running,
     * or rejects if fine location is denied. The original PluginCall survives
     * the permission dialogs (Capacitor keeps it across the permission launcher).
     */
    @PluginMethod
    public void startTracking(PluginCall call) {
        if (!hasValidTrackingOptions(call)) return;

        if (!hasFineLocation()) {
            requestPermissionForAlias("fineLocation", call, "onPermissionResult");
            return;
        }
        if (needsBackgroundPermissionRequest()) {
            requestPermissionForAlias("backgroundLocation", call, "onPermissionResult");
            return;
        }
        doStartTracking(call, true);
    }

    @PermissionCallback
    private void onPermissionResult(PluginCall call) {
        if (!hasFineLocation()) {
            call.reject("Location permission denied. Enable precise location to stream your position.");
            return;
        }
        if (needsBackgroundPermissionRequest()) {
            // Rider chose "While using the app". Foreground type=location still
            // streams fixes while the app is in use; the rider can upgrade to
            // "All the time" in settings for full background coverage.
            doStartTracking(call, false);
            return;
        }
        doStartTracking(call, true);
    }

    /** Stop the foreground location-sync service and release the GPS callback. */
    @PluginMethod
    public void stopTracking(PluginCall call) {
        Intent intent = new Intent(getContext(), LocationSyncService.class)
                .setAction(LocationSyncService.ACTION_STOP);
        getContext().startService(intent);
        LocationSyncService.setFixListener(null);
        LocationSyncService.setUploadErrorListener(null);
        call.resolve();
    }

    /**
     * Forward a location fix from the service back to JS. Called by the service
     * on its own thread; notifyListeners is safe to call from any thread.
     */
    public void emitLocation(double lat, double lng) {
        JSObject data = new JSObject();
        data.put("lat", lat);
        data.put("lng", lng);
        notifyListeners(EVENT_LOCATION_UPDATE, data);
    }

    /**
     * Forward a persistent upload failure to JS so the rider sees it instead of
     * the failure dying in Logcat. {@code code} is the HTTP status (-1 = network).
     */
    public void emitUploadError(int code) {
        JSObject data = new JSObject();
        data.put("code", code);
        notifyListeners(EVENT_UPLOAD_ERROR, data);
    }

    private boolean hasValidTrackingOptions(PluginCall call) {
        String token = call.getString("token");
        String url = call.getString("url");
        if (token == null || token.isEmpty()) {
            call.reject("token is required");
            return false;
        }
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return false;
        }
        return true;
    }

    private boolean hasFineLocation() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    /** True when background location still needs its own (Android 10+) request. */
    private boolean needsBackgroundPermissionRequest() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false;
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                != PackageManager.PERMISSION_GRANTED;
    }

    private void doStartTracking(PluginCall call, boolean backgroundGranted) {
        Integer intervalMillis = call.getInt("intervalMillis", LocationSyncService.DEFAULT_INTERVAL_MILLIS);
        Integer distanceFilterMeters = call.getInt("distanceFilterMeters", LocationSyncService.DEFAULT_DISTANCE_METERS);
        Integer stationaryHeartbeatMillis = call.getInt("stationaryHeartbeatMillis", LocationSyncService.DEFAULT_STATIONARY_HEARTBEAT_MILLIS);

        Intent intent = new Intent(getContext(), LocationSyncService.class)
                .setAction(LocationSyncService.ACTION_START)
                .putExtra(LocationSyncService.EXTRA_TOKEN, call.getString("token"))
                .putExtra(LocationSyncService.EXTRA_URL, call.getString("url"))
                .putExtra(LocationSyncService.EXTRA_INTERVAL_MILLIS, intervalMillis)
                .putExtra(LocationSyncService.EXTRA_DISTANCE_METERS, distanceFilterMeters)
                .putExtra(LocationSyncService.EXTRA_STATIONARY_HEARTBEAT_MILLIS, stationaryHeartbeatMillis);

        JSObject result = new JSObject();
        result.put("backgroundGranted", backgroundGranted);

        try {
            ContextCompat.startForegroundService(getContext(), intent);
        } catch (Exception e) {
            // Android 12+ forbids starting a foreground service from the
            // background (ForegroundServiceStartNotAllowedException). The JS hook
            // can re-run while the app is backgrounded; surface it to JS instead of
            // letting the exception kill the app on the Capacitor plugin thread.
            Logger.warn("LocationSync", "startForegroundService() not allowed in current app state: " + e.getMessage());
            result.put("started", false);
            call.resolve(result);
            return;
        }

        result.put("started", true);
        call.resolve(result);
    }
}
