import { render, screen, act, cleanup } from '@testing-library/react';
import OrderTracker from '@/components/OrderTracker';
import { expect, it, describe, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
}));

const getRiderLocationForOrder = vi.fn(() => Promise.resolve({
  riderId: 'rider-123',
  location: { lat: 24.79, lng: 85.01 },
  locationTs: '2026-10-12T11:00:00Z',
}));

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

describe('OrderTracker Rapido delivery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    vi.clearAllMocks();
  });

  function renderTracker(props: Record<string, unknown> = {}) {
    return render(
      <OrderTracker orderId="order-1" initialStatus="out_for_delivery" {...props} />
    );
  }

  it('shows the Rapido card instead of map/ETA/rider contact', () => {
    renderTracker({ initialRapidoBookedAt: '2026-09-22T10:00:00Z' });

    expect(screen.getByTestId('rapido-delivery-card')).toBeInTheDocument();
    expect(screen.getByText(/Arriving via Rapido/i)).toBeInTheDocument();
    expect(screen.getByText(/check WhatsApp for your live tracking link/i)).toBeInTheDocument();
    // No rider contact, no map placeholder
    expect(screen.queryByText(/Call Rider/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Waiting for rider location/i)).not.toBeInTheDocument();
  });

  it('never polls rider location or shows rider-unavailable, even after 30s', () => {
    renderTracker({ initialRapidoBookedAt: '2026-09-22T10:00:00Z' });

    act(() => {
      vi.advanceTimersByTime(31000);
    });

    expect(getRiderLocationForOrder).not.toHaveBeenCalled();
    expect(screen.queryByText(/Rider location unavailable/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('rapido-delivery-card')).toBeInTheDocument();
  });

  it('normal OFD orders still poll rider location (regression)', async () => {
    renderTracker({});

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(getRiderLocationForOrder).toHaveBeenCalled();
    expect(screen.queryByTestId('rapido-delivery-card')).not.toBeInTheDocument();
  });
});
