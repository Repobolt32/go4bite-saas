import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OrderRecord } from '@/types/orders';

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
  getOrderReturnOtp: vi.fn(() => Promise.resolve({ success: true, data: { otp: null, expiresAt: null, attempts: 0, lockedUntil: null } })),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  acceptOrder: vi.fn(),
  markFoodReady: vi.fn(),
  dispatchOrder: vi.fn(),
  markDeliveredByOwner: vi.fn(),
  toggleOnlineStatus: vi.fn(),
  combineAndDispatch: vi.fn(),
  combineHeldPair: vi.fn(),
  bookForRapido: vi.fn(),
  unbookRapido: vi.fn(),
  confirmFoodReturn: vi.fn(),
  forceCloseReturn: vi.fn(),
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
vi.mock('@/components/owner/PlanUsageBanner', () => ({
  default: () => null,
}));

import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { getOrderReturnOtp } from '@/app/actions/returnOtpActions';

function makeOrder(overrides: Partial<OrderRecord> & { id: string }): OrderRecord {
  return {
    friendly_id: `GO-${overrides.id.slice(0, 4)}`,
    order_status: 'cancelled',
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

const fetchMock = vi.fn();
let pendingReturnIds: string[] = [];

describe('PendingReturns — Food Returns section + kitchen wiring', () => {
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
            data: { penaltyCandidates: [], usage: null },
          }),
        };
      }
      if (u.startsWith('/api/admin/orders/') && !u.startsWith('/api/admin/orders?')) {
        // Pickup-code lookup or other per-order GET — fail closed (no code).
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
    vi.mocked(getOrderReturnOtp).mockResolvedValue({ success: true, data: { otp: null, expiresAt: null, attempts: 0, lockedUntil: null } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('given pendingReturnIds contains a cancelled order, Food Returns section renders with ReturnControl', async () => {
    const orderA = makeOrder({ id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', order_status: 'cancelled' });
    pendingReturnIds = [orderA.id];

    render(<OwnerDashboardClient initialOrders={[orderA]} initialOnlineStatus={true} />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(await screen.findByText(/Food Returns/i)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`Food Returns \\(${1}\\)`))).toBeInTheDocument();
    expect(screen.getByText('Rider returning order')).toBeInTheDocument();
    expect(screen.getByText('Confirm food returned')).toBeInTheDocument();
  });

  it('Kitchen cards receive hasPendingReturn — exactly 2 ReturnControls (Kitchen + Food Returns)', async () => {
    const orderB = makeOrder({ id: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb', order_status: 'preparing' });
    pendingReturnIds = [orderB.id];

    render(<OwnerDashboardClient initialOrders={[orderB]} initialOnlineStatus={true} />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(await screen.findByText(/Food Returns/i)).toBeInTheDocument();
    expect(screen.getByText(/Kitchen/i)).toBeInTheDocument();

    // Exactly 2 ReturnControls: one in Kitchen section, one in Food Returns section.
    expect(screen.getAllByText('Confirm food returned')).toHaveLength(2);

    const kitchenSection = screen.getByText(/Kitchen/i).closest('section') as HTMLElement;
    const foodReturnsSection = screen.getByText(/Food Returns/i).closest('section') as HTMLElement;
    expect(within(kitchenSection).getByText('Confirm food returned')).toBeInTheDocument();
    expect(within(foodReturnsSection).getByText('Confirm food returned')).toBeInTheDocument();
  });

  it('showReturnOtp: Food Returns card renders Return Code 123456 when getOrderReturnOtp returns it', async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    vi.mocked(getOrderReturnOtp).mockResolvedValue({
      success: true,
      data: { otp: '123456', expiresAt: future, attempts: 1, lockedUntil: null },
    });
    const orderA = makeOrder({ id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', order_status: 'cancelled' });
    const orderC = makeOrder({ id: 'cccccccc-cccc-4ccc-cccc-cccccccccccc', order_status: 'preparing' });
    // Only orderA is a pending return — so only its Food Returns card has showReturnOtp.
    pendingReturnIds = [orderA.id];

    render(<OwnerDashboardClient initialOrders={[orderA, orderC]} initialOnlineStatus={true} />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // ReturnOtpPanel polls — wait for code to appear
    expect(await screen.findByText('123456')).toBeInTheDocument();
    expect(screen.getByText('Return Code')).toBeInTheDocument();
    // attempts rendered
    expect(screen.getByText(/Wrong attempts: 1/)).toBeInTheDocument();

    // Kitchen cards without showReturnOtp must not render the code heading — only Food Returns should.
    // OrderC is in Kitchen without hasPendingReturn, so its card has no Return Code at all.
    const kitchenSection = screen.getByText(/Kitchen/i).closest('section') as HTMLElement;
    // Kitchen cards (orderC) should not contain 123456 in this DOM snapshot if only pendingReturn card renders it
    // But Food Returns section also contains 123456 — verify scoped: Food Returns has the code, Kitchen does not.
    const foodReturnsSection = screen.getByText(/Food Returns/i).closest('section') as HTMLElement;
    expect(within(foodReturnsSection).getByText('123456')).toBeInTheDocument();
    expect(within(kitchenSection).queryByText('123456')).not.toBeInTheDocument();
  });
});
