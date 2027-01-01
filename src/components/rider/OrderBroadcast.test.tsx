import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import OrderBroadcast from './OrderBroadcast';
import { acceptOrder, acceptSecondOrderOffer, getOffersForRider, rejectOffer } from '@/app/actions/riderActions';
import { emitRiderOfferRefresh } from '@/hooks/usePushRegistration';

const mockPush = vi.fn();
vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: mockPush }),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: 'div',
    button: 'button',
    p: 'p',
    span: 'span',
    section: 'section',
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

const audioPlayMock = vi.fn(() => Promise.resolve());
const audioPauseMock = vi.fn();
vi.stubGlobal(
  'Audio',
  class {
    loop = false;
    play = audioPlayMock;
    pause = audioPauseMock;
  },
);

if (typeof navigator !== 'undefined') {
  // @ts-expect-error - vibrate not in lib.dom types for test env
  navigator.vibrate = vi.fn();
}

vi.mock('@/app/actions/riderActions', () => ({
  acceptOrder: vi.fn(() => Promise.resolve({ success: true })),
  acceptSecondOrderOffer: vi.fn(() => Promise.resolve({ success: true })),
  getOffersForRider: vi.fn(() => Promise.resolve({ success: true, data: [] })),
  rejectOffer: vi.fn(() => Promise.resolve({ success: true })),
  getUnassignedOrders: vi.fn(() => Promise.resolve([])),
}));

vi.mock('lucide-react', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    Bell: () => null,
    Check: () => null,
    X: () => null,
  };
});

const offer = {
  id: 'order-1',
  rider_id: null,
  order_status: 'ready',
  distance_km: 5.2,
  rider_earning: 552,
  customer_name: 'Alice',
  delivery_address: '123 Main St',
};

