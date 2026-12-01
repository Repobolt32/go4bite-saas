import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import TerminalView from '@/components/rider/TerminalView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) => <button {...props}>{children}</button>,
    a: ({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) => <a {...props}>{children}</a>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('lucide-react', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  const Mock = (props: Record<string, unknown>) => <div {...props} />;
  return {
    ...actual,
    Power: Mock,
    TrendingUp: Mock,
    ShoppingBag: Mock,
    Route: Mock,
    Navigation: Mock,
    CheckCircle: Mock,
    AlertCircle: Mock,
    Sparkles: Mock,
  };
});

vi.mock('@/components/rider/OrderBroadcast', () => ({
  default: () => <div data-testid="order-broadcast" />,
}));

vi.mock('@/lib/riderPayout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/riderPayout')>();
  return {
    ...actual,
    calculateRiderPayout: (distanceKm: number) => (distanceKm <= 2 ? 30 : distanceKm <= 3.5 ? 40 : Math.ceil(12 * distanceKm)),
  };
});

const baseOrder = {
  id: 'order-1',
  friendly_id: 'FR-001',
  order_status: 'out_for_delivery',
  customer_name: 'Alice',
  delivery_address: '123 Main St',
  distance_km: 2.5,
  rider_earning: 45,
  lat: 12.9716,
  lng: 77.5946,
  manual_dispatch: true,
  batch_id: 'batch-1',
  batch_index: 1,
  rider_accepted_at: '2026-09-22T10:00:00Z',
};

function renderTerminal(activeOrders: NonNullable<Parameters<typeof TerminalView>[0]['activeOrders']>) {
  return render(
    <TerminalView
      riderId="rider-1"
      sessionToken="token"
      isOnline={true}
      geoError={null}
      stats={null}
      activeOrders={activeOrders}
      actionLoading={false}
      onToggleOnline={vi.fn()}
      onStartRiding={vi.fn()}
      onArrived={vi.fn()}

      onDelivered={vi.fn().mockResolvedValue({ success: true })}
      onAcceptBroadcast={vi.fn()}
    />
  );
}

