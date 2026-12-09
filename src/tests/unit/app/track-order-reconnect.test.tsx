import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import React from 'react';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({
  getOrderTrackingData: vi.fn(),
  cancelOrder: vi.fn(),
  sendHelpMessage: vi.fn(),
  // Latest props handed to the mocked OrderTracker — the rendered rider position.
  trackerProps: [] as Record<string, unknown>[],
}));

vi.mock('@/app/actions/trackActions', () => ({
  getOrderTrackingData: (...args: unknown[]) => mocks.getOrderTrackingData(...args),
}));
vi.mock('@/app/actions/orderActions', () => ({
  cancelOrder: mocks.cancelOrder,
  sendHelpMessage: mocks.sendHelpMessage,
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '11111111-1111-1111-1111-111111111111' }),
}));
// Header must render its rightSlot — the reconnecting indicator lives there.
vi.mock('@/components/Header', () => ({
  default: ({ rightSlot }: { rightSlot?: ReactNode }) => (
    <header data-testid="header">{rightSlot}</header>
  ),
}));
vi.mock('@/components/OrderTracker', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.trackerProps.push(props);
    return <div data-testid="tracker" />;
  },
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.HTMLProps<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import SingleOrderPage from '@/app/track/order/[id]/page';

const ORDER_ID = '11111111-1111-1111-1111-111111111111';

function successAt(lat: number, lng: number) {
  return {
    success: true as const,
    order: {
      id: ORDER_ID,
      order_status: 'out_for_delivery',
      payment_status: 'pending',
      items: [],
      friendly_id: '#1',
      total_amount: 100,
      payment_method: 'cod',
      customer_phone: '9000000000',
      delivery_address: 'x',
      created_at: '2026-10-12T11:00:00Z',
    },
    serverNow: '2026-10-12T12:00:00Z',
    riderLocation: {
      success: true as const,
      riderId: 'rider-1',
      location: { lat, lng },
      locationTs: '2026-10-12T12:00:00Z',
    },
    freeWindowSeconds: 30,
    deliveryCode: null,
    viewer: 'session' as const,
  };
}

/** First call loads the order; every later call follows `laterResult`. */
function mockPolls(laterResult: () => unknown) {
  let call = 0;
  mocks.getOrderTrackingData.mockImplementation(() => {
    call += 1;
    return call === 1 ? Promise.resolve(successAt(1, 1)) : Promise.resolve(laterResult());
  });
}

const trackerLocation = () =>
  (mocks.trackerProps.at(-1)?.riderLocationProp as { lat: number; lng: number } | null) ?? null;

const callCount = () => mocks.getOrderTrackingData.mock.calls.length;

// S6 (#6) — a failed tracking poll must not be dropped silently: the tracker
// shows a reconnecting indicator (distinct from the staleness badge) and
// retries on a short deterministic backoff until a poll succeeds again.
describe('track order page — failed polls reconnect visibly', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.trackerProps.length = 0;
    mocks.getOrderTrackingData.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.each([
    ['rate_limited', () => ({ success: false, reason: 'rate_limited' })],
    ['server_error', () => ({ success: false, reason: 'server_error' })],
    ['network failure', () => Promise.reject(new Error('fetch failed'))],
  ])('%s renders the reconnecting indicator', async (label, laterResult) => {
    expect(label).toBeTruthy();
    mockPolls(laterResult as () => unknown);

    render(<SingleOrderPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId('tracker-reconnecting')).toBeNull();

    // First unified-poll failure at the normal 10s cadence tick.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByTestId('tracker-reconnecting')).toBeInTheDocument();
    expect(screen.getByTestId('tracker-reconnecting').textContent).toContain('Reconnecting');
  });

  it('schedules an automatic retry with deterministic backoff (2s → 4s → 8s, capped)', async () => {
    mockPolls(() => ({ success: false, reason: 'rate_limited' }));

    render(<SingleOrderPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const callsAfterLoad = callCount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    const callsAfterFirstFailure = callCount();
    expect(callsAfterFirstFailure).toBe(callsAfterLoad + 1);

    // 2s backoff: retry fires well before the next 10s cadence tick.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(callCount()).toBe(callsAfterFirstFailure + 1);

    // 4s backoff after the second consecutive failure.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(callCount()).toBe(callsAfterFirstFailure + 2);

    // The 10s cadence tick at t=20 still fires on its own schedule.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_000);
    });
    expect(callCount()).toBe(callsAfterFirstFailure + 3);

    // 8s backoff from the third consecutive failure on (t=16 → t=24), capped.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(callCount()).toBe(callsAfterFirstFailure + 4);
  });

  it('a successful poll clears the indicator and restores live updates', async () => {
    let failures = 0;
    mocks.getOrderTrackingData.mockImplementation(() => {
      const call = callCount(); // 1-based: the in-flight call is already recorded
      if (call === 1) return Promise.resolve(successAt(1, 1));
      failures += 1;
      return failures === 1
        ? Promise.resolve({ success: false, reason: 'server_error' })
        : Promise.resolve(successAt(2, 2));
    });

    render(<SingleOrderPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(trackerLocation()).toEqual({ lat: 1, lng: 1 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByTestId('tracker-reconnecting')).toBeInTheDocument();

    // Backoff retry (2s) succeeds → indicator clears, position updates again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.queryByTestId('tracker-reconnecting')).toBeNull();
    expect(trackerLocation()).toEqual({ lat: 2, lng: 2 });
  });

  it('a delayed stale response never overwrites a newer rendered position', async () => {
    let releaseStale: ((value: ReturnType<typeof successAt>) => void) | null = null;
    let call = 0;
    mocks.getOrderTrackingData.mockImplementation(() => {
      call += 1;
      if (call === 1) return Promise.resolve(successAt(1, 1));
      if (call === 2) {
        // Slow poll started at t=10s — resolves only after a newer poll rendered.
        return new Promise((resolve) => {
          releaseStale = resolve;
        });
      }
      return Promise.resolve(successAt(2, 2));
    });

    render(<SingleOrderPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(trackerLocation()).toEqual({ lat: 1, lng: 1 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    }); // slow poll starts and hangs
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    }); // newer poll at the next cadence tick renders position 2
    expect(trackerLocation()).toEqual({ lat: 2, lng: 2 });

    await act(async () => {
      releaseStale?.(successAt(0, 0));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(trackerLocation()).toEqual({ lat: 2, lng: 2 });
  });

  it('normal cadence is unchanged: fresh polls every 10s while healthy', async () => {
    mockPolls(() => successAt(3, 3));

    render(<SingleOrderPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const callsAfterLoad = callCount();
    expect(screen.queryByTestId('tracker-reconnecting')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(callCount()).toBe(callsAfterLoad + 3);
    expect(screen.queryByTestId('tracker-reconnecting')).toBeNull();
  });
});
