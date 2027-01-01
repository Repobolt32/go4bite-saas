package com.resto.rider.locationsync;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.os.Build;
import android.os.IBinder;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import com.getcapacitor.Logger;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;

import org.json.JSONObject;

import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Foreground service that captures the rider's GPS via FusedLocationProviderClient
 * and POSTs each fix to the web backend, all on a native thread.
 *
 * <p>This is the fix for the background-location bug: previously the upload ran in a
 * JS callback inside the WebView, which Android freezes when the app is backgrounded
 * / screen-off. Running the capture+upload here keeps {@code riders.current_location}
 * updating regardless of WebView state.</p>
 *
 * <p>Each fix is also forwarded to JS via {@link #setFixListener(FixListener)} (only
 * useful while the WebView is alive, e.g. to keep lastLat/lastLng populated for the
 * "Start Riding" button).</p>
 */
public class LocationSyncService extends Service {

    public static final String ACTION_START = "com.resto.rider.locationsync.START";
    public static final String ACTION_STOP = "com.resto.rider.locationsync.STOP";

    public static final String EXTRA_TOKEN = "token";
    public static final String EXTRA_URL = "url";
    public static final String EXTRA_INTERVAL_MILLIS = "intervalMillis";
    public static final String EXTRA_DISTANCE_METERS = "distanceFilterMeters";
    public static final String EXTRA_STATIONARY_HEARTBEAT_MILLIS = "stationaryHeartbeatMillis";

    public static final int DEFAULT_INTERVAL_MILLIS = 8000;
    public static final int DEFAULT_DISTANCE_METERS = 10;
    public static final int DEFAULT_STATIONARY_HEARTBEAT_MILLIS = 60000;

    private static final String CHANNEL_ID = "Resto_location_sync";
    private static final int NOTIFICATION_ID = 0xBEEF;

    /** Each location fix is optionally forwarded to JS (plugin registers this). */
    public interface FixListener {
        void onFix(double lat, double lng);
    }

    /** Reported to JS once per streak when uploads keep failing (see threshold). */
    public interface UploadErrorListener {
        void onUploadError(int code);
    }

    private static final AtomicReference<WeakReference<FixListener>> FIX_LISTENER = new AtomicReference<>();

    public static void setFixListener(@Nullable FixListener listener) {
        FIX_LISTENER.set(listener == null ? null : new WeakReference<>(listener));
    }

    private static final AtomicReference<WeakReference<UploadErrorListener>> UPLOAD_ERROR_LISTENER = new AtomicReference<>();

    public static void setUploadErrorListener(@Nullable UploadErrorListener listener) {
        UPLOAD_ERROR_LISTENER.set(listener == null ? null : new WeakReference<>(listener));
    }

    /** Consecutive upload failures before JS is warned (silent Logcat failures were the bug). */
    private static final int UPLOAD_ERROR_THRESHOLD = 3;
    private final java.util.concurrent.atomic.AtomicInteger consecutiveUploadFailures =
            new java.util.concurrent.atomic.AtomicInteger(0);

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();

    private FusedLocationProviderClient fusedClient;
    private LocationCallback movingCallback;
    private LocationCallback heartbeatCallback;

    /**
     * S3: elapsed-realtime stamp of the last uploaded fix. The stationary
     * heartbeat only fires when no distance-gated (moving) fix arrived within
     * the heartbeat interval, so it never adds uploads on top of the moving
     * cadence.
     */
    private final java.util.concurrent.atomic.AtomicLong lastFixElapsedMillis =
            new java.util.concurrent.atomic.AtomicLong(0);

