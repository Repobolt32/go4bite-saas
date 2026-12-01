import { render, screen, act } from '@testing-library/react';
import { expect, it, describe, vi } from 'vitest';

const mockRestaurant = vi.hoisted(() => ({
  name: 'Resto',
  phone: '+919999988888',
}));

vi.mock('../../config/restaurant', () => ({
  restaurant: mockRestaurant,
}));

import OrderTracker from '@/components/OrderTracker';
import type { OrderStatus } from '@/types/payment';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: vi.fn(() => Promise.resolve({
    riderId: 'rider-123',
    location: { lat: 24.79, lng: 85.01 },
    locationTs: '2026-10-12T11:00:00Z',
  })),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: 'div',
    button: 'button',
    p: 'p',
    span: 'span',
    section: 'section',
    h2: 'h2',
    h3: 'h3',
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

const registeredCallbacks: Array<(payload: Record<string, unknown>) => void> = [];

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          single: vi.fn(() => Promise.resolve({ data: null, error: null })),
        })),
      })),
    })),
    channel: vi.fn(() => ({
      on: vi.fn((event: string, filter: Record<string, unknown>, callback: (payload: Record<string, unknown>) => void) => {
        registeredCallbacks.push(callback);
        return {
          subscribe: vi.fn(() => ({
            unsubscribe: vi.fn(),
          })),
        };
      }),
      subscribe: vi.fn(() => ({
        unsubscribe: vi.fn(),
      })),
    })),
    removeChannel: vi.fn(),
  },
}));

vi.mock('@/lib/distance', () => ({
  calculateETA: vi.fn(() => 15),
}));

vi.mock('lucide-react', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  const Mock = (props: Record<string, unknown>) => <div {...props} />;
  return {
    ...actual,
    CheckCircle2: Mock,
    ChefHat: Mock,
    Truck: Mock,
    Package: Mock,
    AlertCircle: Mock,
    Wifi: Mock,
    Phone: Mock,
    Map: Mock,
    Clock: Mock,
    UtensilsCrossed: Mock,
  };
});

