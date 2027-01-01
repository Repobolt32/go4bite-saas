import { render, screen, waitFor, within, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OrderRecord } from '@/types/orders';
import type { CancelledOrder, CancelledOrdersPage, CancelledReturn } from '@/lib/cancelledOrdersRead';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: vi.fn() }),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/app/actions/returnOtpActions', () => ({
  getOrderReturnOtp: vi.fn(() =>
    Promise.resolve({ success: true, data: { otp: null, expiresAt: null, attempts: 0, lockedUntil: null } }),
  ),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  acceptOrder: vi.fn(),
  markFoodReady: vi.fn(),
  dispatchOrder: vi.fn(),
  markDeliveredByOwner: vi.fn(),
  ownerConfirmDelivery: vi.fn(),
  cancelOrderByOwner: vi.fn(),
  toggleOnlineStatus: vi.fn(),
  combineAndDispatch: vi.fn(),
  combineHeldPair: vi.fn(),
  bookForRapido: vi.fn(),
  unbookRapido: vi.fn(),
  confirmFoodReturn: vi.fn(() => Promise.resolve({ success: true })),
  forceCloseReturn: vi.fn(() => Promise.resolve({ success: true })),
  getRiderInfoById: vi.fn(() => Promise.resolve(null)),
  getWeeklyRiderPayouts: vi.fn(() => Promise.resolve({ success: true, data: [] })),
}));

vi.mock('@/components/owner/RiderPanel', () => ({
  default: () => <div data-testid="rider-panel" />,
}));
vi.mock('@/components/owner/RapidoDispatch', () => ({
  default: () => <div />,
}));
vi.mock('@/components/owner/RiderPayoutsPanel', () => ({
  default: () => <div data-testid="rider-payouts" />,
}));
vi.mock('@/components/owner/RiderPayoutsPanel', () => ({
  default: () => <div data-testid="rider-payouts" />,
}));

import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { getOrderReturnOtp } from '@/app/actions/returnOtpActions';
import { confirmFoodReturn } from '@/app/actions/ownerActions';

function makeOrder(overrides: Partial<OrderRecord> & { id: string }): OrderRecord {
  return {
    friendly_id: `GO-${overrides.id.slice(0, 4)}`,
    order_status: 'preparing',
    total_amount: 250,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    items: [{ id: 'i1', name: 'Paneer', quantity: 1 }],
    customer_name: 'Test User',
    customer_phone: '9999999999',
    delivery_address: 'Test Address',
    lat: 24.8,
    lng: 85.0,
    rider_id: null,
    rider_phone: null,
    batch_id: null,
    distance_km: 2,
    duration_seconds: 600,
    prep_deadline: null,
    rider_accepted_at: null,
    food_ready_at: null,
    rider_started_at: null,
    delivered_at: null,
    rapido_booked_at: null,
    refund_status: null,
    payment_status: 'paid',
    payment_method: 'online',
    refunded_amount: null,
    cancellation_refund_amount: null,
    cancellation_stage: null,
    cancel_reason: null,
    customer_help_message: null,
    cancelled_by: null,
    deleted_at: null,
    restaurant_id: null,
    ...overrides,
  } as unknown as OrderRecord;
}

function makeCancelledOrder(overrides: Partial<OrderRecord> & { id: string }): CancelledOrder {
  return {
    ...makeOrder({ order_status: 'cancelled', ...overrides }),
    riders: { name: 'Rider X', phone: '9999999999' },
  } as unknown as CancelledOrder;
}

function makeCancelledPage(
  orders: CancelledOrder[],
  returns: Record<string, CancelledReturn> = {},
): CancelledOrdersPage {
  return {
    orders,
    linkedOrder: null,
    highlightedId: null,
    returns,
    query: '',
    page: 1,
    nextPage: null,
  };
}

function makePendingReturn(orderId: string): CancelledReturn {
  return {
    order_id: orderId,
    status: 'pending',
    created_at: new Date().toISOString(),
    confirmed_by: null,
    handed_back_at: null,
    force_closed_at: null,
    penalty_amount: null,
    penalty_reason: null,
  };
}

const fetchMock = vi.fn();
let pendingReturnIds: string[] = [];

