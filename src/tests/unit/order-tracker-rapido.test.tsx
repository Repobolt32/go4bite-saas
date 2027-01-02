import { render, screen, act, cleanup, fireEvent } from '@testing-library/react';
import OrderTracker from '@/components/OrderTracker';
import { expect, it, describe, vi, beforeEach, afterEach } from 'vitest';

const mockRestaurant = vi.hoisted(() => ({
  name: 'Resto',
  phone: '+919999988888',
}));

vi.mock('../../../config/restaurant', () => ({
  restaurant: mockRestaurant,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
}));

const getRiderLocationForOrder = vi.fn(() =>
  Promise.resolve({
    riderId: 'rider-123',
    location: { lat: 24.79, lng: 85.01 },
    locationTs: '2026-10-12T11:00:00Z',
  }),
);

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: (...args: unknown[]) => getRiderLocationForOrder(...args),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: vi.fn(() => ({
      subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
    })),
    removeChannel: vi.fn(),
  },
}));

vi.mock('@/lib/distance', () => ({
  calculateETA: vi.fn(() => 15),
}));

function stubReducedMotion(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? matches : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe('OrderTracker Rapido delivery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubReducedMotion(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    vi.clearAllMocks();
  });

  function renderTracker(props: Record<string, unknown> = {}) {
    return render(
      <OrderTracker orderId="order-1" initialStatus="out_for_delivery" {...props} />,
    );
  }

  it('renders exact Rapido partner copy without WhatsApp, map, ETA, stepper, delivery code, or rider info', () => {
    renderTracker({
      initialRapidoBookedAt: '2026-12-25T10:00:00Z',
      etaMinutesProp: 12,
      orderLat: 24.79,
      orderLng: 85.01,
      initialDeliveryCode: '4821',
      initialRiderPhone: '9876543210',
      riderName: 'Ravi K.',
      onCancel: vi.fn(),
    });

    const card = screen.getByTestId('rapido-delivery-card');
    expect(card).toHaveTextContent('DELIVERY PARTNER');
    expect(card).toHaveTextContent('Arriving via Rapido');
    expect(card).toHaveTextContent('Your order is coming by Rapido.');
    expect(card).toHaveTextContent(
      'Check your SMS from Rapido for the tracking link and delivery OTP. Share the OTP only after you receive the parcel.',
    );
    expect(screen.queryByText(/WhatsApp/i)).not.toBeInTheDocument();

    // No map layer or controls
    expect(screen.queryByTestId('show-map-button')).not.toBeInTheDocument();
    expect(screen.queryByText(/Show Live Map/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('floating-cancel-button')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Recenter Map')).not.toBeInTheDocument();
    expect(screen.queryByText(/Waiting for rider location/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Rider location unavailable/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('tracker-recalibrating')).not.toBeInTheDocument();

    // No ETA, stepper, delivery code, or rider info
    expect(screen.queryByText(/Estimated Arrival/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('compact-stage-progress')).not.toBeInTheDocument();
    expect(screen.queryByTestId(/^tracker-step-/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('delivery-handover-code-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delivery-code-placeholder')).not.toBeInTheDocument();
    expect(screen.queryByText(/Ravi K\./i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Call Rider/i)).not.toBeInTheDocument();
  });

  it('renders decorative aria-hidden pointer-events-none road scene with no text and respects reduced motion', () => {
    const portalHost = document.createElement('div');
    document.body.appendChild(portalHost);

    try {
      const { rerender } = render(
        <OrderTracker
          orderId="order-1"
          initialStatus="out_for_delivery"
          initialRapidoBookedAt="2026-12-25T10:00:00Z"
          mapPortalNode={portalHost}
        />,
      );

      const scene = screen.getByTestId('rapido-road-scene');
      expect(portalHost).toContainElement(scene);
      expect(scene).toHaveAttribute('aria-hidden', 'true');
      expect(scene.className).toContain('pointer-events-none');
      expect(scene.textContent).toBe('');
      expect(scene).toHaveAttribute('data-reduced-motion', 'false');

      cleanup();
      stubReducedMotion(true);
      render(
        <OrderTracker
          orderId="order-1"
          initialStatus="out_for_delivery"
          initialRapidoBookedAt="2026-12-25T10:00:00Z"
          mapPortalNode={portalHost}
        />,
      );
      expect(screen.getByTestId('rapido-road-scene')).toHaveAttribute(
        'data-reduced-motion',
        'true',
      );
      void rerender;
    } finally {
      portalHost.remove();
    }
  });

  it('never polls rider location or shows rider-unavailable, even after 30s', () => {
    renderTracker({ initialRapidoBookedAt: '2026-12-25T10:00:00Z' });

    act(() => {
      vi.advanceTimersByTime(31000);
    });

    expect(getRiderLocationForOrder).not.toHaveBeenCalled();
    expect(screen.queryByText(/Rider location unavailable/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('rapido-delivery-card')).toBeInTheDocument();
  });

  it('renders Rapido cancel box, Call Restaurant link, and invokes onCancel without rider or preparation copy', async () => {
    const onCancel = vi.fn().mockResolvedValue({ success: true });
    renderTracker({
      initialRapidoBookedAt: '2026-12-25T10:00:00Z',
      onCancel,
    });

    expect(screen.getByText('Need to cancel?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Your order is out for delivery with Rapido. Cancelling may retain the delivery fee and food GST.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/being prepared/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/rider will return/i)).not.toBeInTheDocument();

    const callLink = screen.getByRole('link', { name: /Call Restaurant/i });
    expect(callLink).toHaveAttribute('href', 'tel:+919999988888');

    fireEvent.click(screen.getByRole('button', { name: /^Cancel order$/i }));
    expect(screen.getByTestId('cancel-confirmation-sheet')).toBeInTheDocument();
    expect(screen.queryByText(/rider will return/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Yes, Cancel Order/i }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/ORDER CANCELLED/i)).toBeInTheDocument();
  });

  it('preserves link-viewer behavior (no Cancel order button when onCancel is omitted)', () => {
    renderTracker({ initialRapidoBookedAt: '2026-12-25T10:00:00Z' });
    expect(screen.queryByRole('button', { name: /Cancel order/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Call Restaurant/i })).toBeInTheDocument();
  });

  it('keeps ready screen unchanged when Rapido is booked but status is ready', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="ready"
        initialRapidoBookedAt="2026-12-25T10:00:00Z"
        orderLat={24.79}
        orderLng={85.01}
      />,
    );

    expect(screen.queryByTestId('rapido-delivery-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('rapido-road-scene')).not.toBeInTheDocument();
    expect(screen.getByTestId('compact-stage-progress')).toBeInTheDocument();
    expect(screen.getByTestId('delivery-code-placeholder')).toBeInTheDocument();
    expect(screen.getByTestId('show-map-button')).toBeInTheDocument();
  });

  it('normal OFD orders still poll rider location and show map/stepper/code (regression)', async () => {
    renderTracker({
      etaMinutesProp: 15,
      orderLat: 24.79,
      orderLng: 85.01,
      initialDeliveryCode: '4821',
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(getRiderLocationForOrder).toHaveBeenCalled();
    expect(screen.queryByTestId('rapido-delivery-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('rapido-road-scene')).not.toBeInTheDocument();
    expect(screen.getByTestId('compact-stage-progress')).toBeInTheDocument();
    expect(screen.getByTestId('delivery-handover-code-card')).toBeInTheDocument();
    expect(screen.getByTestId('show-map-button')).toBeInTheDocument();
  });
});
