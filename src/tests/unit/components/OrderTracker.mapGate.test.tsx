import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import OrderTracker from '@/components/OrderTracker';

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockGetRiderLocationForOrder: vi.fn().mockResolvedValue(null),
  mapMounts: 0,
  mapProps: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/supabase', () => ({
  supabase: { channel: mocks.mockChannel, removeChannel: mocks.mockRemoveChannel },
}));

vi.mock('@/lib/distance', () => ({
  calculateETA: vi.fn().mockReturnValue(15),
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: mocks.mockGetRiderLocationForOrder,
}));

vi.mock('@/components/LiveRiderMap', async () => {
  const React = await import('react');
  const MockLiveRiderMap = (props: Record<string, unknown>) => {
    React.useEffect(() => {
      mocks.mapMounts += 1;
    }, []);
    mocks.mapProps.push(props);
    return React.createElement('div', { 'data-testid': 'live-rider-map' });
  };
  return { default: MockLiveRiderMap };
});

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLProps<HTMLDivElement>) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: React.HTMLProps<HTMLButtonElement>) => <button {...props}>{children}</button>,
    span: ({ children, ...props }: React.HTMLProps<HTMLSpanElement>) => <span {...props}>{children}</span>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

describe('OrderTracker — map tap-to-load gate (cost fix)', () => {
  beforeEach(() => {
    mocks.mockChannel.mockReturnValue({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() });
    mocks.mapMounts = 0;
    mocks.mapProps.length = 0;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('GATE-1: does not mount the live map before the customer taps', async () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        orderLat={24.8}
        orderLng={85.02}
        disableInternalPolling
      />
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.queryByTestId('live-rider-map')).toBeNull();
    expect(mocks.mapMounts).toBe(0);
  });

  it('GATE-2: tapping Show Live Map reveals the map exactly once and removes the button', async () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        orderLat={24.8}
        orderLng={85.02}
        disableInternalPolling
      />
    );

    fireEvent.click(screen.getByTestId('show-map-button'));

    expect(await screen.findByTestId('live-rider-map')).toBeInTheDocument();
    expect(screen.queryByTestId('show-map-button')).toBeNull();
    expect(mocks.mapMounts).toBe(1);
  });

  it('GATE-3: hides the recenter button until the map is revealed', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        orderLat={24.8}
        orderLng={85.02}
        riderLocationProp={{ lat: 24.801, lng: 85.021 }}
        disableInternalPolling
      />
    );

    expect(screen.queryByTitle('Recenter Map')).toBeNull();
    fireEvent.click(screen.getByTestId('show-map-button'));
    expect(screen.getByTitle('Recenter Map')).toBeInTheDocument();
  });

  it('GATE-4: forwards order coords, route polyline, and rider fix to the map after reveal', async () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        orderLat={24.8}
        orderLng={85.02}
        routePolyline="poly_abc"
        riderLocationProp={{ lat: 24.801, lng: 85.021 }}
        disableInternalPolling
      />
    );

    fireEvent.click(screen.getByTestId('show-map-button'));
    await screen.findByTestId('live-rider-map');

    expect(
      mocks.mapProps.some(
        (p) =>
          p.orderLat === 24.8 &&
          p.orderLng === 85.02 &&
          p.routePolyline === 'poly_abc' &&
          p.riderLat === 24.801 &&
          p.riderLng === 85.021 &&
          p.recenterSignal === 0
      )
    ).toBe(true);
  });

  it('GATE-5: keeps the map mounted across prop changes after reveal (no re-bill)', async () => {
    const { rerender } = render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        orderLat={24.8}
        orderLng={85.02}
        disableInternalPolling
      />
    );
    fireEvent.click(screen.getByTestId('show-map-button'));
    await screen.findByTestId('live-rider-map');
    expect(mocks.mapMounts).toBe(1);

    rerender(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        orderLat={24.8}
        orderLng={85.02}
        riderLocationProp={{ lat: 24.79, lng: 85.01 }}
        disableInternalPolling
      />
    );

    expect(screen.getByTestId('live-rider-map')).toBeInTheDocument();
    expect(mocks.mapMounts).toBe(1);
  });

  it('GATE-6: cancelled order shows no gate button and no map', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="cancelled"
        orderLat={24.8}
        orderLng={85.02}
        disableInternalPolling
      />
    );

    expect(screen.getByText('ORDER CANCELLED')).toBeInTheDocument();
    expect(screen.queryByTestId('show-map-button')).toBeNull();
    expect(screen.queryByTestId('live-rider-map')).toBeNull();
    expect(mocks.mapMounts).toBe(0);
  });

  it('GATE-7: floating Cancel Order stays reachable before the map is revealed', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        disableInternalPolling
      />
    );

    expect(screen.getByTestId('show-map-button')).toBeInTheDocument();
    expect(screen.getByTestId('floating-cancel-button')).toBeInTheDocument();
  });

  it('GATE-8: waiting chip still communicates rider status before reveal', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        orderLat={24.8}
        orderLng={85.02}
        disableInternalPolling
      />
    );

    expect(screen.getByText(/Waiting for rider location/i)).toBeInTheDocument();
    expect(screen.queryByTestId('live-rider-map')).toBeNull();
  });
});
