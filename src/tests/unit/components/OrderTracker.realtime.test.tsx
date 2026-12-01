import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';
import OrderTracker from '@/components/OrderTracker';

const hoisted = vi.hoisted(() => ({
  getRiderLocationForOrder: vi.fn(),
  channel: vi.fn(),
  removeChannel: vi.fn(),
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: hoisted.getRiderLocationForOrder,
}));

vi.mock('@/lib/supabase', () => ({
  supabase: { channel: hoisted.channel, removeChannel: hoisted.removeChannel },
}));

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: () =>
        ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) =>
          <div {...rest}>{children}</div>,
    },
  ),
  AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

describe('OrderTracker rider tracking source (P1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getRiderLocationForOrder.mockResolvedValue({ success: false });
  });

  it('does not subscribe to the anon rider_locations realtime stream', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        riderIdProp="rider-123"
        orderLat={24.8}
        orderLng={85.02}
        disableInternalPolling
      />,
    );

    expect(hoisted.channel).not.toHaveBeenCalled();
  });

  it('renders the rider dot and live status from the server-action poll prop', async () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        orderLat={24.8}
        orderLng={85.02}
        riderLocationProp={{ lat: 24.801, lng: 85.021 }}
        locationTsProp={new Date().toISOString()}
        disableInternalPolling
      />,
    );

    fireEvent.click(screen.getByTestId('show-map-button'));
    expect(await screen.findByTestId('live-rider-map')).toBeTruthy();
    expect(screen.getByText('Live Sync: Active')).toBeTruthy();
  });

  it('keeps polling when no realtime subscription exists', async () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        orderLat={24.8}
        orderLng={85.02}
      />,
    );

    await vi.waitFor(() => {
      expect(hoisted.getRiderLocationForOrder).toHaveBeenCalledWith('order-1');
    });
    expect(hoisted.channel).not.toHaveBeenCalled();
  });
});
