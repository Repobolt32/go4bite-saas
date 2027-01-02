import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const mockStartTracking = vi.fn();
const mockStopTracking = vi.fn();
const mockAddListener = vi.fn();
const mockRemoveListener = vi.fn();

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn().mockReturnValue({
    startTracking: mockStartTracking,
    stopTracking: mockStopTracking,
    addListener: mockAddListener,
    removeListener: mockRemoveListener,
  }),
}));

vi.mock('@/app/actions/riderActions', () => ({
  updateLocation: vi.fn(),
}));

describe('useBackgroundLocation', () => {
  let originalGeolocation: Geolocation | undefined;
  let originalCapacitor: unknown;

  beforeEach(async () => {
    vi.useFakeTimers();
    mockStartTracking.mockReset();
    mockStopTracking.mockReset();
    mockAddListener.mockReset();
    mockRemoveListener.mockReset();
    mockStartTracking.mockResolvedValue(undefined);
    mockStopTracking.mockResolvedValue(undefined);
    mockAddListener.mockResolvedValue(undefined);
    mockRemoveListener.mockResolvedValue(undefined);
    const { updateLocation } = await import('@/app/actions/riderActions');
    vi.mocked(updateLocation).mockReset();
    vi.mocked(updateLocation).mockResolvedValue({ success: true });

    if (typeof window !== 'undefined') {
      originalGeolocation = window.navigator.geolocation;
      originalCapacitor = (window as Record<string, unknown>).Capacitor;
      (window as Record<string, unknown>).Capacitor = {
        isNativePlatform: () => true,
      };
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (typeof window !== 'undefined') {
      if (originalGeolocation) {
        Object.defineProperty(window.navigator, 'geolocation', {
          value: originalGeolocation,
          configurable: true,
          writable: true,
        });
      }
      if (originalCapacitor !== undefined) {
        (window as Record<string, unknown>).Capacitor = originalCapacitor;
      } else {
        delete (window as Record<string, unknown>).Capacitor;
      }
    }
  });

  it('should trigger onLocationError when geolocation is missing on web', async () => {
    delete (window as Record<string, unknown>).Capacitor;

    if (typeof window !== 'undefined') {
      Object.defineProperty(window.navigator, 'geolocation', {
        value: undefined,
        configurable: true,
        writable: true,
      });
    }

    const onLocationErrorMock = vi.fn();
    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    const { result } = renderHook(() =>
      useBackgroundLocation('rider-123', true, onLocationErrorMock)
    );

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(onLocationErrorMock).toHaveBeenCalledWith('Geolocation not supported by this browser.');
    expect(result.current.geoError).toBe('Geolocation not supported by this browser.');
  });

  it('should fallback to web tracking AND surface the failure when native startTracking throws', async () => {
    mockStartTracking.mockRejectedValue(new Error('Location permission denied. Enable precise location to stream your position.'));

    const watchMock = vi.fn().mockReturnValue(99);
    if (typeof window !== 'undefined') {
      Object.defineProperty(window.navigator, 'geolocation', {
        value: {
          watchPosition: watchMock,
          clearWatch: vi.fn(),
          getCurrentPosition: vi.fn(),
        },
        configurable: true,
        writable: true,
      });
    }

    const onLocationErrorMock = vi.fn();
    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    renderHook(() => useBackgroundLocation('rider-123', true, onLocationErrorMock));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(mockStartTracking).toHaveBeenCalled();
    expect(watchMock).toHaveBeenCalled();
    // The native rejection reason must reach the rider, not just the console.
    expect(onLocationErrorMock).toHaveBeenCalledWith(
      'Location permission denied. Enable precise location to stream your position.',
    );
  });

  it('should NOT treat a {started:false} native result as running, surface it, and fall back to web', async () => {
    mockStartTracking.mockResolvedValue({ started: false, backgroundGranted: false });

    const watchMock = vi.fn().mockReturnValue(98);
    if (typeof window !== 'undefined') {
      Object.defineProperty(window.navigator, 'geolocation', {
        value: {
          watchPosition: watchMock,
          clearWatch: vi.fn(),
          getCurrentPosition: vi.fn(),
        },
        configurable: true,
        writable: true,
      });
    }

    const onLocationErrorMock = vi.fn();
    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    const { unmount } = renderHook(() => useBackgroundLocation('rider-123', true, onLocationErrorMock, 'token-1'));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(mockStartTracking).toHaveBeenCalled();
    expect(onLocationErrorMock).toHaveBeenCalledWith(
      'Background tracking could not start. Keep the app open and try again.',
    );
    // Web writer takes over so tracking still works while the app is in use.
    expect(watchMock).toHaveBeenCalled();
    unmount();
  });

  it('should surface uploadError events from the native service', async () => {
    let uploadErrorListener: ((data: { code?: number | string }) => void) | undefined;
    mockAddListener.mockImplementation((event: string, cb: typeof uploadErrorListener) => {
      if (event === 'uploadError') uploadErrorListener = cb;
      return Promise.resolve(undefined);
    });

    const onLocationErrorMock = vi.fn();
    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    const { result } = renderHook(() => useBackgroundLocation('rider-123', true, onLocationErrorMock, 'token-1'));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(uploadErrorListener).toBeDefined();

    await act(async () => { uploadErrorListener!({ code: 401 }); });

    expect(onLocationErrorMock).toHaveBeenCalledWith(
      'Location sync is failing — check your connection or log in again.',
    );
    expect(result.current.geoError).toBe(
      'Location sync is failing — check your connection or log in again.',
    );
  });

  it('should refuse to start native tracking on a capacitor-local origin with no configured server URL', async () => {
    const originalLocation = window.location;
    const originalEnv = process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL;
    try {
      delete process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL;
      // @ts-expect-error Mocking window.location for test
      delete window.location;
      window.location = new URL('capacitor://localhost') as unknown as Location;

      const watchMock = vi.fn().mockReturnValue(97);
      Object.defineProperty(window.navigator, 'geolocation', {
        value: {
          watchPosition: watchMock,
          clearWatch: vi.fn(),
          getCurrentPosition: vi.fn(),
        },
        configurable: true,
        writable: true,
      });

      const onLocationErrorMock = vi.fn();
      const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
      mockStartTracking.mockClear();

      renderHook(() => useBackgroundLocation('rider-123', true, onLocationErrorMock, 'token-1'));

      await act(async () => {});
      await act(async () => { vi.advanceTimersByTime(1); });

      // A capacitor:// upload URL can never reach a server — must not even try.
      expect(mockStartTracking).not.toHaveBeenCalled();
      expect(onLocationErrorMock).toHaveBeenCalledWith(
        'Location tracking is not configured for this app build.',
      );
      expect(watchMock).toHaveBeenCalled();
    } finally {
      window.location = originalLocation;
      if (originalEnv === undefined) delete process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL;
      else process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL = originalEnv;
    }
  });

  it('should populate lastLat/lastLng from native locationUpdate events', async () => {
    let updateListener: ((data: { lat: number; lng: number }) => void) | undefined;

    mockAddListener.mockImplementation((event: string, cb: typeof updateListener) => {
      if (event === 'locationUpdate') updateListener = cb;
      return Promise.resolve(undefined);
    });

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    const { result } = renderHook(() => useBackgroundLocation('rider-123', true));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(updateListener).toBeDefined();

    await act(async () => { updateListener!({ lat: 12.97, lng: 77.59 }); });

    expect(result.current.lastLat).toBe(12.97);
    expect(result.current.lastLng).toBe(77.59);
    expect(result.current.geoError).toBeNull();
  });

  it('S3: native startTracking params carry the 60 s stationary heartbeat alongside the unchanged moving cadence', async () => {
    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    renderHook(() => useBackgroundLocation('rider-123', true, undefined, 'token-1'));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(mockStartTracking).toHaveBeenCalledTimes(1);
    // Parameter-selection contract: heartbeat present for the stationary case,
    // while the moving cadence keeps its exact 10 s interval + 25 m gate.
    expect(mockStartTracking).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'token-1',
        url: expect.stringMatching(/^https?:\/\//),
        intervalMillis: 10000,
        distanceFilterMeters: 25,
        stationaryHeartbeatMillis: 60000,
      })
    );
  });

  it('S3: a token refresh re-applies tracking params that still carry the stationary heartbeat', async () => {
    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    const { rerender } = renderHook(
      ({ token }: { token?: string }) => useBackgroundLocation('rider-123', true, undefined, token),
      { initialProps: { token: 'token-1' } }
    );

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(mockStartTracking).toHaveBeenCalledTimes(1);

    // The service re-applies params in place on a token refresh — the
    // heartbeat must survive that re-apply, not just the initial start.
    await act(async () => { rerender({ token: 'token-2' }); });

    expect(mockStartTracking).toHaveBeenCalledTimes(2);
    expect(mockStartTracking).toHaveBeenLastCalledWith(
      expect.objectContaining({
        token: 'token-2',
        intervalMillis: 10000,
        distanceFilterMeters: 25,
        stationaryHeartbeatMillis: 60000,
      })
    );
  });

  it('S3: web path keeps browser watchPosition and never starts the native heartbeat service', async () => {
    delete (window as Record<string, unknown>).Capacitor;
    const watchMock = vi.fn().mockReturnValue(444);
    Object.defineProperty(window.navigator, 'geolocation', {
      value: {
        watchPosition: watchMock,
        clearWatch: vi.fn(),
        getCurrentPosition: vi.fn(),
      },
      configurable: true,
      writable: true,
    });

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    const { unmount } = renderHook(() => useBackgroundLocation('rider-123', true, undefined, 'token-1'));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(watchMock).toHaveBeenCalled();
    // Heartbeat is a native-service concern; web keeps its own watch cadence.
    expect(mockStartTracking).not.toHaveBeenCalled();
    unmount();
  });

  it('S3: web one-shot visibility refresh still uploads the current fix', async () => {
    delete (window as Record<string, unknown>).Capacitor;
    const getCurrentPosition = vi.fn().mockImplementation((success: PositionCallback) => {
      success({ coords: { latitude: 24.8, longitude: 85.0 } } as GeolocationPosition);
    });
    Object.defineProperty(window.navigator, 'geolocation', {
      value: {
        watchPosition: vi.fn().mockReturnValue(445),
        clearWatch: vi.fn(),
        getCurrentPosition,
      },
      configurable: true,
      writable: true,
    });

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
    const { updateLocation } = await import('@/app/actions/riderActions');
    const mockUpdateLocation = vi.mocked(updateLocation);

    const { unmount } = renderHook(() => useBackgroundLocation('rider-123', true, undefined, 'token-1'));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(getCurrentPosition).toHaveBeenCalled();
    expect(mockUpdateLocation).toHaveBeenCalledWith('token-1', 'rider-123', 24.8, 85.0);
    unmount();
  });

  it('should not call updateLocation on the native path (service uploads itself)', async () => {
    const { updateLocation } = await import('@/app/actions/riderActions');
    (updateLocation as unknown as ReturnType<typeof vi.fn>).mockClear();

    let updateListener: ((data: { lat: number; lng: number }) => void) | undefined;
    mockAddListener.mockImplementation((event: string, cb: typeof updateListener) => {
      if (event === 'locationUpdate') updateListener = cb;
      return Promise.resolve(undefined);
    });

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    renderHook(() => useBackgroundLocation('rider-123', true));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    await act(async () => { updateListener!({ lat: 12.97, lng: 77.59 }); });

    // Native foreground service uploads coordinates itself; JS must not double-post.
    expect(updateLocation).not.toHaveBeenCalled();
  });

  it('should stop native tracking and remove listener on unmount', async () => {
    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    const { unmount } = renderHook(() => useBackgroundLocation('rider-123', true));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    unmount();

    expect(mockStopTracking).toHaveBeenCalled();
    expect(mockRemoveListener).toHaveBeenCalled();
  });

  it('should not start tracking when isOnline is false', async () => {
    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    renderHook(() => useBackgroundLocation('rider-123', false));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(mockStartTracking).not.toHaveBeenCalled();
  });

  it('should not start tracking when riderId is empty', async () => {
    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    renderHook(() => useBackgroundLocation('', true));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(mockStartTracking).not.toHaveBeenCalled();
  });

  it('should track consecutive web watcher errors and trigger callback after 3', async () => {
    delete (window as Record<string, unknown>).Capacitor;

    let webWatcherCallback: ((error: { code: number; message: string }) => void) | undefined;
    const watchMock = vi.fn().mockImplementation((_successCb: unknown, errorCb: typeof webWatcherCallback) => {
      webWatcherCallback = errorCb;
      return 88;
    });

    if (typeof window !== 'undefined') {
      Object.defineProperty(window.navigator, 'geolocation', {
        value: {
          watchPosition: watchMock,
          clearWatch: vi.fn(),
          getCurrentPosition: vi.fn(),
        },
        configurable: true,
        writable: true,
      });
    }

    const onLocationErrorMock = vi.fn();
    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    renderHook(() =>
      useBackgroundLocation('rider-123', true, onLocationErrorMock)
    );

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(webWatcherCallback).toBeDefined();

    // Trigger web geolocation watch errors
    await act(async () => { webWatcherCallback!({ code: 1, message: 'Web GPS failed' }); });
    await act(async () => { webWatcherCallback!({ code: 1, message: 'Web GPS failed' }); });
    await act(async () => { webWatcherCallback!({ code: 1, message: 'Web GPS failed' }); });

    expect(onLocationErrorMock).toHaveBeenCalledWith('Web GPS failed');
  });

  it('should restart web watcher on visibility change to visible', async () => {
    delete (window as Record<string, unknown>).Capacitor;

    const watchMock = vi.fn().mockReturnValue(77);
    const clearMock = vi.fn();

    if (typeof window !== 'undefined') {
      Object.defineProperty(window.navigator, 'geolocation', {
        value: {
          watchPosition: watchMock,
          clearWatch: clearMock,
          getCurrentPosition: vi.fn(),
        },
        configurable: true,
        writable: true,
      });
    }

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    const { unmount } = renderHook(() => useBackgroundLocation('rider-123', true));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(watchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(clearMock).toHaveBeenCalled();
    expect(watchMock).toHaveBeenCalledTimes(2);

    unmount();
  });

  it('native mode: visibility change must NOT start a second (web) writer', async () => {
    // beforeEach already sets Capacitor.isNativePlatform() -> true.
    const watchMock = vi.fn().mockReturnValue(55);
    if (typeof window !== 'undefined') {
      Object.defineProperty(window.navigator, 'geolocation', {
        value: {
          watchPosition: watchMock,
          clearWatch: vi.fn(),
          getCurrentPosition: vi.fn(),
        },
        configurable: true,
        writable: true,
      });
    }

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    const { unmount } = renderHook(() => useBackgroundLocation('rider-123', true, undefined, 'token-1'));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    // Native foreground service engaged and is the sole writer.
    expect(mockStartTracking).toHaveBeenCalled();

    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // The native service uploads on its own; a web watcher here would double-post
    // against the shared 12/min rider budget (429 -> offline -> native stop).
    expect(watchMock).not.toHaveBeenCalled();

    unmount();
  });

  it('should throttle client-side web location updates to at most once per 10 seconds', async () => {
    delete (window as Record<string, unknown>).Capacitor;

    let watchCallback: ((pos: GeolocationPosition) => void) | undefined;
    const watchMock = vi.fn().mockImplementation((success) => {
      watchCallback = success;
      return 123;
    });

    if (typeof window !== 'undefined') {
      Object.defineProperty(window.navigator, 'geolocation', {
        value: {
          watchPosition: watchMock,
          clearWatch: vi.fn(),
          getCurrentPosition: vi.fn(),
        },
        configurable: true,
        writable: true,
      });
    }

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
    const { updateLocation } = await import('@/app/actions/riderActions');
    const mockUpdateLocation = vi.mocked(updateLocation);

    renderHook(() => useBackgroundLocation('rider-123', true));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(watchMock).toHaveBeenCalled();
    expect(watchCallback).toBeDefined();

    // Trigger first position update at time = 10000 (10s > 10s throttle window)
    vi.spyOn(Date, 'now').mockReturnValue(10000);
    await act(async () => {
      watchCallback!({ coords: { latitude: 12.34, longitude: 56.78 } });
    });

    expect(mockUpdateLocation).toHaveBeenCalledTimes(1);
    expect(mockUpdateLocation).toHaveBeenLastCalledWith('', 'rider-123', 12.34, 56.78);

    // Trigger second position update rapidly at time = 12000 (2s elapsed). Should be throttled.
    vi.spyOn(Date, 'now').mockReturnValue(12000);
    await act(async () => {
      watchCallback!({ coords: { latitude: 12.35, longitude: 56.79 } });
    });

    expect(mockUpdateLocation).toHaveBeenCalledTimes(1); // Still 1

    // Trigger third position update at time = 21000 (11s elapsed since last update, which is > 10s). Should not be throttled.
    vi.spyOn(Date, 'now').mockReturnValue(21000);
    await act(async () => {
      watchCallback!({ coords: { latitude: 12.36, longitude: 56.80 } });
    });

    expect(mockUpdateLocation).toHaveBeenCalledTimes(2);
    expect(mockUpdateLocation).toHaveBeenLastCalledWith('', 'rider-123', 12.36, 56.80);
  });

  it('should skip writes smaller than the 25 m movement gate even after 10 s', async () => {
    delete (window as Record<string, unknown>).Capacitor;

    let watchCallback: ((pos: GeolocationPosition) => void) | undefined;
    const watchMock = vi.fn().mockImplementation((success) => {
      watchCallback = success;
      return 123;
    });

    if (typeof window !== 'undefined') {
      Object.defineProperty(window.navigator, 'geolocation', {
        value: {
          watchPosition: watchMock,
          clearWatch: vi.fn(),
          getCurrentPosition: vi.fn(),
        },
        configurable: true,
        writable: true,
      });
    }

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
    const { updateLocation } = await import('@/app/actions/riderActions');
    const mockUpdateLocation = vi.mocked(updateLocation);

    renderHook(() => useBackgroundLocation('rider-123', true));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(watchMock).toHaveBeenCalled();
    expect(watchCallback).toBeDefined();

    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValue(10000);
    await act(async () => {
      watchCallback!({ coords: { latitude: 24.8, longitude: 85.0 } });
    });
    expect(mockUpdateLocation).toHaveBeenCalledTimes(1);

    nowSpy.mockReturnValue(25000);
    await act(async () => {
      watchCallback!({ coords: { latitude: 24.8001, longitude: 85.0 } });
    });
    expect(mockUpdateLocation).toHaveBeenCalledTimes(1);

    nowSpy.mockReturnValue(40000);
    await act(async () => {
      watchCallback!({ coords: { latitude: 24.8005, longitude: 85.0 } });
    });
    expect(mockUpdateLocation).toHaveBeenCalledTimes(2);
  });

  it('HUNT-M14: should use CAPACITOR_SERVER_URL when window.location.origin is capacitor://localhost', async () => {
    const originalLocation = window.location;
    const originalEnv = process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL;
    try {
      process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL = 'https://test-deploy.vercel.app';
      // @ts-expect-error Mocking window.location for test
      delete window.location;
      window.location = new URL('capacitor://localhost') as unknown as Location;

      const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
      mockStartTracking.mockClear();
      renderHook(() => useBackgroundLocation('rider-123', true));

      await act(async () => {});
      await act(async () => { vi.advanceTimersByTime(1); });

      expect(mockStartTracking).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://test-deploy.vercel.app/api/rider/location',
        })
      );
    } finally {
      window.location = originalLocation;
      if (originalEnv === undefined) delete process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL;
      else process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL = originalEnv;
    }
  });

  it('TEMPLATE-DRIFT: hook file contains no hardcoded legacy brand strings and references CAPACITOR_SERVER_URL', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const hookPath = path.resolve(process.cwd(), 'src/hooks/useBackgroundLocation.ts');
    const content = fs.readFileSync(hookPath, 'utf8');
    expect(content).not.toMatch(new RegExp(['goo', 'drest-claude'].join('')));
    expect(content).toMatch(/CAPACITOR_SERVER_URL/);
  });

  it('TEMPLATE-DRIFT: Capacitor-local branch uses CAPACITOR_SERVER_URL when set', async () => {
    const originalEnv = process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL;
    const originalLocation = window.location;
    try {
      process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL = 'https://custom-deploy.vercel.app';
      // @ts-expect-error Mocking window.location for test
      delete window.location;
      window.location = new URL('capacitor://localhost') as unknown as Location;

      const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
      mockStartTracking.mockClear();
      const { unmount } = renderHook(() => useBackgroundLocation('rider-123', true));
      await act(async () => {});
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(mockStartTracking).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://custom-deploy.vercel.app/api/rider/location',
        })
      );
      unmount();
    } finally {
      window.location = originalLocation;
      if (originalEnv === undefined) delete process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL;
      else process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL = originalEnv;
    }
  });

  it('F12: counts server rejection as a consecutive error and surfaces it', async () => {
    delete (window as Record<string, unknown>).Capacitor;

    let watchCallback: ((pos: GeolocationPosition) => void) | undefined;
    const watchMock = vi.fn().mockImplementation((success) => {
      watchCallback = success;
      return 321;
    });

    if (typeof window !== 'undefined') {
      Object.defineProperty(window.navigator, 'geolocation', {
        value: {
          watchPosition: watchMock,
          clearWatch: vi.fn(),
          getCurrentPosition: vi.fn(),
        },
        configurable: true,
        writable: true,
      });
    }

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
    const { updateLocation } = await import('@/app/actions/riderActions');
    vi.mocked(updateLocation).mockResolvedValue({
      success: false,
      error: 'Location updates are throttled. Max 12 updates per minute.',
    });

    const { result } = renderHook(() =>
      useBackgroundLocation('rider-123', true, undefined, 'token-1')
    );

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(watchCallback).toBeDefined();

    await act(async () => {
      watchCallback!({ coords: { latitude: 24.8, longitude: 85.0 } } as GeolocationPosition);
    });

    expect(updateLocation).toHaveBeenCalledWith('token-1', 'rider-123', 24.8, 85.0);
    expect(result.current.geoError).toBe('Location updates are throttled. Max 12 updates per minute.');
  });

  it('F12 (review): an in-flight server write resolving after unmount does not surface an error', async () => {
    delete (window as Record<string, unknown>).Capacitor;

    let watchCallback: ((pos: GeolocationPosition) => void) | undefined;
    const watchMock = vi.fn().mockImplementation((success) => {
      watchCallback = success;
      return 654;
    });

    Object.defineProperty(window.navigator, 'geolocation', {
      value: {
        watchPosition: watchMock,
        clearWatch: vi.fn(),
        getCurrentPosition: vi.fn(),
      },
      configurable: true,
      writable: true,
    });

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
    const { updateLocation } = await import('@/app/actions/riderActions');
    const mockUpdateLocation = vi.mocked(updateLocation);

    let resolveWrite: (v: { success: boolean; error?: string }) => void = () => {};
    mockUpdateLocation.mockImplementationOnce(
      () => new Promise((resolve) => { resolveWrite = resolve; }),
    );

    const onLocationErrorMock = vi.fn();
    const { unmount } = renderHook(() =>
      useBackgroundLocation('rider-123', true, onLocationErrorMock, 'token-1')
    );

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    expect(watchCallback).toBeDefined();

    act(() => {
      watchCallback!({ coords: { latitude: 24.8, longitude: 85.0 } } as GeolocationPosition);
    });
    expect(mockUpdateLocation).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      resolveWrite({ success: false, error: 'late server failure' });
    });

    expect(onLocationErrorMock).not.toHaveBeenCalled();
  });

  // ─── lastFixAt (S2 / issue #7: freshness source for the Deliver tap) ──
  it('records lastFixAt when a native locationUpdate fix arrives', async () => {
    let updateListener: ((data: { lat: number; lng: number }) => void) | undefined;
    mockAddListener.mockImplementation((event: string, cb: typeof updateListener) => {
      if (event === 'locationUpdate') updateListener = cb;
      return Promise.resolve(undefined);
    });

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
    const { result } = renderHook(() => useBackgroundLocation('rider-123', true));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(updateListener).toBeDefined();

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(123_456);
    await act(async () => { updateListener!({ lat: 12.97, lng: 77.59 }); });
    nowSpy.mockRestore();

    expect(result.current.lastFixAt).toBe(123_456);
    expect(result.current.lastLat).toBe(12.97);
    expect(result.current.lastLng).toBe(77.59);
  });

  it('records lastFixAt when a web watcher fix arrives', async () => {
    delete (window as Record<string, unknown>).Capacitor;

    let watchCallback: ((pos: GeolocationPosition) => void) | undefined;
    const watchMock = vi.fn().mockImplementation((success: typeof watchCallback) => {
      watchCallback = success;
      return 456;
    });
    Object.defineProperty(window.navigator, 'geolocation', {
      value: { watchPosition: watchMock, clearWatch: vi.fn(), getCurrentPosition: vi.fn() },
      configurable: true,
    });

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
    const { result } = renderHook(() => useBackgroundLocation('rider-123', true));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(watchCallback).toBeDefined();

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(234_567);
    await act(async () => { watchCallback!({ coords: { latitude: 12.34, longitude: 56.78 } }); });
    nowSpy.mockRestore();

    expect(result.current.lastFixAt).toBe(234_567);
  });

  it('records lastFixAt when a one-shot getCurrentPosition resolves', async () => {
    delete (window as Record<string, unknown>).Capacitor;
    const getCurrentMock = vi.fn().mockImplementation((ok: (pos: GeolocationPosition) => void) => {
      ok({ coords: { latitude: 24.79, longitude: 85.01 } } as GeolocationPosition);
    });
    Object.defineProperty(window.navigator, 'geolocation', {
      value: { watchPosition: vi.fn(() => 1), clearWatch: vi.fn(), getCurrentPosition: getCurrentMock },
      configurable: true,
    });

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
    const { result } = renderHook(() => useBackgroundLocation('rider-123', true));

    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(1); });

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(345_678);
    await act(async () => { await result.current.getCurrentPosition(); });
    nowSpy.mockRestore();

    expect(result.current.lastFixAt).toBe(345_678);
    expect(result.current.lastLat).toBe(24.79);
    expect(result.current.lastLng).toBe(85.01);
  });
});
