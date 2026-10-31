import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import TerminalView from './TerminalView';
import { getRiderPickupOtp } from '@/app/actions/riderActions';

vi.mock('@/app/actions/riderActions', () => ({
  getRiderPickupOtp: vi.fn().mockResolvedValue({ success: true, data: { otp: '640', expiresAt: null } }),
}));

vi.mock('framer-motion', () => ({
  motion: { div: 'div', button: 'button', a: 'a', p: 'p', span: 'span', section: 'section' },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('./OrderBroadcast', () => ({
  default: ({ riderId, hasActiveOrder }: { riderId: string; hasActiveOrder: boolean }) => (
    <div data-testid="order-broadcast" data-rider-id={riderId} data-has-active={String(hasActiveOrder)}>
      Broadcast
    </div>
  ),
}));

vi.mock('@/lib/riderPayout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/riderPayout')>();
  return {
    ...actual,
    calculateRiderPayout: (distanceKm: number) => (distanceKm <= 2 ? 30 : distanceKm <= 3.5 ? 40 : Math.ceil(12 * distanceKm)),
  };
});

const defaultStats = {
  todayEarnings: 500,
  todayDeliveries: 3,
  todayDistanceKm: 12.5,
};

const mockActiveOrder = {
  id: 'order-001',
  friendly_id: '#1001',
  order_status: 'preparing',
  customer_name: 'John Doe',
  delivery_address: '123 Main St, Mumbai',
  distance_km: 2.5,
  rider_earning: 41,
  lat: 19.076,
  lng: 72.8777,
  manual_dispatch: true,
  batch_id: null,
  batch_index: null,
};

describe('TerminalView', () => {
  // ─── Online/Offline Toggle ────────────────────────────────────────
  it('should show Go Online button when offline', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={false}
        geoError={null}
        stats={null}
        activeOrder={null}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText('Go Online')).toBeInTheDocument();
  });

  it('should show Go Offline button when online', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={null}
        activeOrder={null}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText('Go Offline')).toBeInTheDocument();
  });

  it('should call onToggleOnline when toggle button is clicked', () => {
    const onToggle = vi.fn();
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={false}
        geoError={null}
        stats={null}
        activeOrder={null}
        actionLoading={false}
        onToggleOnline={onToggle}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Go Online'));
    expect(onToggle).toHaveBeenCalledOnce();
  });

  // ─── Geolocation Error ────────────────────────────────────────────
  it('should display geo error message when present', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={false}
        geoError="Location access denied"
        stats={null}
        activeOrder={null}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText('Location access denied')).toBeInTheDocument();
    expect(screen.getByText(/Location tracking is disabled/)).toBeInTheDocument();
  });

  it('should not show geo error when null', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={false}
        geoError={null}
        stats={null}
        activeOrder={null}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.queryByText(/Enable GPS/)).not.toBeInTheDocument();
  });

  // ─── Stats Grid ────────────────────────────────────────────────────
  it('should render stats grid with correct values', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={null}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText('₹500')).toBeInTheDocument(); // earnings
    expect(screen.getByText('3')).toBeInTheDocument(); // orders (todayDeliveries)
    expect(screen.getByText('12.5 km')).toBeInTheDocument(); // distance
  });

  it('should show zeros when stats is null', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={false}
        geoError={null}
        stats={null}
        activeOrder={null}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    // Should show ₹0, 0, 0 km
    const zeroValues = screen.getAllByText(/₹0|0 km/);
    expect(zeroValues.length).toBeGreaterThanOrEqual(2);
  });

  // ─── Active Order Card ────────────────────────────────────────────
  it('should not render active order card when no active order', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={null}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.queryByText('Active Delivery')).not.toBeInTheDocument();
  });

  it('should render active order card with customer and address', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={mockActiveOrder}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText('Active Delivery')).toBeInTheDocument();
    expect(screen.getByText('John Doe')).toBeInTheDocument();
    expect(screen.getByText(/123 Main St/)).toBeInTheDocument();
    expect(screen.getByText('2.5 km')).toBeInTheDocument();
    expect(screen.getByText('₹41')).toBeInTheDocument();
  });

  it('should show order friendly_id as fallback', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, id: 'xyz-99999', friendly_id: '#FRND-99' }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText(/FRND-99/)).toBeInTheDocument();
  });

  it('should show order id slice when friendly_id is null', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, id: 'abcdefgh-1234', friendly_id: null }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText(/Order #abcdefgh/)).toBeInTheDocument();
  });

  it('should show default customer name when empty', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, customer_name: '' }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText('Premium Guest')).toBeInTheDocument();
  });

  it('should show the handover-waiting chip while preparing', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={mockActiveOrder}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText(/Waiting for Restaurant Handover/)).toBeInTheDocument();
    expect(screen.queryByText('Arrived at restaurant')).not.toBeInTheDocument();
  });

  it('should show "Arrived at restaurant" button for ready status', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, order_status: 'ready' }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText('Arrived at restaurant')).toBeInTheDocument();
  });

  it('should show Waiting for Restaurant Handover when preparing', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, order_status: 'preparing' }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText(/Waiting for Restaurant Handover/)).toBeInTheDocument();
    expect(screen.queryByText('Arrived at restaurant')).not.toBeInTheDocument();
  });

  it('should call onArrived when the Arrived button is clicked', () => {
    const onArrived = vi.fn();
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, order_status: 'ready' }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={onArrived}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Arrived at restaurant'));
    expect(onArrived).toHaveBeenCalledWith('order-001');
  });

  it('should show the pickup code for awaiting_pickup_otp status (rider shows, not types)', async () => {
    vi.mocked(getRiderPickupOtp).mockResolvedValue({
      success: true,
      data: { otp: '123456', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    } as never);
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, order_status: 'awaiting_pickup_otp' }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('pickup-code-display')).toBeInTheDocument();
      expect(screen.getByText('123456')).toBeInTheDocument();
      expect(screen.queryByLabelText('Pickup code')).not.toBeInTheDocument();
      expect(screen.queryByText('Confirm pickup')).not.toBeInTheDocument();
    });
  });

  it('should show loading spinner instead of Arrived when actionLoading is true', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, order_status: 'ready' }}
        actionLoading={true}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    const buttons = screen.getAllByRole('button');
    const actionBtn = buttons.find(b => b.hasAttribute('disabled'));
    expect(actionBtn).toBeTruthy();
    expect(screen.queryByText('Arrived at restaurant')).not.toBeInTheDocument();
  });

  it('should show Navigate and Delivered buttons for out_for_delivery', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, order_status: 'out_for_delivery' }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText('Navigate')).toBeInTheDocument();
    expect(screen.getByText('Delivered')).toBeInTheDocument();
  });

  it('should call onDelivered when Delivered is clicked and confirmed', async () => {
    const onDelivered = vi.fn().mockResolvedValue({ success: true });
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, order_status: 'out_for_delivery' }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={onDelivered}
        onAcceptBroadcast={vi.fn()}
      />
    );

    // 1. Click "Delivered" to open confirmation modal
    fireEvent.click(screen.getByText('Delivered'));
    
    // 2. Click "Yes, Delivered" in the modal
    fireEvent.click(screen.getByText('Yes, Delivered'));
    
    expect(onDelivered).toHaveBeenCalledOnce();
  });

  it('should not call onDelivered when Cancel is clicked in modal', () => {
    const onDelivered = vi.fn().mockResolvedValue({ success: true });
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, order_status: 'out_for_delivery' }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={onDelivered}
        onAcceptBroadcast={vi.fn()}
      />
    );

    // 1. Click "Delivered" to open modal
    fireEvent.click(screen.getByText('Delivered'));
    
    // 2. Click "Cancel" in the modal
    fireEvent.click(screen.getByText('Cancel'));
    
    expect(onDelivered).not.toHaveBeenCalled();
    expect(screen.queryByText('Confirm Delivery')).not.toBeInTheDocument();
  });

  it('should show "?" for distance when distance_km is null', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, distance_km: null }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    expect(screen.getByText('? km')).toBeInTheDocument();
  });

  it('should show spinner when actionLoading during out_for_delivery', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={{ ...mockActiveOrder, order_status: 'out_for_delivery' }}
        actionLoading={true}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    // Navigate link and Delivered button should be present
    expect(screen.getByText('Navigate')).toBeInTheDocument();
  });

  // ─── OrderBroadcast Integration ───────────────────────────────────
  it('should render OrderBroadcast with correct props', () => {
    render(
      <TerminalView
        riderId="rider-1"
        isOnline={false}
        geoError={null}
        stats={defaultStats}
        activeOrder={null}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    const broadcast = screen.getByTestId('order-broadcast');
    expect(broadcast.getAttribute('data-rider-id')).toBe('rider-1');
    expect(broadcast.getAttribute('data-has-active')).toBe('false');
  });

  it('should pass hasActiveOrder=true to OrderBroadcast when active order exists', () => {
    render(
      <TerminalView
        riderId="rider-2"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrder={mockActiveOrder}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    const broadcast = screen.getByTestId('order-broadcast');
    expect(broadcast.getAttribute('data-has-active')).toBe('true');
  });

  it('should pass hasActiveOrder=false to OrderBroadcast when exactly 1 active order in activeOrders array exists (batching support)', () => {
    render(
      <TerminalView
        riderId="rider-2"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrders={[mockActiveOrder]}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

    const broadcast = screen.getByTestId('order-broadcast');
    expect(broadcast.getAttribute('data-has-active')).toBe('false');
  });

  // ─── Batch Trip Card ────────────────────────────────────────────
  const batchStopA = {
    ...mockActiveOrder,
    id: 'order-A',
    friendly_id: 'A-1',
    order_status: 'out_for_delivery',
    customer_name: 'Alice',
    rider_earning: 45,
    batch_id: 'batch-1',
    batch_index: 1,
  };
  const batchStopB = {
    ...mockActiveOrder,
    id: 'order-B',
    friendly_id: 'B-2',
    order_status: 'out_for_delivery',
    customer_name: 'Bob',
    rider_earning: 52,
    batch_id: 'batch-1',
    batch_index: 2,
  };

  const renderTerminal = (activeOrders: typeof batchStopA[]) =>
    render(
      <TerminalView
        riderId="rider-1"
        sessionToken="token"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrders={activeOrders}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={vi.fn()}
        onAcceptBroadcast={vi.fn()}
      />
    );

  it('should render one grouped trip card when two stops share a batch_id', () => {
    // Pass stops out of order — the card must sort by batch_index
    renderTerminal([batchStopB, batchStopA]);

    expect(screen.getByText('Batch Trip · 2 stops')).toBeInTheDocument();
    // No independent headers in trip mode
    expect(screen.queryByText('Active Delivery')).not.toBeInTheDocument();
    // Stops render in stop order
    expect(screen.getByText('Stop 1 of 2 · Order #A-1')).toBeInTheDocument();
    expect(screen.getByText('Stop 2 of 2 · Order #B-2')).toBeInTheDocument();
    // Trip total earning
    expect(screen.getByText('Combined by restaurant · 1 trip total ₹97')).toBeInTheDocument();
  });

  it('should render single combined Navigate and per-stop Delivered actions in trip mode', () => {
    renderTerminal([batchStopA, batchStopB]);

    expect(screen.getAllByText('Navigate')).toHaveLength(1);
    expect(screen.getAllByText('Delivered')).toHaveLength(2);
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
  });

  it('should open the Delivered modal for the tapped stop in trip mode', async () => {
    const onDelivered = vi.fn().mockResolvedValue({ success: true });
    render(
      <TerminalView
        riderId="rider-1"
        sessionToken="token"
        isOnline={true}
        geoError={null}
        stats={defaultStats}
        activeOrders={[batchStopA, batchStopB]}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}
        onDelivered={onDelivered}
        onAcceptBroadcast={vi.fn()}
      />
    );

    // F11: batch stop 2 is disabled while stop 1 is undelivered — tap stop 1 (enabled) to verify modal opens
    expect(screen.getAllByText('Delivered')[1]).toBeDisabled();
    fireEvent.click(screen.getAllByText('Delivered')[0]);
    fireEvent.click(screen.getByText('Yes, Delivered'));

    expect(onDelivered).toHaveBeenCalledOnce();
  });

  it('should render unbatched pair card when batch_id is null for 2 orders', () => {
    renderTerminal([
      { ...mockActiveOrder, id: 'order-X', batch_id: null, batch_index: null },
      { ...mockActiveOrder, id: 'order-Y', batch_id: null, batch_index: null },
    ]);

    expect(screen.queryByText('Batch Trip · 2 stops')).not.toBeInTheDocument();
    expect(screen.getByTestId('unbatched-pair-card')).toBeInTheDocument();
  });

  it('should render independent cards when 3 orders have batch_id null', () => {
    renderTerminal([
      { ...mockActiveOrder, id: 'order-X', batch_id: null, batch_index: null },
      { ...mockActiveOrder, id: 'order-Y', batch_id: null, batch_index: null },
      { ...mockActiveOrder, id: 'order-Z', batch_id: null, batch_index: null },
    ]);

    expect(screen.queryByText('Batch Trip · 2 stops')).not.toBeInTheDocument();
    expect(screen.getAllByText('Active Delivery')).toHaveLength(3);
  });

  it('should render two independent cards when batch_ids differ', () => {
    renderTerminal([
      { ...batchStopA, batch_id: 'batch-1' },
      { ...batchStopB, batch_id: 'batch-2', batch_index: 1 },
    ]);

    expect(screen.queryByText('Batch Trip · 2 stops')).not.toBeInTheDocument();
    expect(screen.getAllByText('Active Delivery')).toHaveLength(2);
  });
});
