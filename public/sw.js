// Service worker: rider push notifications + PWA install eligibility.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Navigation pass-through (no caching): satisfies Chrome's "fetch handler"
// install criterion without risking stale content — responses come from the
// network exactly as they would without a service worker.
self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request));
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const orderId = data.orderId ? String(data.orderId) : 'unknown';
  event.waitUntil(
    self.registration.showNotification(data.title || 'New order available', {
      body: data.body || 'A new delivery order is available',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: 'order-' + orderId,
      renotify: true,
      vibrate: [500, 200, 500, 200],
      data: { orderId, url: data.url || '/rider/dashboard' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/rider/dashboard';
  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        if (client.url.includes('/rider/')) {
          await client.focus();
          client.postMessage({ type: 'PUSH_NAVIGATE', url: target });
          return;
        }
      }
      await self.clients.openWindow(target);
    })()
  );
});
