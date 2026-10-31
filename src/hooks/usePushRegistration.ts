'use client';

import { useEffect, useRef } from 'react';
import { savePushSubscription } from '@/app/actions/pushSubscriptionActions';

interface WindowWithCapacitor {
  Capacitor?: {
    isNativePlatform?: () => boolean;
  };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  try {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = window.atob(base64);
    const output = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
    return output;
  } catch {
    return new TextEncoder().encode(base64String);
  }
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

export function usePushRegistration(enabled: boolean): void {
  const started = useRef(false);

  useEffect(() => {
    if (!enabled || started.current) return;
    started.current = true;

    void (async () => {
      try {
        const isNative =
          typeof window !== 'undefined' &&
          !!(window as WindowWithCapacitor).Capacitor?.isNativePlatform?.();

        if (isNative) {
          // Native FCM must be explicitly enabled per clone: calling the plugin
          // without FirebaseApp configured (no google-services.json) crashes the app.
          if (process.env.NEXT_PUBLIC_NATIVE_PUSH_ENABLED !== 'true') return;
          const { PushNotifications } = await import('@capacitor/push-notifications');
          const permission = await PushNotifications.requestPermissions();
          if (permission.receive !== 'granted') return;
          await PushNotifications.addListener('registration', (t) => {
            void savePushSubscription({ platform: 'native', token: t.value });
          });
          PushNotifications.addListener('registrationError', (err) => {
            console.warn('[push] registration error', err);
          });
          await PushNotifications.register();
          return;
        }

        if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
        const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
        if (!publicKey) return;
        if (typeof Notification === 'undefined') return;
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') return;

        const registration = await navigator.serviceWorker.register('/sw.js');
        // Subscribing while the worker is still installing throws AbortError
        // ("no active Service Worker") — wait for activation on first visit.
        await navigator.serviceWorker.ready;
        const existing = await registration.pushManager.getSubscription();
        const sub =
          existing ??
          (await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as BufferSource,
          }));
        const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
        const keys = json.keys ?? {};
        const endpoint = sub.endpoint || json.endpoint || '';
        await savePushSubscription({
          platform: 'web',
          token: endpoint,
          p256dh: asString(keys.p256dh),
          auth: asString(keys.auth),
        });
      } catch {
        // Push is best-effort — the 30s offer polling remains the fallback.
      }
    })();
  }, [enabled]);
}