describe('OrderBroadcast', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPush.mockClear();
    audioPlayMock.mockClear();
    audioPauseMock.mockClear();
    vi.mocked(getOffersForRider).mockResolvedValue({ success: true, data: [] });
    vi.mocked(rejectOffer).mockResolvedValue({ success: true });
    vi.mocked(acceptOrder).mockResolvedValue({ success: true } as unknown as never);
    vi.mocked(acceptSecondOrderOffer).mockResolvedValue({ success: true } as unknown as never);
  });

  it('should render nothing when there is no new order', async () => {
    await act(async () => {
      render(<OrderBroadcast isOnline={true} hasActiveOrder={false} sessionToken="token-123" riderId="rider-1" />);
    });
    expect(screen.queryByText(/New Delivery/i)).toBeNull();
  });

  it('auto-dismisses a taken offer on the next poll', async () => {
    vi.useFakeTimers();
    vi.mocked(getOffersForRider)
      .mockResolvedValueOnce({ success: true, data: [offer as unknown as never] })
      .mockResolvedValue({ success: true, data: [] });

    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(30000);
      await Promise.resolve();
    });

    expect(screen.queryByText(/New Delivery/i)).toBeNull();
    vi.useRealTimers();
  });

  it('fetches offers on mount and shows the first one', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [{ ...offer, distance_km: 3.2, rider_earning: 532, customer_name: 'Test User' } as unknown as never],
    });

    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    expect(getOffersForRider).toHaveBeenCalledTimes(1);
    expect(getOffersForRider).toHaveBeenCalledWith('token-123');
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();
    expect(screen.getByText(/3.*km/i)).toBeInTheDocument();
    expect(screen.getByText(/532/)).toBeInTheDocument();
  });

  it('does not fetch offers when rider has active order (audio gate)', async () => {
    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={true} />);
    });

    expect(getOffersForRider).not.toHaveBeenCalled();
    expect(screen.queryByText(/New Delivery/i)).not.toBeInTheDocument();
  });

  it('does not fetch offers while offline', async () => {
    await act(async () => {
      render(<OrderBroadcast isOnline={false} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    expect(getOffersForRider).not.toHaveBeenCalled();
    expect(screen.queryByText(/New Delivery/i)).not.toBeInTheDocument();
  });

  it('fetches offers when hasActiveOrder changes from true to false', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({ success: true, data: [] });

    const { rerender } = await act(async () => {
      return render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={true} />);
    });

    expect(getOffersForRider).not.toHaveBeenCalled();

    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [{ ...offer, id: 'order-queued', order_status: 'preparing', distance_km: 1.5, rider_earning: 515, customer_name: 'Queued Customer' } as unknown as never],
    });

    await act(async () => {
      rerender(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    expect(getOffersForRider).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();
    expect(screen.getByText(/Queued Customer/i)).toBeInTheDocument();
  });

  it('handles fetch error gracefully without crashing', async () => {
    vi.mocked(getOffersForRider).mockRejectedValue(new Error('Network error'));

    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    expect(getOffersForRider).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/New Delivery/i)).not.toBeInTheDocument();
  });

  it('handles getOffersForRider success:false without crashing', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({ success: false, error: 'Invalid session' });

    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    expect(getOffersForRider).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/New Delivery/i)).not.toBeInTheDocument();
  });

  it('shows the stored slab payout with no breakdown when fetched offer has distance_km', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [{ ...offer, id: 'order-bd', distance_km: 2.5, rider_earning: 41, customer_name: 'BD User' } as unknown as never],
    });

    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    expect(screen.getByText('BD User')).toBeInTheDocument();
    expect(screen.getByText('₹41')).toBeInTheDocument();
    expect(screen.queryByText(/Delivery.*35.*Pickup Pay.*6/)).not.toBeInTheDocument();
  });

  it('should fallback to total when breakdown cannot compute (distance null)', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [{ ...offer, id: 'order-nod', order_status: 'preparing', distance_km: null, rider_earning: 500, customer_name: 'NoDist' } as unknown as never],
    });

    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    expect(screen.getByText('NoDist')).toBeInTheDocument();
    expect(screen.getByText(/500/)).toBeInTheDocument();
    expect(screen.queryByText(/Delivery.*135/)).not.toBeInTheDocument();
  });

  it('should check for offers on 30s interval tick', async () => {
    vi.useFakeTimers();
    vi.mocked(getOffersForRider).mockResolvedValue({ success: true, data: [] });

    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [{ ...offer, id: 'order-interval', distance_km: 2, rider_earning: 520, customer_name: 'Interval User' } as unknown as never],
    });
    vi.mocked(getOffersForRider).mockClear();

    await act(async () => {
      vi.advanceTimersByTime(30000);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(getOffersForRider).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Interval User/i)).toBeInTheDocument();

    vi.useRealTimers();
  });

  it('should call acceptOrder and dismiss modal via polling-fetched order when Accept is clicked', async () => {
    const onAccept = vi.fn();
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [offer as unknown as never],
    });
    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} onAccept={onAccept} />);
    });
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId('broadcast-accept-btn'));
    });
    await waitFor(() => expect(acceptOrder).toHaveBeenCalledWith('token-123', 'order-1', 'rider-1'));
    expect(onAccept).toHaveBeenCalled();
    expect(screen.queryByText(/New Delivery/i)).toBeNull();
  });

  it('should keep card and show error toast when accept fails (no silent clear)', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [offer as unknown as never],
    });
    vi.mocked(acceptOrder).mockResolvedValue({ success: false, error: 'Order already taken or no longer available' } as unknown as never);
    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId('broadcast-accept-btn'));
    });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('Order already taken or no longer available', 'error'));
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();
    expect(screen.getByText('Alice')).toBeInTheDocument();
  });

  it('should dismiss broadcast via polling-fetched order when Reject succeeds', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [offer as unknown as never],
    });
    vi.mocked(rejectOffer).mockResolvedValue({ success: true });
    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId('broadcast-reject-btn'));
    });
    await waitFor(() => expect(rejectOffer).toHaveBeenCalledWith('token-123', 'order-1'));
    expect(screen.queryByText(/New Delivery/i)).toBeNull();
  });

  it('should keep card and show error toast when reject fails', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [offer as unknown as never],
    });
    vi.mocked(rejectOffer).mockResolvedValue({ success: false, error: 'Network error' });
    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId('broadcast-reject-btn'));
    });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('Could not dismiss offer: Network error', 'error'));
    expect(rejectOffer).toHaveBeenCalledWith('token-123', 'order-1');
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();
  });

  it('should clear polling-fetched broadcast and stop audio when toggled offline', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [offer as unknown as never],
    });
    let rerender: ReturnType<typeof render>['rerender'];
    await act(async () => {
      ({ rerender } = render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />));
    });
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();
    await act(async () => {
      rerender!(<OrderBroadcast isOnline={false} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });
    expect(screen.queryByText(/New Delivery/i)).toBeNull();
  });

  it('should trigger loop vibration while polling-fetched broadcast order is active', async () => {
    vi.useFakeTimers();
    const vibrateSpy = vi.spyOn(navigator, 'vibrate');
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [offer as unknown as never],
    });
    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });
    expect(vibrateSpy).toHaveBeenCalledWith([500, 200, 500, 200]);
    vibrateSpy.mockClear();
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    expect(vibrateSpy).toHaveBeenCalledWith([500, 200, 500, 200]);
    vi.useRealTimers();
  });

  it('F25: skips the 30s poll while the page is hidden', async () => {
    vi.useFakeTimers();
    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

    await act(async () => {
      render(<OrderBroadcast isOnline={true} hasActiveOrder={false} sessionToken="token-123" riderId="rider-1" />);
    });

    const initialCalls = vi.mocked(getOffersForRider).mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(90000);
    });

    expect(vi.mocked(getOffersForRider).mock.calls.length).toBe(initialCalls);
    hiddenSpy.mockRestore();
    vi.useRealTimers();
  });

  it('refreshes immediately and rings the bell on a foreground offer-refresh signal when eligible', async () => {
    vi.useFakeTimers();
    vi.mocked(getOffersForRider).mockResolvedValue({ success: true, data: [] });

    await act(async () => {
      render(<OrderBroadcast isOnline={true} hasActiveOrder={false} sessionToken="token-123" riderId="rider-1" />);
    });
    expect(screen.queryByText(/New Delivery/i)).toBeNull();

    vi.mocked(getOffersForRider).mockClear();
    audioPlayMock.mockClear();
    vi.mocked(getOffersForRider).mockResolvedValueOnce({
      success: true,
      data: [{ ...offer, id: 'order-push-1', customer_name: 'Push Rider Order' } as unknown as never],
    });

    await act(async () => {
      emitRiderOfferRefresh();
      await Promise.resolve();
    });

    expect(getOffersForRider).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/New Delivery/i)).toBeInTheDocument();
    expect(screen.getByText('Push Rider Order')).toBeInTheDocument();
    expect(audioPlayMock).toHaveBeenCalledTimes(1);

    // Dedupe: emitting again while an offer is already displayed does not re-fetch or re-ring
    vi.mocked(getOffersForRider).mockClear();
    audioPlayMock.mockClear();
    await act(async () => {
      emitRiderOfferRefresh();
      await Promise.resolve();
    });
    expect(getOffersForRider).not.toHaveBeenCalled();
    expect(audioPlayMock).not.toHaveBeenCalled();

    // The 30s fallback poll still fires
    vi.mocked(getOffersForRider).mockClear();
    vi.mocked(getOffersForRider).mockResolvedValueOnce({
      success: true,
      data: [{ ...offer, id: 'order-push-1', customer_name: 'Push Rider Order' } as unknown as never],
    });
    await act(async () => {
      vi.advanceTimersByTime(30000);
      await Promise.resolve();
    });
    expect(getOffersForRider).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it('suppresses the foreground offer-refresh signal when hidden, offline, or carrying an active order', async () => {
    vi.useFakeTimers();

    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    let rerender: ReturnType<typeof render>['rerender'];
    await act(async () => {
      ({ rerender } = render(<OrderBroadcast isOnline={true} hasActiveOrder={false} sessionToken="token-123" riderId="rider-1" />));
    });
    const afterMountCalls = vi.mocked(getOffersForRider).mock.calls.length;
    await act(async () => {
      emitRiderOfferRefresh();
      await Promise.resolve();
    });
    expect(vi.mocked(getOffersForRider).mock.calls.length).toBe(afterMountCalls);
    hiddenSpy.mockRestore();

    await act(async () => {
      rerender!(<OrderBroadcast isOnline={false} hasActiveOrder={false} sessionToken="token-123" riderId="rider-1" />);
    });
    vi.mocked(getOffersForRider).mockClear();
    await act(async () => {
      emitRiderOfferRefresh();
      await Promise.resolve();
    });
    expect(getOffersForRider).not.toHaveBeenCalled();

    await act(async () => {
      rerender!(<OrderBroadcast isOnline={true} hasActiveOrder={true} sessionToken="token-123" riderId="rider-1" />);
    });
    vi.mocked(getOffersForRider).mockClear();
    await act(async () => {
      emitRiderOfferRefresh();
      await Promise.resolve();
    });
    expect(getOffersForRider).not.toHaveBeenCalled();

    vi.useRealTimers();
  });

  it('shows only the total payout without component labels', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [{ ...offer, rider_earning: 67 } as unknown as never],
    });

    await act(async () => {
      render(<OrderBroadcast isOnline={true} hasActiveOrder={false} sessionToken="token-123" riderId="rider-1" />);
    });

    expect(screen.getByText('₹67')).toBeInTheDocument();
    expect(screen.queryByText(/Base pay|Return pay|Peak pay/i)).not.toBeInTheDocument();
  });

  const secondOrderOffer = {
    activeOrderId: 'active-order-1',
    candidateOrderId: 'candidate-order-1',
    stopOrder: ['candidate-order-1', 'active-order-1'],
    firstOrderId: 'candidate-order-1',
    secondOrderId: 'active-order-1',
    combinedPayout: 84,
    currentEarning: 52,
    additionalEarning: 32,
    firstStopPayout: { orderId: 'candidate-order-1', basePay: 20, returnPay: 0, peakPay: 6, total: 26 },
    secondStopPayout: { orderId: 'active-order-1', basePay: 46, returnPay: 9, peakPay: 3, total: 58 },
    route: {
      riderLocation: { lat: 24.79, lng: 85.01, updatedAt: new Date().toISOString() },
      restaurant: { lat: 24.79, lng: 85.01 },
      legs: {
        riderToRestaurant: { distanceKm: 0.5, durationSeconds: 120 },
        restaurantToFirstStop: { distanceKm: 1, durationSeconds: 180 },
        restaurantToSecondStop: { distanceKm: 2, durationSeconds: 360 },
        firstStopToSecondStop: { distanceKm: 0.8, durationSeconds: 150 },
      },
    },
    deadlines: {
      firstOrder: { orderId: 'candidate-order-1', deadlineAtMs: 1, source: 'prep_deadline', soloTravelSeconds: 180, soloDistanceKm: 1 },
      secondOrder: { orderId: 'active-order-1', deadlineAtMs: 2, source: 'prep_deadline', soloTravelSeconds: 360, soloDistanceKm: 2 },
    },
    version: 'abc123',
  };

  it('shows an inline non-blocking second-order offer card without audio or vibration', async () => {
    const vibrateSpy = vi.spyOn(navigator, 'vibrate');
    vibrateSpy.mockClear();
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [],
      secondOrderOffer,
    } as unknown as never);

    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    const card = screen.getByTestId('second-order-offer');
    expect(card).toHaveAttribute('data-order-id', 'candidate-order-1');
    expect(card).toHaveTextContent('Combined trip payout: ₹84');
    expect(card).toHaveTextContent('Additional earnings: ₹32 vs current assignment ₹52');
    expect(screen.getByTestId('second-order-accept-btn')).toBeInTheDocument();
    expect(screen.getByTestId('second-order-decline-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('broadcast-offer')).not.toBeInTheDocument();
    expect(screen.queryByText(/New Delivery/i)).not.toBeInTheDocument();
    expect(audioPlayMock).not.toHaveBeenCalled();
    expect(vibrateSpy).not.toHaveBeenCalled();
  });

  it('accepts a second-order offer through acceptSecondOrderOffer and notifies parent', async () => {
    const onAccept = vi.fn();
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [],
      secondOrderOffer,
    } as unknown as never);
    await act(async () => {
      render(
        <OrderBroadcast
          isOnline={true}
          riderId="rider-1"
          sessionToken="token-123"
          hasActiveOrder={false}
          onAccept={onAccept}
        />,
      );
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('second-order-accept-btn'));
    });

    await waitFor(() =>
      expect(acceptSecondOrderOffer).toHaveBeenCalledWith('token-123', 'rider-1', secondOrderOffer),
    );
    expect(acceptOrder).not.toHaveBeenCalled();
    expect(onAccept).toHaveBeenCalled();
    expect(screen.queryByTestId('second-order-offer')).not.toBeInTheDocument();
  });

  it('ignores duplicate second-order accept clicks while a request is in flight', async () => {
    const onAccept = vi.fn();
    let resolveAccept!: (value: { success: boolean }) => void;
    vi.mocked(acceptSecondOrderOffer).mockReturnValue(
      new Promise((resolve) => {
        resolveAccept = resolve;
      }) as unknown as ReturnType<typeof acceptSecondOrderOffer>,
    );
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [],
      secondOrderOffer,
    } as unknown as never);
    await act(async () => {
      render(
        <OrderBroadcast
          isOnline={true}
          riderId="rider-1"
          sessionToken="token-123"
          hasActiveOrder={false}
          onAccept={onAccept}
        />,
      );
    });

    const acceptBtn = screen.getByTestId('second-order-accept-btn') as HTMLButtonElement;
    const declineBtn = screen.getByTestId('second-order-decline-btn') as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(acceptBtn);
      fireEvent.click(acceptBtn);
    });

    expect(acceptSecondOrderOffer).toHaveBeenCalledTimes(1);
    expect(acceptBtn.disabled).toBe(true);
    expect(declineBtn.disabled).toBe(true);
    expect(onAccept).not.toHaveBeenCalled();

    await act(async () => {
      resolveAccept({ success: true });
      await Promise.resolve();
    });

    await waitFor(() => expect(onAccept).toHaveBeenCalledTimes(1));
    expect(acceptSecondOrderOffer).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('second-order-offer')).not.toBeInTheDocument();
  });

  it('ignores duplicate second-order decline clicks while a request is in flight', async () => {
    let resolveDecline!: (value: { success: boolean }) => void;
    vi.mocked(rejectOffer).mockReturnValue(
      new Promise((resolve) => {
        resolveDecline = resolve;
      }),
    );
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [],
      secondOrderOffer,
    } as unknown as never);
    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    const declineBtn = screen.getByTestId('second-order-decline-btn') as HTMLButtonElement;
    const acceptBtn = screen.getByTestId('second-order-accept-btn') as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(declineBtn);
      fireEvent.click(declineBtn);
    });

    expect(rejectOffer).toHaveBeenCalledTimes(1);
    expect(declineBtn.disabled).toBe(true);
    expect(acceptBtn.disabled).toBe(true);

    await act(async () => {
      resolveDecline({ success: true });
      await Promise.resolve();
    });

    await waitFor(() => expect(rejectOffer).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('second-order-offer')).not.toBeInTheDocument();
  });

  it('refreshes a stale second-order offer after a rejected acceptance and shows the new quote', async () => {
    const refreshedOffer = {
      ...secondOrderOffer,
      combinedPayout: 90,
      additionalEarning: 38,
      version: 'def456',
    };
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [],
      secondOrderOffer,
    } as unknown as never);
    vi.mocked(acceptSecondOrderOffer).mockResolvedValue({
      success: false,
      code: 'CHANGED_PAYOUT',
      refresh: true,
      error: 'The payout changed. Refreshing the latest offer.',
    } as unknown as never);

    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });
    expect(screen.getByTestId('second-order-offer')).toHaveTextContent('Combined trip payout: ₹84');

    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [],
      secondOrderOffer: refreshedOffer,
    } as unknown as never);
    await act(async () => {
      fireEvent.click(screen.getByTestId('second-order-accept-btn'));
    });

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('The payout changed. Refreshing the latest offer.', 'error'));
    await waitFor(() =>
      expect(screen.getByTestId('second-order-offer')).toHaveTextContent('Combined trip payout: ₹90'),
    );
    expect(screen.getByTestId('second-order-offer')).toHaveTextContent('Additional earnings: ₹38 vs current assignment ₹52');
  });

  it('declines a second-order offer for the candidate order and clears the card', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [],
      secondOrderOffer,
    } as unknown as never);
    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('second-order-decline-btn'));
    });

    await waitFor(() => expect(rejectOffer).toHaveBeenCalledWith('token-123', 'candidate-order-1'));
    expect(screen.queryByTestId('second-order-offer')).not.toBeInTheDocument();
    expect(acceptSecondOrderOffer).not.toHaveBeenCalled();
  });

  it('keeps the second-order card and shows a toast when decline fails', async () => {
    vi.mocked(getOffersForRider).mockResolvedValue({
      success: true,
      data: [],
      secondOrderOffer,
    } as unknown as never);
    vi.mocked(rejectOffer).mockResolvedValue({ success: false, error: 'Network error' });
    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('second-order-decline-btn'));
    });

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('Could not dismiss offer: Network error', 'error'));
    expect(screen.getByTestId('second-order-offer')).toBeInTheDocument();
  });

  it('clears a second-order offer when the next poll returns none', async () => {
    vi.useFakeTimers();
    vi.mocked(getOffersForRider)
      .mockResolvedValueOnce({ success: true, data: [], secondOrderOffer } as unknown as never)
      .mockResolvedValue({ success: true, data: [], secondOrderOffer: null } as unknown as never);
    await act(async () => {
      render(<OrderBroadcast isOnline={true} riderId="rider-1" sessionToken="token-123" hasActiveOrder={false} />);
    });
    expect(screen.getByTestId('second-order-offer')).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(30000);
      await Promise.resolve();
    });
    expect(screen.queryByTestId('second-order-offer')).not.toBeInTheDocument();
    vi.useRealTimers();
  });
});
