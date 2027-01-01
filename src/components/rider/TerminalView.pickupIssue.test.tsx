import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const routerMocks = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }));
const actionMocks = vi.hoisted(() => ({
  verifyRiderPickupCode: vi.fn(),
  reportPickupIssue: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => routerMocks }));
vi.mock('@/app/actions/riderActions', () => ({
  verifyRiderPickupCode: actionMocks.verifyRiderPickupCode,
  reportPickupIssue: actionMocks.reportPickupIssue,
}));
vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
    a: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/rider/OrderBroadcast', () => ({
  default: () => <div data-testid="order-broadcast" />,
}));

import TerminalView from '@/components/rider/TerminalView';

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    friendly_id: 'FR-001',
    order_status: 'ready',
    customer_name: 'Alice',
    delivery_address: '123 Main St',
    distance_km: 2.5,
    rider_earning: 45,
    lat: 12.9716,
    lng: 77.5946,
    manual_dispatch: false,
    batch_id: null,
    batch_index: null,
    rider_accepted_at: '2026-12-28T10:00:00.000Z',
    pickup_otp_verified_at: null,
    rider_started_at: null,
    pickup_issue_at: null,
    ...overrides,
  };
}

function makeTerminal(
  activeOrders: ReturnType<typeof makeOrder>[],
  props: Partial<React.ComponentProps<typeof TerminalView>> = {},
) {
  return (
    <TerminalView
      riderId="rider-1"
      sessionToken="rider-tok"
      isOnline={true}
      geoError={null}
      stats={null}
      activeOrders={activeOrders}
      actionLoading={false}
      onToggleOnline={vi.fn()}
      onStartRiding={vi.fn()}
      onDelivered={vi.fn().mockResolvedValue({ success: true })}
      onAcceptBroadcast={vi.fn()}
      {...props}
    />
  );
}

function renderTerminal(
  activeOrders: ReturnType<typeof makeOrder>[],
  props: Partial<React.ComponentProps<typeof TerminalView>> = {},
) {
  return render(makeTerminal(activeOrders, props));
}

beforeEach(() => {
  vi.clearAllMocks();
  actionMocks.verifyRiderPickupCode.mockResolvedValue({ success: true, data: { orderIds: [] } });
  actionMocks.reportPickupIssue.mockResolvedValue({ success: true });
});

describe('TerminalView cannot-collect pickup issue action', () => {
  it('reports a held ready uncollected parcel and refreshes once per tap', async () => {
    const onPickupIssueReported = vi.fn();
    renderTerminal([makeOrder()], { onPickupIssueReported });

    const button = screen.getByRole('button', { name: /Cannot collect/i });
    fireEvent.click(button);

    await waitFor(() => {
      expect(actionMocks.reportPickupIssue).toHaveBeenCalledWith('rider-tok', 'order-1', 'rider-1');
    });
    await waitFor(() => {
      expect(onPickupIssueReported).toHaveBeenCalledTimes(1);
      expect(routerMocks.refresh).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the action inside a batch trip stop that is held ready and uncollected', () => {
    renderTerminal([
      makeOrder({ id: 'stop-1', batch_id: 'batch-1', batch_index: 1, order_status: 'ready' }),
      makeOrder({ id: 'stop-2', batch_id: 'batch-1', batch_index: 2, order_status: 'ready' }),
    ]);
    expect(screen.getAllByRole('button', { name: /Cannot collect/i })).toHaveLength(2);
  });

  it.each([
    ['already pickup-verified', { pickup_otp_verified_at: '2026-12-28T10:05:00.000Z' }],
    ['pickup already started', { rider_started_at: '2026-12-28T10:05:00.000Z' }],
    ['already flagged with a pickup issue', { pickup_issue_at: '2026-12-28T10:06:00.000Z' }],
    ['out for delivery', { order_status: 'out_for_delivery' }],
    ['preparing', { order_status: 'preparing' }],
    ['cancelled', { order_status: 'cancelled' }],
  ])('hides the action for a %s parcel', (_label, override) => {
    renderTerminal([makeOrder(override)]);
    expect(screen.queryByRole('button', { name: /Cannot collect/i })).not.toBeInTheDocument();
  });

  it('shows the server refusal and refreshes when the report requires a refresh', async () => {
    actionMocks.reportPickupIssue.mockResolvedValueOnce({
      success: false,
      refresh: true,
      error: 'This order is already collected or out for delivery. Refresh for the latest state.',
    });
    renderTerminal([makeOrder()]);

    fireEvent.click(screen.getByRole('button', { name: /Cannot collect/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/already collected or out for delivery/i);
    expect(routerMocks.refresh).toHaveBeenCalledTimes(1);
  });

  it('offers cannot-collect only on the uncollected ready stop after partial pickup, then renders the survivor solo after refresh', async () => {
    const onPickupIssueReported = vi.fn();
    const { rerender } = renderTerminal(
      [
        makeOrder({
          id: 'stop-1',
          batch_id: 'batch-1',
          batch_index: 1,
          order_status: 'out_for_delivery',
          pickup_otp_verified_at: '2026-12-28T10:05:00.000Z',
          rider_started_at: '2026-12-28T10:05:00.000Z',
        }),
        makeOrder({
          id: 'stop-2',
          batch_id: 'batch-1',
          batch_index: 2,
          order_status: 'ready',
        }),
      ],
      { onPickupIssueReported },
    );

    expect(screen.getByText('Batch Trip · 2 stops')).toBeInTheDocument();
    expect(screen.queryByTestId('report-pickup-issue-stop-1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('report-pickup-issue-stop-2'));
    await waitFor(() => {
      expect(actionMocks.reportPickupIssue).toHaveBeenCalledWith(
        'rider-tok',
        'stop-2',
        'rider-1',
      );
    });
    await waitFor(() => {
      expect(onPickupIssueReported).toHaveBeenCalledTimes(1);
      expect(routerMocks.refresh).toHaveBeenCalledTimes(1);
    });

    rerender(
      makeTerminal(
        [
          makeOrder({
            id: 'stop-1',
            friendly_id: 'FR-101',
            order_status: 'out_for_delivery',
            pickup_otp_verified_at: '2026-12-28T10:05:00.000Z',
            rider_started_at: '2026-12-28T10:05:00.000Z',
            batch_id: null,
            batch_index: null,
            lat: 19.2,
            lng: 72.9,
            rider_earning: 90,
          }),
        ],
        { onPickupIssueReported },
      ),
    );
    expect(screen.queryByText(/Batch Trip/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Stop \d of \d/i)).not.toBeInTheDocument();
    expect(screen.getByText('Active Delivery')).toBeInTheDocument();
    expect(screen.queryByTestId('report-pickup-issue-stop-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('report-pickup-issue-stop-2')).not.toBeInTheDocument();
  });
});