describe('Pending returns in the Cancelled view (replaces the old Food Returns section)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pendingReturnIds = [];
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u === '/api/admin/pending-returns') {
        return { ok: true, status: 200, json: async () => ({ success: true, data: pendingReturnIds }) };
      }
      if (u.startsWith('/api/admin/dashboard-snapshot')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { penaltyCandidates: [], cancelledFingerprint: 'fp-0' },
          }),
        };
      }
      if (u.startsWith('/api/admin/orders/') && !u.startsWith('/api/admin/orders?')) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: { code: null } }) };
      }
      if (u.startsWith('/api/admin/riders/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { name: 'Rider X', phone: '9999999999', is_online: true } }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getOrderReturnOtp).mockResolvedValue({
      success: true,
      data: { otp: null, expiresAt: null, attempts: 0, lockedUntil: null },
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders a pending cancelled order with ReturnControl in the Cancelled tab, not on the active board', async () => {
    const cancelledId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    const cancelledOrder = makeCancelledOrder({ id: cancelledId });
    const activeOrder = makeOrder({ id: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb' });
    pendingReturnIds = [cancelledId];

    render(
      <OwnerDashboardClient
        initialOrders={[activeOrder]}
        initialOnlineStatus={true}
        initialCancelledData={makeCancelledPage([cancelledOrder], {
          [cancelledId]: makePendingReturn(cancelledId),
        })}
      />,
    );

    // Active Orders board has no Food Returns section and no ReturnControl.
    expect(screen.queryByText(/Food Returns/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Confirm food returned')).not.toBeInTheDocument();
    expect(screen.getByText('Current Orders (1)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Cancelled' }));

    const card = await screen.findByTestId('cancelled-order-card');
    expect(card).toHaveAttribute('data-case', '1');
    expect(card).toHaveTextContent('RETURN PENDING');
    expect(within(card).getByText('Confirm food returned')).toBeInTheDocument();
    expect(within(card).getByText('Confirm with penalty')).toBeInTheDocument();
    expect(within(card).getByText(/Rider: Rider X \(9999999999\) • Returning items/)).toBeInTheDocument();
    expect(getOrderReturnOtp).toHaveBeenCalledWith(cancelledId);
  });

  it('shows the current Return Code with countdown, attempts, and hides it when no OTP exists', async () => {
    const future = new Date(Date.now() + 45_000).toISOString();
    vi.mocked(getOrderReturnOtp).mockResolvedValue({
      success: true,
      data: { otp: '123456', expiresAt: future, attempts: 1, lockedUntil: null },
    });
    const cancelledId = 'cccccccc-cccc-4ccc-cccc-cccccccccccc';
    const cancelledOrder = makeCancelledOrder({ id: cancelledId });

    render(
      <OwnerDashboardClient
        initialOrders={[]}
        initialOnlineStatus={true}
        initialCancelledData={makeCancelledPage([cancelledOrder], {
          [cancelledId]: makePendingReturn(cancelledId),
        })}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Cancelled' }));

    const panel = await screen.findByTestId('return-otp-panel');
    expect(within(panel).getByText('Return Code:')).toBeInTheDocument();
    expect(await within(panel).findByText('123456')).toBeInTheDocument();
    expect(within(panel).getByText(/Wrong attempts: 1/)).toBeInTheDocument();
    expect(within(panel).getByText(/^\d+s$/)).toBeInTheDocument();
  });

  it('resolves a pending return from the cancelled card and refreshes cancelled data', async () => {
    const cancelledId = 'dddddddd-dddd-4ddd-dddd-dddddddddddd';
    const cancelledOrder = makeCancelledOrder({ id: cancelledId });
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u === '/api/admin/pending-returns') {
        return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
      }
      if (u.startsWith('/api/admin/orders?view=cancelled')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: makeCancelledPage([cancelledOrder], {
              [cancelledId]: { ...makePendingReturn(cancelledId), status: 'returned', confirmed_by: 'owner' },
            }),
          }),
        };
      }
      if (u.startsWith('/api/admin/dashboard-snapshot')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { penaltyCandidates: [], cancelledFingerprint: 'fp-1' } }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });

    render(
      <OwnerDashboardClient
        initialOrders={[]}
        initialOnlineStatus={true}
        initialCancelledData={makeCancelledPage([cancelledOrder], {
          [cancelledId]: makePendingReturn(cancelledId),
        })}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Cancelled' }));
    fireEvent.click(await screen.findByText('Confirm food returned'));

    await waitFor(() => expect(confirmFoodReturn).toHaveBeenCalledWith(cancelledId, {}));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/admin/orders?view=cancelled')),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(screen.queryByText('Confirm food returned')).not.toBeInTheDocument(),
    );
  });

  it('keeps the pending-return advisory poll running but never renders ReturnControl on an active kitchen card', async () => {
    const activeId = 'eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee';
    pendingReturnIds = [activeId];

    render(
      <OwnerDashboardClient
        initialOrders={[makeOrder({ id: activeId })]}
        initialOnlineStatus={true}
      />,
    );

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/admin/pending-returns', expect.anything()),
    );
    expect(screen.getByText('Current Orders (1)')).toBeInTheDocument();
    expect(screen.queryByText(/Food Returns/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Confirm food returned')).not.toBeInTheDocument();
  });
});