describe('TerminalView Combined Route Navigation (GAP-1)', () => {
  it('[C1.1][C1.2] renders 2-stop batch with combined navigate link, no origin, and per-stop delivered buttons', () => {
    const stop1 = {
      ...baseOrder,
      id: 'stop-1',
      friendly_id: 'S-1',
      lat: 12.9716,
      lng: 77.5946,
      batch_id: 'batch-101',
      batch_index: 1,
      order_status: 'out_for_delivery',
    };
    const stop2 = {
      ...baseOrder,
      id: 'stop-2',
      friendly_id: 'S-2',
      lat: 12.9750,
      lng: 77.5980,
      batch_id: 'batch-101',
      batch_index: 2,
      order_status: 'out_for_delivery',
    };

    renderTerminal([stop1, stop2]);

    // [C1.2] Batch card exposes exactly one combined navigate control (exact name),
    // plus one per-stop location link per stop
    const navLinks = screen.getAllByRole('link', { name: 'Navigate' });
    expect(navLinks).toHaveLength(1);
    const perStopLinks = screen.getAllByRole('link', { name: /Navigate to Stop/ });
    expect(perStopLinks).toHaveLength(2);

    // [C1.2] Each stop in out_for_delivery continues to have its own "Delivered" button
    // F11: stop-2 Delivered is disabled until stop-1 is delivered
    const deliveredButtons = screen.getAllByRole('button', { name: /delivered/i });
    expect(deliveredButtons).toHaveLength(2);
    expect(deliveredButtons[0]).toBeEnabled();
    expect(deliveredButtons[1]).toBeDisabled();
    expect(deliveredButtons[1]).toHaveAttribute('title', 'Finish stop 1 first');

    // [C1.1] Parse navigate href with new URL(href).searchParams
    const href = navLinks[0].getAttribute('href')!;
    const url = new URL(href);

    expect(url.origin).toBe('https://www.google.com');
    expect(url.pathname).toBe('/maps/dir/');
    expect(url.searchParams.get('api')).toBe('1');
    expect(url.searchParams.get('travelmode')).toBe('driving');
    expect(url.searchParams.get('destination')).toBe(`${stop2.lat},${stop2.lng}`);
    expect(url.searchParams.get('waypoints')).toBe(`${stop1.lat},${stop1.lng}`);
    expect(url.searchParams.has('origin')).toBe(false);
    expect(url.searchParams.get('origin')).toBeNull();
  });

  it('[C1.3] waypoint chain follows server stop order when passed out of order', () => {
    const stop1 = {
      ...baseOrder,
      id: 'stop-1',
      lat: 12.9111,
      lng: 77.5111,
      batch_id: 'batch-102',
      batch_index: 1,
      order_status: 'out_for_delivery',
    };
    const stop2 = {
      ...baseOrder,
      id: 'stop-2',
      lat: 12.9222,
      lng: 77.5222,
      batch_id: 'batch-102',
      batch_index: 2,
      order_status: 'out_for_delivery',
    };

    // Pass stops in reverse order [stop2, stop1]
    renderTerminal([stop2, stop1]);

    const navLinks = screen.getAllByRole('link', { name: 'Navigate' });
    expect(navLinks).toHaveLength(1);

    const href = navLinks[0].getAttribute('href')!;
    const url = new URL(href);

    // Destination must still be stop2 (higher batch_index), waypoints must be stop1 (lower batch_index)
    expect(url.searchParams.get('destination')).toBe(`${stop2.lat},${stop2.lng}`);
    expect(url.searchParams.get('waypoints')).toBe(`${stop1.lat},${stop1.lng}`);
    expect(url.searchParams.has('origin')).toBe(false);
  });

  it('[C1.6] supports >2 stops: earlier stops joined as waypoints with %7C, last stop as destination', () => {
    const stop1 = {
      ...baseOrder,
      id: 'stop-1',
      lat: 12.9001,
      lng: 77.5001,
      batch_id: 'batch-3way',
      batch_index: 1,
      order_status: 'out_for_delivery',
    };
    const stop2 = {
      ...baseOrder,
      id: 'stop-2',
      lat: 12.9002,
      lng: 77.5002,
      batch_id: 'batch-3way',
      batch_index: 2,
      order_status: 'out_for_delivery',
    };
    const stop3 = {
      ...baseOrder,
      id: 'stop-3',
      lat: 12.9003,
      lng: 77.5003,
      batch_id: 'batch-3way',
      batch_index: 3,
      order_status: 'out_for_delivery',
    };

    // Render scrambled order: [stop2, stop3, stop1]
    renderTerminal([stop2, stop3, stop1]);

    const navLinks = screen.getAllByRole('link', { name: 'Navigate' });
    expect(navLinks).toHaveLength(1);

    const href = navLinks[0].getAttribute('href')!;
    const url = new URL(href);

    // Destination is the final stop (stop3)
    expect(url.searchParams.get('destination')).toBe(`${stop3.lat},${stop3.lng}`);

    // Waypoints are stop1 and stop2 joined with %7C (decoded by URLSearchParams as |)
    expect(url.searchParams.get('waypoints')).toBe(`${stop1.lat},${stop1.lng}|${stop2.lat},${stop2.lng}`);
    expect(href).toContain(`waypoints=${stop1.lat},${stop1.lng}%7C${stop2.lat},${stop2.lng}`);

    expect(url.searchParams.get('travelmode')).toBe('driving');
    expect(url.searchParams.get('api')).toBe('1');
    expect(url.searchParams.has('origin')).toBe(false);

    // All 3 stops have Delivered button
    expect(screen.getAllByRole('button', { name: /delivered/i })).toHaveLength(3);
  });

  it('[C1.4] non-batch regression: single order href has destination only, no waypoints', () => {
    const singleOrder = {
      ...baseOrder,
      id: 'solo-1',
      lat: 19.0760,
      lng: 72.8777,
      batch_id: null,
      batch_index: null,
      order_status: 'out_for_delivery',
    };

    renderTerminal([singleOrder]);

    const navLinks = screen.getAllByRole('link', { name: /navigate/i });
    expect(navLinks).toHaveLength(1);

    const href = navLinks[0].getAttribute('href')!;
    const url = new URL(href);

    expect(url.searchParams.get('destination')).toBe(`${singleOrder.lat},${singleOrder.lng}`);
    expect(url.searchParams.get('travelmode')).toBe('driving');
    expect(url.searchParams.get('api')).toBe('1');
    expect(url.searchParams.has('waypoints')).toBe(false);
    expect(url.searchParams.get('waypoints')).toBeNull();
    expect(url.searchParams.has('origin')).toBe(false);
  });

  it('[C1.4-rev] 2 unbatched orders render ONE combined card with a common-route nav ordered by rider_accepted_at', () => {
    const laterStop = {
      ...baseOrder,
      id: 'order-a',
      friendly_id: 'A-1',
      lat: 19.1000,
      lng: 72.8000,
      batch_id: null,
      batch_index: null,
      rider_accepted_at: '2026-09-22T10:05:00Z',
      order_status: 'out_for_delivery',
    };
    const earlierStop = {
      ...baseOrder,
      id: 'order-b',
      friendly_id: 'B-1',
      lat: 19.2000,
      lng: 72.9000,
      batch_id: null,
      batch_index: null,
      rider_accepted_at: '2026-09-22T09:30:00Z',
      order_status: 'out_for_delivery',
    };

    // Passed as [later, earlier] — sorting must fix the stop order.
    renderTerminal([laterStop, earlierStop]);

    expect(screen.getByTestId('unbatched-pair-card')).toBeInTheDocument();
    expect(screen.getByText(/Double Delivery/i)).toBeInTheDocument();

    const navLinks = screen.getAllByRole('link', { name: 'Navigate' });
    expect(navLinks).toHaveLength(1);

    const url = new URL(navLinks[0].getAttribute('href')!);
    // First accepted order is stop 1 (waypoint), later is stop 2 (destination)
    expect(url.searchParams.get('destination')).toBe(`${laterStop.lat},${laterStop.lng}`);
    expect(url.searchParams.get('waypoints')).toBe(`${earlierStop.lat},${earlierStop.lng}`);
    expect(url.searchParams.has('origin')).toBe(false);

    // Per-stop Delivered buttons remain (batch-style actions)
    expect(screen.getAllByRole('button', { name: /delivered/i })).toHaveLength(2);
    // No independent "Active Delivery" cards
    expect(screen.queryByText(/Active Delivery/)).not.toBeInTheDocument();
  });

  it('[C1.4-rev] 2 unbatched orders still preparing/ready: combined card, no nav link yet', () => {
    const stop1 = { ...baseOrder, id: 'p1', batch_id: null, batch_index: null, rider_accepted_at: '2026-09-22T09:00:00Z', order_status: 'preparing' };
    const stop2 = { ...baseOrder, id: 'p2', batch_id: null, batch_index: null, rider_accepted_at: '2026-09-22T09:10:00Z', order_status: 'ready' };

    renderTerminal([stop1, stop2]);

    expect(screen.getByTestId('unbatched-pair-card')).toBeInTheDocument();
    // Combined nav stays gated on out_for_delivery; per-stop location links are always visible
    expect(screen.queryByRole('link', { name: 'Navigate' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Navigate to Stop/ })).toHaveLength(2);
  });

  it('[C1.4-rev] mixed batched + unbatched pair falls back to independent cards', () => {
    const batched = { ...baseOrder, id: 'm1', batch_id: 'batch-x', batch_index: 1, order_status: 'out_for_delivery' };
    const unbatched = { ...baseOrder, id: 'm2', batch_id: null, batch_index: null, rider_accepted_at: '2026-09-22T09:00:00Z', order_status: 'out_for_delivery' };

    renderTerminal([batched, unbatched]);

    expect(screen.queryByTestId('unbatched-pair-card')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /navigate/i })).toHaveLength(2);
  });

  it('does not render batch Navigate link when no stops are out_for_delivery', () => {
    const stop1 = {
      ...baseOrder,
      id: 'stop-1',
      batch_id: 'batch-prep',
      batch_index: 1,
      order_status: 'preparing',
    };
    const stop2 = {
      ...baseOrder,
      id: 'stop-2',
      batch_id: 'batch-prep',
      batch_index: 2,
      order_status: 'ready',
    };

    renderTerminal([stop1, stop2]);

    // Combined nav absent before riding; per-stop location links always visible
    expect(screen.queryByRole('link', { name: 'Navigate' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Navigate to Stop/ })).toHaveLength(2);
  });

  it('renders batch Navigate link when at least one stop is out_for_delivery', () => {
    const stop1 = {
      ...baseOrder,
      id: 'stop-1',
      batch_id: 'batch-mixed',
      batch_index: 1,
      order_status: 'out_for_delivery',
    };
    const stop2 = {
      ...baseOrder,
      id: 'stop-2',
      batch_id: 'batch-mixed',
      batch_index: 2,
      order_status: 'ready',
    };

    renderTerminal([stop1, stop2]);

    const navLinks = screen.getAllByRole('link', { name: 'Navigate' });
    expect(navLinks).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: /Navigate to Stop/ })).toHaveLength(2);

    // Only stop1 has Delivered button
    const deliveredButtons = screen.getAllByRole('button', { name: /delivered/i });
    expect(deliveredButtons).toHaveLength(1);
  });
});

