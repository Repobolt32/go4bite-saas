import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import OrderTracker from '@/components/OrderTracker';
import type { CustomerUnavailableTrackerSummary } from '@/lib/customerUnavailable';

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
        ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => (
          <div {...rest}>{children}</div>
        ),
    },
  ),
  AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

function activeCase(
  alertState: CustomerUnavailableTrackerSummary['alertState'],
  overrides: Partial<CustomerUnavailableTrackerSummary> = {},
): CustomerUnavailableTrackerSummary {
  return {
    status: 'active',
    outcome: null,
    waitActive: true,
    waitStartedAt: '2027-01-01T10:00:00.000Z',
    waitExpiresAt: '2027-01-01T10:07:00.000Z',
    alertState,
    ...overrides,
  };
}

describe('OrderTracker customer-unavailable warning', () => {
  afterEach(() => cleanup());

  it('shows the active-wait warning with wait expiry and truthful alert state', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        orderLat={24.8}
        orderLng={85.02}
        customerUnavailable={activeCase('sent')}
        disableInternalPolling
      />,
    );

    expect(screen.getByTestId('tracker-customer-unavailable-warning')).toBeTruthy();
    expect(
      screen.getByTestId('tracker-customer-unavailable-alert-state').textContent,
    ).toContain('sent');
    expect(screen.getByTestId('tracker-customer-unavailable-warning').textContent).toContain(
      '3:37 pm',
    );
  });

  it.each([
    ['queued' as const, 'queued to send'],
    ['not_sent' as const, 'not sent'],
  ])('renders alert state %s truthfully as "%s"', (alertState, label) => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        orderLat={24.8}
        orderLng={85.02}
        customerUnavailable={activeCase(alertState)}
        disableInternalPolling
      />,
    );
    const state = screen.getByTestId('tracker-customer-unavailable-alert-state').textContent ?? '';
    expect(state).toContain(label);
    expect(state.toLowerCase()).not.toContain('read');
    expect(state.toLowerCase()).not.toContain('received');
  });

  it('hides the warning once the case is resolved or wait is no longer active', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        orderLat={24.8}
        orderLng={85.02}
        customerUnavailable={activeCase('sent', { status: 'resolved', waitActive: false })}
        disableInternalPolling
      />,
    );
    expect(screen.queryByTestId('tracker-customer-unavailable-warning')).toBeNull();
  });
});
