import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import RiderPanel from '@/components/owner/RiderPanel';

const mocks = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  getRiderInfoById: vi.fn(),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  getRiderInfoById: mocks.getRiderInfoById,
}));

describe('RiderPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchMock.mockReset();
    vi.stubGlobal('fetch', mocks.fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('fetches once per riderId via GET endpoint and reports presence', async () => {
    const onPresence = vi.fn();
    mocks.fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: { name: 'Vikram', phone: '9123456789', is_online: false },
      }),
    });

    const { rerender } = render(
      <RiderPanel
        orderId="order-1"
        orderStatus="preparing"
        riderId="rider-1"
        riderPhone={null}
        onPresence={onPresence}
      />,
    );

    expect(await screen.findByText(/Vikram — Offline/i)).toBeInTheDocument();
    expect(mocks.fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.fetchMock).toHaveBeenCalledWith(
      '/api/admin/riders/rider-1',
      expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
    );
    expect(mocks.getRiderInfoById).not.toHaveBeenCalled();
    expect(onPresence).toHaveBeenCalledWith(false);

    // Parent re-render with unchanged riderId must not re-fetch.
    rerender(
      <RiderPanel
        orderId="order-1"
        orderStatus="ready"
        riderId="rider-1"
        riderPhone="9123456789"
        onPresence={onPresence}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.fetchMock).toHaveBeenCalledTimes(1);

    // Changing riderId fetches once for the new rider.
    mocks.fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: { name: 'Arjun', phone: '9988776655', is_online: true },
      }),
    });
    rerender(
      <RiderPanel
        orderId="order-1"
        orderStatus="ready"
        riderId="rider-2"
        riderPhone={null}
        onPresence={onPresence}
      />,
    );

    expect(await screen.findByText(/Arjun — 9988776655/i)).toBeInTheDocument();
    expect(mocks.fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.fetchMock).toHaveBeenLastCalledWith(
      '/api/admin/riders/rider-2',
      expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
    );
    expect(onPresence).toHaveBeenLastCalledWith(true);
  });

  it('fails open without offline chip when fetch errors, returns 404/null, or aborts on timeout', async () => {
    vi.useFakeTimers();
    const onPresence = vi.fn();

    let capturedSignal: AbortSignal | undefined;
    mocks.fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    render(
      <RiderPanel
        orderId="order-1"
        orderStatus="ready"
        riderId="rider-timeout"
        riderPhone={null}
        onPresence={onPresence}
      />,
    );

    expect(capturedSignal?.aborted).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(capturedSignal?.aborted).toBe(true);
    expect(screen.getByText(/Rider — assigned/i)).toBeInTheDocument();
    expect(screen.queryByText(/Offline/i)).not.toBeInTheDocument();
    expect(onPresence).not.toHaveBeenCalledWith(false);
  });

  it('renders the pre-assignment states without fetching when no rider is assigned', () => {
    render(<RiderPanel orderId="order-1" orderStatus="preparing" riderId={null} riderPhone={null} />);
    expect(screen.getByText(/Waiting for rider/i)).toBeInTheDocument();
    expect(mocks.fetchMock).not.toHaveBeenCalled();

    render(<RiderPanel orderId="order-2" orderStatus="ready" riderId={null} riderPhone={null} />);
    expect(screen.getByText(/No rider — waiting for pickup/i)).toBeInTheDocument();
    expect(mocks.fetchMock).not.toHaveBeenCalled();
  });

  it('fails open when the rider lookup returns an error response or empty data', async () => {
    const onPresence = vi.fn();
    mocks.fetchMock
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, data: null }) });

    const flushAsync = async () => {
      await act(async () => {
        for (let i = 0; i < 8; i += 1) await Promise.resolve();
      });
    };

    const { rerender } = render(
      <RiderPanel
        orderId="order-1"
        orderStatus="ready"
        riderId="rider-a"
        riderPhone={null}
        onPresence={onPresence}
      />,
    );
    await flushAsync();
    expect(mocks.fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Rider — assigned/i)).toBeInTheDocument();

    rerender(
      <RiderPanel
        orderId="order-1"
        orderStatus="ready"
        riderId="rider-b"
        riderPhone={null}
        onPresence={onPresence}
      />,
    );
    await flushAsync();
    expect(mocks.fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Rider — assigned/i)).toBeInTheDocument();
    expect(screen.queryByText(/Offline/i)).not.toBeInTheDocument();
    // Fail-open: presence stays unknown (null reset on reassignment), never false.
    expect(onPresence.mock.calls.every(([value]) => value === null)).toBe(true);
  });
});