describe('TerminalView per-stop location links + distance display sort', () => {
  const nearStop2 = {
    lat: 12.975,
    lng: 77.598,
  };

  const farStop1 = {
    lat: 12.9716,
    lng: 77.5946,
  };

  function batchPair() {
    return [
      { ...baseOrder, id: 'stop-1', friendly_id: 'S-1', lat: farStop1.lat, lng: farStop1.lng, batch_id: 'batch-ds', batch_index: 1, order_status: 'out_for_delivery' },
      { ...baseOrder, id: 'stop-2', friendly_id: 'S-2', lat: nearStop2.lat, lng: nearStop2.lng, batch_id: 'batch-ds', batch_index: 2, order_status: 'out_for_delivery' },
    ];
  }

  it('per-stop link opens the exact order location: single destination, no waypoints, no origin', () => {
    renderTerminal(batchPair());

    const link1 = screen.getByTestId('stop-nav-stop-1');
    const link2 = screen.getByTestId('stop-nav-stop-2');

    const url1 = new URL(link1.getAttribute('href')!);
    expect(url1.searchParams.get('destination')).toBe(`${farStop1.lat},${farStop1.lng}`);
    expect(url1.searchParams.has('waypoints')).toBe(false);
    expect(url1.searchParams.has('origin')).toBe(false);

    const url2 = new URL(link2.getAttribute('href')!);
    expect(url2.searchParams.get('destination')).toBe(`${nearStop2.lat},${nearStop2.lng}`);
  });

  it('sorts stop sections by distance to rider but keeps sequence Stop labels and combined nav unchanged', () => {
    render(
      <TerminalView
        riderId="rider-1"
        sessionToken="token"
        isOnline={true}
        geoError={null}
        stats={null}
        activeOrders={batchPair()}
        riderPos={{ lat: 12.976, lng: 77.5985 }}
        actionLoading={false}
        onToggleOnline={vi.fn()}
        onStartRiding={vi.fn()}
        onArrived={vi.fn()}

        onDelivered={vi.fn().mockResolvedValue({ success: true })}
        onAcceptBroadcast={vi.fn()}
      />
    );

    // Display order: nearest stop (stop-2) first
    const perStopLinks = screen.getAllByTestId(/^stop-nav-/);
    expect(perStopLinks).toHaveLength(2);
    expect(perStopLinks[0]).toHaveAttribute('data-testid', 'stop-nav-stop-2');
    expect(perStopLinks[1]).toHaveAttribute('data-testid', 'stop-nav-stop-1');

    // Labels stay bound to delivery sequence (batch_index)
    expect(screen.getByText(/Stop 1 of 2 · Order/)).toBeInTheDocument();
    expect(screen.getByText(/Stop 2 of 2 · Order/)).toBeInTheDocument();

    // Combined nav URL unchanged: destination = stop2, waypoint = stop1
    const combined = screen.getByRole('link', { name: 'Navigate' });
    const url = new URL(combined.getAttribute('href')!);
    expect(url.searchParams.get('destination')).toBe(`${nearStop2.lat},${nearStop2.lng}`);
    expect(url.searchParams.get('waypoints')).toBe(`${farStop1.lat},${farStop1.lng}`);
  });

  it('without riderPos, stop sections keep delivery sequence order', () => {
    renderTerminal(batchPair());

    const perStopLinks = screen.getAllByTestId(/^stop-nav-/);
    expect(perStopLinks[0]).toHaveAttribute('data-testid', 'stop-nav-stop-1');
    expect(perStopLinks[1]).toHaveAttribute('data-testid', 'stop-nav-stop-2');
  });

  it('per-stop link renders in unbatched pair card too', () => {
    const laterStop = {
      ...baseOrder,
      id: 'order-a',
      lat: 19.1,
      lng: 72.8,
      batch_id: null,
      batch_index: null,
      rider_accepted_at: '2026-09-22T10:05:00Z',
      order_status: 'out_for_delivery',
    };
    const earlierStop = {
      ...baseOrder,
      id: 'order-b',
      lat: 19.2,
      lng: 72.9,
      batch_id: null,
      batch_index: null,
      rider_accepted_at: '2026-09-22T09:30:00Z',
      order_status: 'out_for_delivery',
    };

    renderTerminal([laterStop, earlierStop]);

    expect(screen.getByTestId('unbatched-pair-card')).toBeInTheDocument();
    expect(screen.getByTestId('stop-nav-order-a')).toBeInTheDocument();
    expect(screen.getByTestId('stop-nav-order-b')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Navigate to Stop 1 of 2' })).toHaveAttribute(
      'href',
      `https://www.google.com/maps/dir/?api=1&destination=19.2,72.9&travelmode=driving`
    );
  });
});

