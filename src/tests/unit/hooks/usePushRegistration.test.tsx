import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { usePushRegistration } from '@/hooks/usePushRegistration';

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
    addListenerMock.mockClear();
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
  });
});
