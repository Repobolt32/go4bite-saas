import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { usePushRegistration, RIDER_OFFER_REFRESH_EVENT } from '@/hooks/usePushRegistration';

const loggerMock = vi.hoisted(() => ({
  log: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@/lib/logger', () => ({ logger: loggerMock }));

const saveMock = vi.fn(async () => ({ success: true }));
vi.mock('@/app/actions/pushSubscriptionActions', () => ({
  savePushSubscription: (...a: unknown[]) => saveMock(...(a as [])),
}));

const registerMock = vi.fn(async () => {});
const addListenerMock = vi.fn(async () => ({ remove: vi.fn() }));
const requestPermissionsMock = vi.fn(async () => ({ receive: 'granted' }));
vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    requestPermissions: (...a: unknown[]) => requestPermissionsMock(...(a as [])),
    addListener: (...a: unknown[]) => addListenerMock(...(a as [])),
    register: (...a: unknown[]) => registerMock(...(a as [])),
  },
}));

beforeEach(() => {
  saveMock.mockClear();
  saveMock.mockResolvedValue({ success: true });
  loggerMock.log.mockClear();
  loggerMock.warn.mockClear();
  loggerMock.error.mockClear();
});

describe('usePushRegistration', () => {
  it('does nothing when disabled (no rider session)', async () => {
    renderHook(() => usePushRegistration(false));
    await vi.waitFor(() => expect(saveMock).not.toHaveBeenCalled());
  });

  it('does not crash and does not save when push APIs are unsupported (jsdom)', async () => {
    renderHook(() => usePushRegistration(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(saveMock).not.toHaveBeenCalled();
  });

  it('registers a web subscription when permission is granted', async () => {
    const unsubscribe = vi.fn();
    const fakeSub = {
      endpoint: 'https://push.example/reg-1',
      toJSON: () => ({ endpoint: 'https://push.example/reg-1', keys: { p256dh: 'P', auth: 'A' } }),
      unsubscribe,
    };
    Object.defineProperty(globalThis, 'Notification', {
      value: { requestPermission: vi.fn(async () => 'granted') },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'PushManager', {
      value: class PushManager {},
      configurable: true,
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        serviceWorker: {
          register: vi.fn(async () => ({
            pushManager: {
              getSubscription: vi.fn(async () => null),
              subscribe: vi.fn(async () => fakeSub),
            },
          })),
        },
      },
      configurable: true,
    });
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'B-test-public-key';

    renderHook(() => usePushRegistration(true));
    await vi.waitFor(() => expect(saveMock).toHaveBeenCalled());
    expect(saveMock).toHaveBeenCalledWith({ platform: 'web', token: 'https://push.example/reg-1', p256dh: 'P', auth: 'A' });
  });

  it('waits for service worker activation before subscribing (first-visit race)', async () => {
    const fakeSub = {
      endpoint: 'https://push.example/reg-2',
      toJSON: () => ({ endpoint: 'https://push.example/reg-2', keys: { p256dh: 'P2', auth: 'A2' } }),
      unsubscribe: vi.fn(),
    };
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((r) => {
      resolveReady = r;
    });
    const subscribe = vi.fn(async () => fakeSub);
    Object.defineProperty(globalThis, 'Notification', {
      value: { requestPermission: vi.fn(async () => 'granted') },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'PushManager', {
      value: class PushManager {},
      configurable: true,
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        serviceWorker: {
          ready,
          register: vi.fn(async () => ({
            pushManager: { getSubscription: vi.fn(async () => null), subscribe },
          })),
        },
      },
      configurable: true,
    });
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'B-test-public-key';

    renderHook(() => usePushRegistration(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(subscribe).not.toHaveBeenCalled();

    resolveReady();
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalled());
    await vi.waitFor(() => expect(saveMock).toHaveBeenCalledWith({ platform: 'web', token: 'https://push.example/reg-2', p256dh: 'P2', auth: 'A2' }));
  });
});

describe('usePushRegistration (native)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'Capacitor', {
      value: { isNativePlatform: () => true },
      configurable: true,
    });
    registerMock.mockClear();
    addListenerMock.mockReset();
    addListenerMock.mockResolvedValue({ remove: vi.fn() });
    requestPermissionsMock.mockClear();
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).Capacitor;
    delete process.env.NEXT_PUBLIC_NATIVE_PUSH_ENABLED;
  });

  it('skips native registration entirely when NEXT_PUBLIC_NATIVE_PUSH_ENABLED is not set', async () => {
    renderHook(() => usePushRegistration(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(requestPermissionsMock).not.toHaveBeenCalled();
    expect(addListenerMock).not.toHaveBeenCalled();
    expect(registerMock).not.toHaveBeenCalled();
  });

  it('registers with FCM when enabled and permission granted', async () => {
    process.env.NEXT_PUBLIC_NATIVE_PUSH_ENABLED = 'true';
    renderHook(() => usePushRegistration(true));
    await vi.waitFor(() => expect(registerMock).toHaveBeenCalled());
    expect(requestPermissionsMock).toHaveBeenCalled();
    expect(addListenerMock).toHaveBeenCalledWith('registration', expect.any(Function));
    expect(addListenerMock).toHaveBeenCalledWith('registrationError', expect.any(Function));
    expect(addListenerMock).toHaveBeenCalledWith('pushNotificationReceived', expect.any(Function));
  });

  it('emits the offer-refresh signal when a foreground push arrives', async () => {
    process.env.NEXT_PUBLIC_NATIVE_PUSH_ENABLED = 'true';
    const listeners = new Map<string, (arg: unknown) => void>();
    addListenerMock.mockImplementation(async (event: string, cb: (arg: unknown) => void) => {
      listeners.set(event, cb);
      return { remove: vi.fn() };
    });
    const onRefresh = vi.fn();
    window.addEventListener(RIDER_OFFER_REFRESH_EVENT, onRefresh);

    try {
      renderHook(() => usePushRegistration(true));
      await vi.waitFor(() => expect(listeners.has('pushNotificationReceived')).toBe(true));

      listeners.get('pushNotificationReceived')?.({ id: 'notif-1', data: { orderId: 'o1' } });
      expect(onRefresh).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(RIDER_OFFER_REFRESH_EVENT, onRefresh);
    }
  });

  it('logs native save outcomes without logging the device token', async () => {
    process.env.NEXT_PUBLIC_NATIVE_PUSH_ENABLED = 'true';
    const listeners = new Map<string, (arg: unknown) => void>();
    addListenerMock.mockImplementation(async (event: string, cb: (arg: unknown) => void) => {
      listeners.set(event, cb);
      return { remove: vi.fn() };
    });

    renderHook(() => usePushRegistration(true));
    await vi.waitFor(() => expect(listeners.has('registration')).toBe(true));

    const secretToken = 'fcm-secret-device-token-12345';
    listeners.get('registration')?.({ value: secretToken });

    await vi.waitFor(() => expect(loggerMock.log).toHaveBeenCalledWith('[push] native subscription saved'));
    expect(JSON.stringify(loggerMock.log.mock.calls)).not.toContain(secretToken);

    saveMock.mockResolvedValueOnce({ success: false, error: 'db down' } as never);
    listeners.get('registration')?.({ value: secretToken });
    await vi.waitFor(() =>
      expect(loggerMock.warn).toHaveBeenCalledWith('[push] native subscription save failed:', 'db down'),
    );
    expect(JSON.stringify(loggerMock.warn.mock.calls)).not.toContain(secretToken);
  });

  it('removes native listener handles on unmount so re-login does not leak listeners', async () => {
    process.env.NEXT_PUBLIC_NATIVE_PUSH_ENABLED = 'true';
    const removeMocks = [vi.fn(), vi.fn(), vi.fn()];
    let idx = 0;
    addListenerMock.mockImplementation(async () => ({ remove: removeMocks[idx++] ?? vi.fn() }));

    const { unmount } = renderHook(() => usePushRegistration(true));
    await vi.waitFor(() => expect(registerMock).toHaveBeenCalled());

    unmount();
    for (const remove of removeMocks) {
      expect(remove).toHaveBeenCalledTimes(1);
    }
  });
});
