import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import OrderTracker from '@/components/OrderTracker';

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: vi.fn().mockResolvedValue({ success: false }),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: vi.fn(() => ({ on: vi.fn(), subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })) })),
    removeChannel: vi.fn(),
  },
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

describe('OrderTracker ETA single source', () => {
  it('shows the stored eta_minutes prop while out for delivery', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        etaMinutesProp={22}
        orderLat={24.8}
        orderLng={85.02}
        disableInternalPolling
      />,
    );

    expect(screen.getByText('22')).toBeTruthy();
    expect(screen.getByText('Mins')).toBeTruthy();
  });

  it('hides the ETA box when no stored ETA is available', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        etaMinutesProp={null}
        orderLat={24.8}
        orderLng={85.02}
        disableInternalPolling
      />,
    );

    expect(screen.queryByText('Mins')).toBeNull();
  });

  it('hides the ETA box for Rapido deliveries', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        initialRapidoBookedAt={new Date().toISOString()}
        etaMinutesProp={22}
        orderLat={24.8}
        orderLng={85.02}
        disableInternalPolling
      />,
    );

    expect(screen.queryByText('22')).toBeNull();
  });
});
