import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockOn: vi.fn(),
  mockSubscribe: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockFetch: vi.fn(),
  printReceipt: vi.fn().mockResolvedValue({ ok: true }),
  acceptOrder: vi.fn().mockResolvedValue({ success: true }),
  bookForRapido: vi.fn().mockResolvedValue({ success: true }),
  unbookRapido: vi.fn().mockResolvedValue({ success: true }),
  createRapidoDropUrl: vi.fn(),
  cancelOrderByOwner: vi.fn(),
  ownerConfirmDelivery: vi.fn(),
  getRiderInfoById: vi.fn(),
  canPrint: vi.fn(() => false),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: mocks.mockChannel,
    removeChannel: mocks.mockRemoveChannel,
  },
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: 'div',
    button: 'button',
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,QRDATA'),
  },
}));

vi.mock('@/app/actions/rapidoDropActions', () => ({
  createRapidoDropUrl: mocks.createRapidoDropUrl,
}));

vi.mock('@/app/actions/ownerActions', () => ({
  acceptOrder: mocks.acceptOrder,
  markFoodReady: vi.fn().mockResolvedValue({ success: true }),
  dispatchOrder: vi.fn().mockResolvedValue({ success: true }),
  markDeliveredByOwner: vi.fn().mockResolvedValue({ success: true }),
  ownerConfirmDelivery: mocks.ownerConfirmDelivery,
  cancelOrderByOwner: mocks.cancelOrderByOwner,
  bookForRapido: mocks.bookForRapido,
  unbookRapido: mocks.unbookRapido,
  toggleOnlineStatus: vi.fn().mockResolvedValue({ success: true, data: { online_status: true } }),
  getRestaurantSettings: vi.fn().mockResolvedValue({
    success: true,
    data: { online_status: true, prep_time_minutes: 20, auto_reject_minutes: 5 },
  }),
  getWeeklyRiderPayouts: vi.fn().mockResolvedValue([]),
  getRiderInfoById: mocks.getRiderInfoById,
}));



vi.mock('@/lib/printing/client', () => ({
  printReceipt: mocks.printReceipt,
  canPrint: mocks.canPrint,
  PRINT_SKIPPED: 'PRINT_SKIPPED_NO_ELECTRON',
}));

import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { toOrderRecord } from '@/types/orders';
import type { OrderRow } from '@/types/orders';

const mockConfirmedOrder = {
  id: '00000000-0000-0000-0000-000000000001',
  friendly_id: '#1001',
  customer_name: 'Test Customer',
  customer_phone: '9876543210',
  delivery_address: '123 Test St',
  order_status: 'confirmed',
  payment_status: 'paid',
  payment_method: 'online',
  total_amount: 500,
  items: [{ name: 'Test Item', quantity: 2, price: 250 }],
  created_at: '2026-05-19T10:00:00Z',
  updated_at: '2026-05-19T10:00:00Z',
  batch_id: null,
  delivery_coordinates: null,
  distance_km: null,
  duration_seconds: null,
  eta_last_updated: null,
  eta_minutes: null,
  lat: null,
  lng: null,
  latest_lat: null,
  latest_lng: null,
  last_location_timestamp: null,
  razorpay_order_id: 'order_test_123',
  razorpay_payment_id: 'pay_test_123',
  rider_id: null,
  rider_phone: null,
  rider_accepted_at: null,
  rider_earning: null,
  rider_started_at: null,
  tracking_url: null,
  delivered_at: null,
  accepted_at: null,
  prep_deadline: null,
  food_ready_at: null,
} as unknown as OrderRow;

let snapshotOverrides: Record<string, unknown> = {};