describe('OrderTracker', () => {
  it('shows confirmed step as current for initialStatus confirmed', () => {
    render(<OrderTracker orderId="123" initialStatus="confirmed" />);

    expect(screen.getByTestId('tracker-step-confirmed').getAttribute('data-step-status')).toBe('current');
    expect(screen.getByTestId('tracker-step-preparing').getAttribute('data-step-status')).toBe('pending');
  });

  it('updates step statuses when initialStatus prop changes', () => {
    const { rerender } = render(<OrderTracker orderId="123" initialStatus="confirmed" />);

    expect(screen.getByTestId('tracker-step-confirmed').getAttribute('data-step-status')).toBe('current');

    rerender(<OrderTracker orderId="123" initialStatus="preparing" />);

    expect(screen.getByTestId('tracker-step-confirmed').getAttribute('data-step-status')).toBe('completed');
    expect(screen.getByTestId('tracker-step-preparing').getAttribute('data-step-status')).toBe('current');
  });

  it('shows Call Rider button when riderPhone is provided during delivery', () => {
    const { rerender } = render(
      <OrderTracker orderId="123" initialStatus="out_for_delivery" />
    );

    expect(screen.queryByText(/Call Rider/i)).not.toBeInTheDocument();

    rerender(
      <OrderTracker orderId="123" initialStatus="out_for_delivery" initialRiderPhone="9876543210" />
    );

    expect(screen.getByText(/Call Rider/i)).toBeInTheDocument();
  });

  it('shows cancelled state when status is cancelled', () => {
    render(<OrderTracker orderId="123" initialStatus="cancelled" />);

    expect(screen.getByText(/ORDER CANCELLED/i)).toBeInTheDocument();
    // Verify support phone number and help box is rendered
    expect(screen.getByText(/Need Help\? Tell us what happened/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Type your issue here/i)).toBeInTheDocument();
  });

  it('renders the Cancel Order button when order is active and callback is provided', () => {
    const handleCancel = vi.fn();
    render(<OrderTracker orderId="123" initialStatus="confirmed" onCancel={handleCancel} />);

    expect(screen.getByText(/Cancel Order/i)).toBeInTheDocument();
  });

  it('renders the Cancel Order button with a fresh createdAt within the 30-second grace window', () => {
    const handleCancel = vi.fn();
    const freshCreatedAt = new Date(Date.now() - 1000).toISOString(); // 1 second ago (29s remaining)
    render(
      <OrderTracker
        orderId="123"
        initialStatus="confirmed"
        createdAt={freshCreatedAt}
        onCancel={handleCancel}
      />
    );

    expect(screen.getByText(/Cancel Order/i)).toBeInTheDocument();
    expect(screen.getByText(/Need to cancel\? \(29s remaining\)/i)).toBeInTheDocument();
  });

  it('renders the Cancel Order button for created status (online order pre-payment) within the grace window', () => {
    const handleCancel = vi.fn();
    const freshCreatedAt = new Date(Date.now() - 1000).toISOString(); // 1 second ago (29s remaining)
    render(
      <OrderTracker
        orderId="123"
        initialStatus="created"
        createdAt={freshCreatedAt}
        onCancel={handleCancel}
      />
    );

    expect(screen.getByText(/Cancel Order/i)).toBeInTheDocument();
    expect(screen.getByText(/Need to cancel\? \(29s remaining\)/i)).toBeInTheDocument();
  });

  it('uses serverNow prop to correct clock skew for grace period', () => {
    const handleCancel = vi.fn();
    // Simulate: server clock is 10 seconds AHEAD of client clock
    // createdAt was 25 seconds before server time
    // Without correction: client sees 15s elapsed → 15s remaining
    // With correction: uses server time → 25s elapsed → 5s remaining
    const clockSkewMs = 10_000; // server is 10s ahead
    const serverNow = new Date(Date.now() + clockSkewMs);
    const createdAt = new Date(serverNow.getTime() - 25_000).toISOString(); // 25s before server now

    render(
      <OrderTracker
        orderId="123"
        initialStatus="confirmed"
        createdAt={createdAt}
        serverNow={serverNow.toISOString()}
        onCancel={handleCancel}
      />,
    );

    // With clock skew correction: 30 - 25 = 5s remaining
    expect(screen.getByText(/Need to cancel\? \(5s remaining\)/i)).toBeInTheDocument();
  });

  it('offers a partial-refund cancel after the 30-second grace window', () => {
    const handleCancel = vi.fn();
    const expiredCreatedAt = new Date(Date.now() - 31000).toISOString();
    render(
      <OrderTracker
        orderId="123"
        initialStatus="confirmed"
        createdAt={expiredCreatedAt}
        onCancel={handleCancel}
      />,
    );

    expect(screen.getByText(/Cancel Order/i)).toBeInTheDocument();
    expect(screen.getByText(/full refund/i)).toBeInTheDocument();
    expect(screen.getByText(/Call Restaurant/i)).toBeInTheDocument();
    expect(screen.getByText(/Call Restaurant/i).closest('a')).toHaveAttribute(
      'href',
      'tel:+919999988888',
    );
  });

  it('shows the cancel option while the kitchen is preparing', () => {
    render(
      <OrderTracker orderId="123" initialStatus="preparing" onCancel={vi.fn()} />,
    );

    expect(screen.getByText(/Cancel Order/i)).toBeInTheDocument();
    expect(screen.getByText(/full refund/i)).toBeInTheDocument();
  });

  it('shows the delivery-return warning when the order is out for delivery', () => {
    render(
      <OrderTracker orderId="123" initialStatus="out_for_delivery" onCancel={vi.fn()} />,
    );

    expect(screen.getByText(/Cancel Order/i)).toBeInTheDocument();
    expect(screen.getByText(/Cancelling retains the delivery fee/i)).toBeInTheDocument();
  });

  it.each([
    ['created', true],
    ['confirmed', true],
    ['preparing', true],
    ['ready', true],
    ['out_for_delivery', true],
    ['delivered', false],
    ['cancelled', false],
  ])('cancel affordance for %s is %s', (status, visible) => {
    render(
      <OrderTracker
        orderId="123"
        initialStatus={status as OrderStatus}
        onCancel={vi.fn()}
      />,
    );
    if (visible) {
      expect(screen.getByText(/Cancel Order/i)).toBeInTheDocument();
    } else {
      expect(screen.queryByText(/Cancel Order/i)).not.toBeInTheDocument();
    }
  });

  it('hides Call Restaurant button and renders no 9876543210 literal when restaurant.phone is empty', () => {
    mockRestaurant.phone = '';
    const handleCancel = vi.fn();
    const expiredCreatedAt = new Date(Date.now() - 31000).toISOString();
    const { container } = render(
      <OrderTracker
        orderId="123"
        initialStatus="confirmed"
        createdAt={expiredCreatedAt}
        onCancel={handleCancel}
      />
    );

    expect(screen.queryByText(/Call Restaurant/i)).not.toBeInTheDocument();
    expect(container.textContent).not.toContain('9876543210');
    expect(container.textContent).not.toContain(['98765', '43210'].join(' '));
  });

  it('does not render hardcoded 9876543210 phone fallback when order is cancelled', () => {
    mockRestaurant.phone = '';
    const { container } = render(<OrderTracker orderId="123" initialStatus="cancelled" />);
    expect(container.textContent).not.toContain('9876543210');
    expect(container.textContent).not.toContain(['98765', '43210'].join(' '));
    expect(screen.queryByText(/Need immediate support\? Call Restaurant/i)).not.toBeInTheDocument();
  });

  it('F14: keeps polling when the first lookup returns null (rider assigned late)', async () => {
    vi.useFakeTimers();
    const { getRiderLocationForOrder } = await import('@/app/actions/trackActions');
    const mock = vi.mocked(getRiderLocationForOrder);
    mock
      .mockResolvedValueOnce(null) // first poll: no rider yet → outer null
      .mockResolvedValue({ riderId: 'rider-123', location: { lat: 24.79, lng: 85.01 }, locationTs: '2026-10-12T11:00:00Z' });

    render(<OrderTracker orderId="123" initialStatus="out_for_delivery" />);

    await act(async () => { vi.advanceTimersByTime(35000); });

    // second poll happened 10s after the first → interval was armed despite the first null
    expect(mock.mock.calls.length).toBeGreaterThanOrEqual(2);

    // the dead-state banner never appears
    expect(screen.queryByText(/Rider location unavailable/i)).toBeNull();
    vi.useRealTimers();
  });

  it('renders the ETA number at a proportionate size (not text-4xl)', () => {
    render(<OrderTracker orderId="123" initialStatus="out_for_delivery" etaMinutesProp={14} />);

    const eta = screen.getByText('14');
    expect(eta.className).toContain('text-2xl');
    expect(eta.className).not.toContain('text-4xl');
  });

  it('renders the cancelled heading at a proportionate size (not text-3xl)', () => {
    render(<OrderTracker orderId="123" initialStatus="cancelled" />);

    const heading = screen.getByText(/ORDER CANCELLED/i);
    expect(heading.className).toContain('text-2xl');
    expect(heading.className).not.toContain('text-3xl');
  });

  it('renders the delivery handover code card only when initialDeliveryCode is present during out_for_delivery', () => {
    const { rerender } = render(
      <OrderTracker orderId="123" initialStatus="confirmed" initialDeliveryCode="246810" />,
    );

    expect(screen.queryByText(/Share this code with your rider at handover/i)).not.toBeInTheDocument();
    expect(screen.queryByText('246810')).not.toBeInTheDocument();

    rerender(<OrderTracker orderId="123" initialStatus="out_for_delivery" initialDeliveryCode={null} />);
    expect(screen.queryByText(/Share this code with your rider at handover/i)).not.toBeInTheDocument();

    rerender(<OrderTracker orderId="123" initialStatus="out_for_delivery" initialDeliveryCode="246810" />);
    expect(screen.getByText(/Share this code with your rider at handover/i)).toBeInTheDocument();
    expect(screen.getByText('246810')).toBeInTheDocument();

    rerender(<OrderTracker orderId="123" initialStatus="delivered" initialDeliveryCode="246810" />);
    expect(screen.queryByText(/Share this code with your rider at handover/i)).not.toBeInTheDocument();
  });
});

