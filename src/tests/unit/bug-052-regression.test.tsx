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

describe('BUG-052 native foreground-service leak', () => {
  let originalCapacitor: unknown;
  beforeEach(() => {
    vi.useFakeTimers();
    mockStartTracking.mockReset();
    mockStopTracking.mockReset();
    mockAddListener.mockReset();
    mockRemoveListener.mockReset();
    mockAddListener.mockResolvedValue(undefined);
    mockRemoveListener.mockResolvedValue(undefined);
    mockStopTracking.mockResolvedValue(undefined);
    if (typeof window !== 'undefined') {
      originalCapacitor = (window as Record<string, unknown>).Capacitor;
      (window as Record<string, unknown>).Capacitor = { isNativePlatform: () => true };
    }
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (typeof window !== 'undefined') {
      if (originalCapacitor !== undefined) (window as Record<string, unknown>).Capacitor = originalCapacitor;
      else delete (window as Record<string, unknown>).Capacitor;
    }
  });

  it('stops tracking even if rider goes offline while startTracking is pending', async () => {
    let resolveStart!: () => void;
    const pendingStart = new Promise<void>((resolve) => { resolveStart = resolve; });
    mockStartTracking.mockReturnValue(pendingStart);

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');

    const { rerender } = renderHook(
      ({ isOnline }) => useBackgroundLocation('rider-123', isOnline),
      { initialProps: { isOnline: true } }
    );

    await act(async () => { vi.advanceTimersByTime(0); });

    expect(mockStartTracking).toHaveBeenCalledTimes(1);
    expect(mockStopTracking).not.toHaveBeenCalled();

    // Rider goes offline while startTracking still pending (effect cleanup runs)
    await act(async () => {
      rerender({ isOnline: false });
    });

    // Pending start resolves AFTER cleanup
    await act(async () => {
      resolveStart();
      await pendingStart;
    });
    await act(async () => { vi.advanceTimersByTime(0); });

    expect(mockStopTracking).toHaveBeenCalledTimes(1);
  });

  it('also stops if unmounted while startTracking pending', async () => {
    let resolveStart!: () => void;
    const pendingStart = new Promise<void>((resolve) => { resolveStart = resolve; });
    mockStartTracking.mockReturnValue(pendingStart);

    const { useBackgroundLocation } = await import('@/hooks/useBackgroundLocation');
    const { unmount } = renderHook(() => useBackgroundLocation('rider-123', true));

    await act(async () => { vi.advanceTimersByTime(0); });
    expect(mockStartTracking).toHaveBeenCalled();

    unmount();

    await act(async () => {
      resolveStart();
      await pendingStart;
    });
    await act(async () => { vi.advanceTimersByTime(0); });

    expect(mockStopTracking).toHaveBeenCalled();
  });
});