    // Connection params for the running session; cleared on stop.
    private final AtomicReference<String> tokenRef = new AtomicReference<>();
    private final AtomicReference<String> urlRef = new AtomicReference<>();

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null; // Started service, not bound.
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        fusedClient = LocationServices.getFusedLocationProviderClient(this);
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        // Satisfy the startForeground() contract before any branch. A service
        // launched with startForegroundService() must call startForeground()
        // within a few seconds or the OS kills the entire process
        // (ForegroundServiceDidNotStartInTimeException). JS can race a fast
        // stopTracking() against this pending start — e.g. a token refresh re-runs
        // the tracking hook right after it went online — so promote to foreground
        // unconditionally (even for STOP or a system-restart null intent) before
        // any teardown. startForeground() is idempotent.
        //
        // BUT on Android 12+ startForeground() throws
        // ForegroundServiceStartNotAllowedException when the app is in the
        // background (mAllowStartForeground false). The tracking hook churns
        // start/stop, so a background tick must degrade gracefully — tear the
        // service down cleanly instead of crashing the whole app.
        try {
            startForegroundWithNotification();
        } catch (Exception e) {
            Logger.warn("LocationSync", "startForeground() not allowed in current app state: " + e.getMessage());
            stopTracking();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (intent == null) {
            // Service restarted by the system after a kill. Nothing to resume without params.
            stopSelf();
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            stopTracking();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_START.equals(action)) {
            startTracking(intent);
        }
        // If we've been started, keep the service alive until explicitly stopped.
        return START_STICKY;
    }

    private void startTracking(Intent intent) {
        // If already tracking, stop the previous session before applying new params.
        if (movingCallback != null || heartbeatCallback != null) {
            stopLocationUpdates();
        }

        tokenRef.set(intent.getStringExtra(EXTRA_TOKEN));
        urlRef.set(intent.getStringExtra(EXTRA_URL));
        int interval = intent.getIntExtra(EXTRA_INTERVAL_MILLIS, DEFAULT_INTERVAL_MILLIS);
        int distance = intent.getIntExtra(EXTRA_DISTANCE_METERS, DEFAULT_DISTANCE_METERS);
        int heartbeatMillis = intent.getIntExtra(EXTRA_STATIONARY_HEARTBEAT_MILLIS, DEFAULT_STATIONARY_HEARTBEAT_MILLIS);

        // Moving cadence (unchanged): 25 m gate keeps the fast upload rate while
        // the rider moves. Stationary, the fused provider delivers NO callback for
        // this request — measured 0 uploads for 117+ s parked at the delivery pin.
        LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, interval)
                .setMinUpdateIntervalMillis(interval)
                .setMinUpdateDistanceMeters((float) distance)
                .setWaitForAccurateLocation(false)
                .build();

        movingCallback = new LocationCallback() {
            @Override
            public void onLocationResult(@androidx.annotation.NonNull LocationResult result) {
                Location location = result.getLastLocation();
                if (location != null) {
                    handleFix(location.getLatitude(), location.getLongitude());
                }
            }
        };

        // S3 stationary heartbeat: a second, distance-ungated request ticks every
        // heartbeatMillis and uploads an unchanged position, so the customer map
        // ages honestly while the rider is parked. The elapsed guard below keeps
        // it silent whenever the moving cadence already delivered a fix inside the
        // heartbeat window — the heartbeat only fires when no movement threshold
        // was met.
        LocationRequest heartbeatRequest = null;
        if (heartbeatMillis > 0) {
            heartbeatRequest = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, heartbeatMillis)
                    .setMinUpdateIntervalMillis(heartbeatMillis)
                    .setWaitForAccurateLocation(false)
                    .build();