describe('OwnerDashboardClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    snapshotOverrides = {};
    mocks.mockChannel.mockReturnValue({
      on: mocks.mockOn.mockReturnThis(),
      subscribe: mocks.mockSubscribe,
    });
    mocks.ownerConfirmDelivery.mockResolvedValue({ success: true });
    mocks.cancelOrderByOwner.mockResolvedValue({ success: true, data: { id: '0', warnings: [] } });
    mocks.bookForRapido.mockResolvedValue({ success: true });
    mocks.unbookRapido.mockResolvedValue({ success: true });
    mocks.createRapidoDropUrl.mockResolvedValue({
      success: true,
      data: {
        url: 'https://app.example.com/drop/token-abc',
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      },
    });
    mocks.getRiderInfoById.mockResolvedValue(null);
    const emptyOk = (data: unknown) => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data }),
    });
    mocks.mockFetch.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u === '/api/admin/pending-returns') {
        return emptyOk((snapshotOverrides.pendingReturnIds as string[] | undefined) ?? []);
      }
      if (u.startsWith('/api/admin/dashboard-snapshot')) {
        return emptyOk({
          orders: [],
          recommendations: [],
          lostBatchAlerts: [],
          pendingReturnIds: [],
          penaltyCandidates: [],
          ...snapshotOverrides,
        });
      }
      if (u.startsWith('/api/admin/orders/') && !u.startsWith('/api/admin/orders?')) {
        return emptyOk({ code: null });
      }
      if (u.startsWith('/api/admin/riders/')) {
        return emptyOk({ name: 'Rider X', phone: '9999999999', is_online: true });
      }
      return emptyOk([]);
    });
    vi.stubGlobal('prompt', vi.fn());
    vi.stubGlobal('fetch', mocks.mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders payment, customer contact, total, and accept action for confirmed orders', () => {
    const order = toOrderRecord(mockConfirmedOrder);

    render(<OwnerDashboardClient initialOrders={[order]} initialOnlineStatus={true} />);

    expect(screen.getByText('Test Customer')).toBeInTheDocument();
    expect(screen.getByText('PAID')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '9876543210' })).toHaveAttribute('href', 'tel:9876543210');
    expect(screen.getByText('INR 500')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /accept/i })).toBeInTheDocument();
  });

  it('should show empty kitchen state when no active orders', () => {
    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);

    expect(screen.getByText('No active orders in kitchen')).toBeDefined();
  });

  it('should render online toggle', () => {
    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);

    expect(screen.getByText('ONLINE')).toBeDefined();
  });

  it('does not auto-print KOT after a successful accept (manual print only)', async () => {
    const order = toOrderRecord(mockConfirmedOrder);
    render(<OwnerDashboardClient initialOrders={[order]} initialOnlineStatus={true} />);
    fireEvent.click(screen.getByRole('button', { name: /accept/i }));
    await waitFor(() =>
      expect(mocks.acceptOrder).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000001')
    );
    expect(mocks.printReceipt).not.toHaveBeenCalled();
  });

  it('prints KOT when the KOT button is clicked', async () => {
    mocks.canPrint.mockReturnValue(true);
    const order = toOrderRecord(mockConfirmedOrder);
    render(<OwnerDashboardClient initialOrders={[order]} initialOnlineStatus={true} />);
    fireEvent.click(await screen.findByRole('button', { name: /kot/i }));
    await waitFor(() =>
      expect(mocks.printReceipt).toHaveBeenCalledWith('kot', '00000000-0000-0000-0000-000000000001')
    );
  });

  it('hides the KOT button when printing is not available (web browser)', async () => {
    mocks.canPrint.mockReturnValue(false);
    const order = toOrderRecord(mockConfirmedOrder);
    render(<OwnerDashboardClient initialOrders={[order]} initialOnlineStatus={true} />);
    await waitFor(() => expect(mocks.canPrint).toHaveBeenCalled());
    expect(screen.queryByText('KOT')).not.toBeInTheDocument();
  });

  describe('owner delivery override', () => {
    const overrideOrderId = '00000000-0000-0000-0000-000000000099';
    const dispatchedOrder = () =>
      toOrderRecord({
        ...mockConfirmedOrder,
        id: overrideOrderId,
        order_status: 'out_for_delivery',
        rider_id: 'rider-uuid-1234',
      } as unknown as OrderRow);

    const renderDashboard = (order = dispatchedOrder(), pendingReturnIds: string[] = []) => {
      snapshotOverrides = { pendingReturnIds };
      return render(
        <ToastProvider>
          <OwnerDashboardClient initialOrders={[order]} initialOnlineStatus={true} />
        </ToastProvider>
      );
    };

    it('does nothing when the reason prompt is cancelled', async () => {
      vi.mocked(window.prompt).mockReturnValueOnce(null);
      renderDashboard();

      fireEvent.click(await screen.findByRole('button', { name: /Override/i }));

      await waitFor(() => expect(window.prompt).toHaveBeenCalled());
      expect(mocks.ownerConfirmDelivery).not.toHaveBeenCalled();
      expect(screen.queryByText(/Give a short reason/i)).not.toBeInTheDocument();
    });

    it('rejects a reason shorter than 3 characters after trimming', async () => {
      vi.mocked(window.prompt).mockReturnValueOnce('  no  ');
      renderDashboard();

      fireEvent.click(await screen.findByRole('button', { name: /Override/i }));

      expect(
        await screen.findByText(/Give a short reason \(3–500 characters\)/i)
      ).toBeInTheDocument();
      expect(mocks.ownerConfirmDelivery).not.toHaveBeenCalled();
    });

    it('surfaces the server error inline when the override fails', async () => {
      vi.mocked(window.prompt).mockReturnValueOnce('rider stuck at door');
      mocks.ownerConfirmDelivery.mockResolvedValueOnce({ success: false, error: 'x' });
      renderDashboard();

      fireEvent.click(await screen.findByRole('button', { name: /Override/i }));

      expect(await screen.findByText('Override failed: x')).toBeInTheDocument();
      expect(mocks.ownerConfirmDelivery).toHaveBeenCalledWith(overrideOrderId, 'rider stuck at door');
    });

    it('marks the order delivered with audit fields and calls the action with the trimmed reason', async () => {
      vi.mocked(window.prompt).mockReturnValueOnce('  rider stuck at door  ');
      renderDashboard(dispatchedOrder(), [overrideOrderId]);

      // After the initial poll the order is also rendered in Food Returns, so
      // its delivered state stays observable after it leaves the dispatched list.
      fireEvent.click((await screen.findAllByRole('button', { name: /Override/i }))[0]);

      await waitFor(() =>
        expect(mocks.ownerConfirmDelivery).toHaveBeenCalledWith(
          overrideOrderId,
          'rider stuck at door'
        )
      );

      const badge = await screen.findByText(/Owner override/i);
      expect(badge).toHaveAttribute('title', 'rider stuck at door');
      expect(badge.textContent).toContain('rider stuck at door');
      expect(screen.queryByText(/Out for Delivery \(\d+\)/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Override/i })).not.toBeInTheDocument();
    });
  });

  describe('owner active-order cancellation', () => {
    it('clears batch_id on a surviving sibling and refreshes orders when a batched order is cancelled', async () => {
      const orderA = toOrderRecord({
        ...mockConfirmedOrder,
        id: '00000000-0000-0000-0000-000000000011',
        friendly_id: '#1011',
        customer_name: 'Batched A',
        order_status: 'ready',
        rider_id: 'rider-1',
        batch_id: 'batch-1',
        batch_index: 1,
      } as unknown as OrderRow);
      const orderB = toOrderRecord({
        ...mockConfirmedOrder,
        id: '00000000-0000-0000-0000-000000000012',
        friendly_id: '#1012',
        customer_name: 'Batched B',
        order_status: 'ready',
        rider_id: 'rider-1',
        batch_id: 'batch-1',
        batch_index: 2,
      } as unknown as OrderRow);
      const refreshedB = { ...orderB, batch_id: null, batch_index: null, rider_earning: 45 };

      mocks.mockFetch.mockImplementation(async (url: string) => {
        const u = String(url);
        if (u.startsWith('/api/admin/riders/')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { name: 'Rider X', phone: '9999999999', is_online: false } }),
          };
        }
        if (u === '/api/admin/orders' || u.startsWith('/api/admin/orders?')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: [refreshedB] }),
          };
        }
        if (u.startsWith('/api/admin/dashboard-snapshot')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { orders: [], recommendations: [], lostBatchAlerts: [], pendingReturnIds: [], penaltyCandidates: [] },
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
      });

      mocks.cancelOrderByOwner.mockResolvedValueOnce({
        success: true,
        data: { id: orderA.id, batch_id: 'batch-1', payment_status: 'requires_refund', warnings: [] },
      });

      render(
        <ToastProvider>
          <OwnerDashboardClient initialOrders={[orderA, orderB]} initialOnlineStatus={true} />
        </ToastProvider>,
      );

      expect(await screen.findAllByText(/Rider offline — trip won’t dispatch/i)).toHaveLength(2);

      const cancelButtons = screen.getAllByRole('button', { name: 'Cancel order' });
      fireEvent.click(cancelButtons[0]);
      fireEvent.change(screen.getByRole('textbox', { name: 'Cancellation reason' }), {
        target: { value: 'Oven failed' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' }));

      await waitFor(() =>
        expect(mocks.cancelOrderByOwner).toHaveBeenCalledWith(orderA.id, 'Oven failed'),
      );
      await waitFor(() => expect(screen.queryByText('Batched A')).not.toBeInTheDocument());
      await waitFor(() =>
        expect(screen.queryByText(/Rider offline — trip won’t dispatch/i)).not.toBeInTheDocument(),
      );
      expect(screen.getByText('Batched B')).toBeInTheDocument();
    });
  });

  describe('owner Rapido panel booking and unbooking', () => {
    it('books and unbooks Rapido from the order card panel without window.confirm', async () => {
      const confirmSpy = vi.fn(() => true);
      vi.stubGlobal('confirm', confirmSpy);
      const readyOrder = toOrderRecord({
        ...mockConfirmedOrder,
        id: '00000000-0000-0000-0000-000000000055',
        order_status: 'ready',
        rider_id: null,
        rapido_booked_at: null,
      } as unknown as OrderRow);

      render(
        <ToastProvider>
          <OwnerDashboardClient initialOrders={[readyOrder]} initialOnlineStatus={true} />
        </ToastProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: /^Rapido$/i }));
      fireEvent.click(await screen.findByRole('button', { name: /^Book$/i }));

      await waitFor(() =>
        expect(mocks.bookForRapido).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000055')
      );
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(await screen.findByTestId('rapido-booked-badge')).toHaveTextContent('Booked');

      fireEvent.click(screen.getByRole('button', { name: /^Unbook$/i }));
      await waitFor(() =>
        expect(mocks.unbookRapido).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000055')
      );
      await waitFor(() => expect(screen.queryByTestId('rapido-panel')).not.toBeInTheDocument());
    });

    it('surfaces book/unbook errors inline inside RapidoDispatch and rolls back optimistic state', async () => {
      vi.stubGlobal('confirm', vi.fn(() => true));
      mocks.bookForRapido.mockResolvedValueOnce({ success: false, error: 'Already assigned' });
      mocks.unbookRapido.mockResolvedValueOnce({ success: false, error: 'Cannot unbook now' });

      const readyOrder = toOrderRecord({
        ...mockConfirmedOrder,
        id: '00000000-0000-0000-0000-000000000056',
        order_status: 'ready',
        rider_id: null,
        rapido_booked_at: null,
      } as unknown as OrderRow);

      const { unmount } = render(
        <ToastProvider>
          <OwnerDashboardClient initialOrders={[readyOrder]} initialOnlineStatus={true} />
        </ToastProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: /^Rapido$/i }));
      fireEvent.click(await screen.findByRole('button', { name: /^Book$/i }));

      expect(await screen.findByTestId('rapido-control-error')).toHaveTextContent('Already assigned');
      expect(screen.queryByTestId('rapido-booked-badge')).not.toBeInTheDocument();
      unmount();

      const bookedOrder = toOrderRecord({
        ...mockConfirmedOrder,
        id: '00000000-0000-0000-0000-000000000057',
        order_status: 'ready',
        rider_id: null,
        rapido_booked_at: '2026-12-27T10:00:00Z',
      } as unknown as OrderRow);

      render(
        <ToastProvider>
          <OwnerDashboardClient initialOrders={[bookedOrder]} initialOnlineStatus={true} />
        </ToastProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: /^Booked$/i }));
      fireEvent.click(await screen.findByRole('button', { name: /^Unbook$/i }));

      expect(await screen.findByTestId('rapido-control-error')).toHaveTextContent('Cannot unbook now');
      expect(screen.getByTestId('rapido-booked-badge')).toHaveTextContent('Booked');
    });
  });
});