describe('TerminalView F11 ordered batch delivery', () => {
  it('batch stop 2 Delivered is DISABLED until stop 1 is delivered, first stop enabled', () => {
    const stop1 = {
      ...baseOrder,
      id: 'stop-1',
      batch_id: 'batch-f11',
      batch_index: 1,
      order_status: 'out_for_delivery',
    };
    const stop2 = {
      ...baseOrder,
      id: 'stop-2',
      batch_id: 'batch-f11',
      batch_index: 2,
      order_status: 'out_for_delivery',
    };
    renderTerminal([stop1, stop2]);
    const deliveredButtons = screen.getAllByRole('button', { name: /delivered/i });
    expect(deliveredButtons).toHaveLength(2);
    expect(deliveredButtons[0]).toBeEnabled();
    expect(deliveredButtons[0].hasAttribute('title')).toBe(false);
    expect(deliveredButtons[1]).toBeDisabled();
    expect(deliveredButtons[1]).toHaveAttribute('title', 'Finish stop 1 first');
  });

  it('allows stop 2 Delivered when stop 1 is already delivered', () => {
    const stop1 = {
      ...baseOrder,
      id: 'stop-1',
      batch_id: 'batch-f11',
      batch_index: 1,
      order_status: 'delivered',
    };
    const stop2 = {
      ...baseOrder,
      id: 'stop-2',
      batch_id: 'batch-f11',
      batch_index: 2,
      order_status: 'out_for_delivery',
    };
    renderTerminal([stop1, stop2]);
    const deliveredButtons = screen.getAllByRole('button', { name: /delivered/i });
    expect(deliveredButtons).toHaveLength(1);
    expect(deliveredButtons[0]).toBeEnabled();
    expect(deliveredButtons[0].hasAttribute('title')).toBe(false);
  });
});