            heartbeatCallback = new LocationCallback() {
                @Override
                public void onLocationResult(@androidx.annotation.NonNull LocationResult result) {
                    Location location = result.getLastLocation();
                    if (location == null) {
                        return;
                    }
                    long sinceLastFix = android.os.SystemClock.elapsedRealtime() - lastFixElapsedMillis.get();
                    if (sinceLastFix >= heartbeatMillis) {
                        handleFix(location.getLatitude(), location.getLongitude());
                    }
                }
            };
        }

        try {
            // Requires ACCESS_FINE_LOCATION; declared in manifest and checked by the plugin.
            fusedClient.requestLocationUpdates(request, ioExecutor, movingCallback);
            if (heartbeatRequest != null && heartbeatCallback != null) {
                fusedClient.requestLocationUpdates(heartbeatRequest, ioExecutor, heartbeatCallback);
            }
        } catch (SecurityException e) {
            Logger.error("LocationSync", "Missing location permission; cannot request updates", e);
            stopSelf();
        }
    }

    private void handleFix(double lat, double lng) {
        lastFixElapsedMillis.set(android.os.SystemClock.elapsedRealtime());

        // Upload on this (executor) thread. Ignore result; failures are logged and swallowed
        // so a transient server/429 error never tears down tracking.
        upload(lat, lng);

        FixListener listener = null;
        WeakReference<FixListener> ref = FIX_LISTENER.get();
        if (ref != null) {
            listener = ref.get();
        }
        if (listener != null) {
            listener.onFix(lat, lng);
        }
    }

    private void upload(double lat, double lng) {
        String urlStr = urlRef.get();
        String token = tokenRef.get();
        if (urlStr == null || token == null) {
            return;
        }

        HttpURLConnection conn = null;
        try {
            URL endpoint = new URL(urlStr);
            conn = (HttpURLConnection) endpoint.openConnection();
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setConnectTimeout(10_000);
            conn.setReadTimeout(10_000);
            conn.setDoOutput(true);

            JSONObject body = new JSONObject();
            body.put("lat", lat);
            body.put("lng", lng);

            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }

            int code = conn.getResponseCode();
            if (code == 429) {
                // Rate-limited by the server; just skip this fix.
            } else if (code == 401) {
                // Token expired/invalid. Log and keep running; rider must re-login.
                Logger.warn("LocationSync", "Upload rejected with 401; token may have expired");
                recordUploadFailure(401);
            } else if (code >= 400) {
                Logger.warn("LocationSync", "Upload failed with HTTP " + code);
                recordUploadFailure(code);
            } else {
                // Healthy write — reset the failure streak.
                consecutiveUploadFailures.set(0);
            }
        } catch (Exception e) {
            // Network errors are expected intermittently (e.g. tunnels dropping).
            // Keep the service alive; the next fix will retry.
            Logger.warn("LocationSync", "Upload threw: " + e.getMessage());
            recordUploadFailure(-1);
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    /**
     * Count a failed upload and, exactly once per streak, tell JS. Before this,
     * every upload failure was Logcat-only — a rider could be "online" for a
     * whole trip while the device wrote nothing to the backend.
     */
    private void recordUploadFailure(int code) {
        int failures = consecutiveUploadFailures.incrementAndGet();
        if (failures == UPLOAD_ERROR_THRESHOLD) {
            UploadErrorListener listener = null;
            WeakReference<UploadErrorListener> ref = UPLOAD_ERROR_LISTENER.get();
            if (ref != null) {
                listener = ref.get();
            }
            if (listener != null) {
                listener.onUploadError(code);
            }
        }
    }

    private void stopTracking() {
        stopLocationUpdates();
        tokenRef.set(null);
        urlRef.set(null);
    }

    private void stopLocationUpdates() {
        if (movingCallback != null && fusedClient != null) {
            try {
                fusedClient.removeLocationUpdates(movingCallback);
            } catch (Exception e) {
                Logger.warn("LocationSync", "Failed to remove location updates: " + e.getMessage());
            }
            movingCallback = null;
        }
        if (heartbeatCallback != null && fusedClient != null) {
            try {
                fusedClient.removeLocationUpdates(heartbeatCallback);
            } catch (Exception e) {
                Logger.warn("LocationSync", "Failed to remove heartbeat updates: " + e.getMessage());
            }
            heartbeatCallback = null;
        }
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // App was swiped away — KEEP tracking: the rider's live position must
        // keep flowing to the customer while an order is in flight, even if
        // they background/swipe the app. The service previously stopped here,
        // which froze riders.current_location mid-trip (customer side showed a
        // never-updating map). The foreground notification keeps the service
        // compliant and visible; the rider can still stop sharing explicitly
        // from the app (go offline / log out).
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        stopTracking();
        setFixListener(null);
        setUploadErrorListener(null);
        super.onDestroy();
    }

    private void startForegroundWithNotification() {
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            // Android 14+ requires declaring the foreground service type at start.
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private Notification buildNotification() {
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle(getString(getResources().getIdentifier("location_sync_title", "string", getPackageName())))
                .setContentText(getString(getResources().getIdentifier("location_sync_text", "string", getPackageName())))
                .setSmallIcon(getResources().getIdentifier("ic_stat_notify", "drawable", getPackageName()))
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    getString(getResources().getIdentifier("location_sync_channel_name", "string", getPackageName())),
                    NotificationManager.IMPORTANCE_LOW);
            channel.setDescription(getString(getResources().getIdentifier("location_sync_channel_desc", "string", getPackageName())));
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }
}
