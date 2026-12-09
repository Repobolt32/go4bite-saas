import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import React from 'react';

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockGetRiderLocationForOrder: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: mocks.mockChannel,
    removeChannel: mocks.mockRemoveChannel,
  },
}));

vi.mock('@/components/LiveRiderMap', () => ({
  default: () => <div data-testid="mock-live-rider-map">Map</div>,
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: (...args: unknown[]) => mocks.mockGetRiderLocationForOrder(...args),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLProps<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import OrderTracker from '@/components/OrderTracker';

const RIDER = { lat: 24.7803, lng: 85.0071 };
const RECALIBRATING_HEADING = 'Recalibrating position';
const RECALIBRATING_BODY =
  "We're re-establishing the rider's live location — the map will catch up shortly.";

describe('OrderTracker recalibrating state (ADR-0001 / issue #11)', () => {
  const SERVER_T0 = Date.parse('2026-12-06T12:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.mockChannel.mockReturnValue({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('shows the ADR copy once server-derived fix age exceeds 90s, keeping the staleness pill', async () => {
    // Client clock 10 minutes behind the server: only a serverNow-corrected
    // clock makes the fix look 91s old rather than fresh.
    vi.setSystemTime(SERVER_T0 - 10 * 60 * 1000);

    render(
      <OrderTracker
        orderId="order-recal-1"
        initialStatus="out_for_delivery"
        orderLat={24.79}
        orderLng={85.02}
        serverNow={new Date(SERVER_T0).toISOString()}
        riderLocationProp={RIDER}
        locationTsProp={new Date(SERVER_T0 - 91_000).toISOString()}
        disableInternalPolling
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const card = screen.getByTestId('tracker-recalibrating');
    expect(card.textContent).toContain(RECALIBRATING_HEADING);
    expect(card.textContent).toContain(RECALIBRATING_BODY);
    // ADR D2: additive over the staleness pill, which stays rendered.
    expect(screen.getByTestId('rider-fix-age').textContent).toBe('Location updated 1 min ago');
    // The last trusted pin keeps rendering on the map.
    fireEvent.click(screen.getByTestId('show-map-button'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('mock-live-rider-map')).toBeTruthy();
  });

  it('does not show the recalibrating state while fix age is below 90s', async () => {
    vi.setSystemTime(SERVER_T0);

    render(
      <OrderTracker
        orderId="order-recal-2"
        initialStatus="out_for_delivery"
        orderLat={24.79}
        orderLng={85.02}
        serverNow={new Date(SERVER_T0).toISOString()}
        riderLocationProp={RIDER}
        locationTsProp={new Date(SERVER_T0 - 75_000).toISOString()}
        disableInternalPolling
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByTestId('tracker-recalibrating')).toBeNull();
    // 75s is still past the existing 60s staleness threshold.
    expect(screen.getByTestId('rider-fix-age').textContent).toBe('Location updated 1 min ago');
  });

  it('does not show the recalibrating state outside out_for_delivery', async () => {
    vi.setSystemTime(SERVER_T0);

    render(
      <OrderTracker
        orderId="order-recal-3"
        initialStatus="preparing"
        orderLat={24.79}
        orderLng={85.02}
        serverNow={new Date(SERVER_T0).toISOString()}
        riderLocationProp={RIDER}
        locationTsProp={new Date(SERVER_T0 - 5 * 60 * 1000).toISOString()}
        disableInternalPolling
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByTestId('tracker-recalibrating')).toBeNull();
  });

  it('does not show the recalibrating state for Rapido deliveries', async () => {
    vi.setSystemTime(SERVER_T0);

    render(
      <OrderTracker
        orderId="order-recal-4"
        initialStatus="out_for_delivery"
        orderLat={24.79}
        orderLng={85.02}
        initialRapidoBookedAt={new Date(SERVER_T0 - 15 * 60 * 1000).toISOString()}
        serverNow={new Date(SERVER_T0).toISOString()}
        riderLocationProp={RIDER}
        locationTsProp={new Date(SERVER_T0 - 5 * 60 * 1000).toISOString()}
        disableInternalPolling
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByTestId('tracker-recalibrating')).toBeNull();
  });

  it('does not show the recalibrating state before the first fix lands', async () => {
    vi.setSystemTime(SERVER_T0);

    render(
      <OrderTracker
        orderId="order-recal-5"
        initialStatus="out_for_delivery"
        orderLat={24.79}
        orderLng={85.02}
        serverNow={new Date(SERVER_T0).toISOString()}
        riderLocationProp={null}
        locationTsProp={null}
        disableInternalPolling
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByTestId('tracker-recalibrating')).toBeNull();
    expect(screen.getByText('Waiting for rider location...')).toBeTruthy();
  });

  it('clears the recalibrating state when a later poll advances locationTs', async () => {
    vi.setSystemTime(SERVER_T0);

    const props = {
      orderId: 'order-recal-6',
      initialStatus: 'out_for_delivery',
      orderLat: 24.79,
      orderLng: 85.02,
      serverNow: new Date(SERVER_T0).toISOString(),
      disableInternalPolling: true,
    };

    const { rerender } = render(
      <OrderTracker
        {...props}
        riderLocationProp={RIDER}
        locationTsProp={new Date(SERVER_T0 - 120_000).toISOString()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('tracker-recalibrating')).toBeTruthy();

    rerender(
      <OrderTracker
        {...props}
        riderLocationProp={{ lat: 24.785, lng: 85.012 }}
        locationTsProp={new Date(SERVER_T0 - 5_000).toISOString()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByTestId('tracker-recalibrating')).toBeNull();
    expect(screen.queryByTestId('rider-fix-age')).toBeNull();
  });

  it('detects the freeze from poll data and recovers on a later fresh poll', async () => {
    vi.setSystemTime(SERVER_T0);

    mocks.mockGetRiderLocationForOrder.mockResolvedValueOnce({
      success: true,
      riderId: 'rider-1',
      location: RIDER,
      locationTs: new Date(SERVER_T0 - 120_000).toISOString(),
    });

    render(
      <OrderTracker
        orderId="order-recal-7"
        initialStatus="out_for_delivery"
        orderLat={24.79}
        orderLng={85.02}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId('tracker-recalibrating')).toBeTruthy();

    mocks.mockGetRiderLocationForOrder.mockResolvedValueOnce({
      success: true,
      riderId: 'rider-1',
      location: { lat: 24.785, lng: 85.012 },
      locationTs: new Date(SERVER_T0).toISOString(),
    });

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByTestId('tracker-recalibrating')).toBeNull();
  });
});
