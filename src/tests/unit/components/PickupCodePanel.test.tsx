import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import PickupCodePanel from '@/components/owner/PickupCodePanel';

const mocks = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  getOrderPickupCode: vi.fn(),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  getOrderPickupCode: mocks.getOrderPickupCode,
}));

describe('PickupCodePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchMock.mockReset();
    vi.stubGlobal('fetch', mocks.fetchMock);
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows the code and the rider-entry instruction via GET endpoint without Server Action', async () => {
    mocks.fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: { code: '123456' } }),
    });

    render(<PickupCodePanel orderId="order-1" orderStatus="ready" />);

    expect(await screen.findByText('123456')).toBeInTheDocument();
    expect(screen.getByText(/rider enters it in the app/i)).toBeInTheDocument();
    expect(mocks.fetchMock).toHaveBeenCalledWith(
      '/api/admin/orders/order-1/pickup-code',
      expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
    );
    expect(mocks.getOrderPickupCode).not.toHaveBeenCalled();
  });

  it('renders nothing when the code is closed', async () => {
    mocks.fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: { code: null } }),
    });

    const { container } = render(<PickupCodePanel orderId="order-1" orderStatus="ready" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(container).toBeEmptyDOMElement();
  });

  it('fetches once on mount and does NOT poll every 5s', async () => {
    vi.useFakeTimers();
    mocks.fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: { code: '6543' } }),
    });

    render(<PickupCodePanel orderId="order-1" orderStatus="preparing" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    expect(mocks.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes when orderStatus changes and on visibilitychange recovery', async () => {
    mocks.fetchMock
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: { code: null } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: { code: '8899' } }),
      });

    const { rerender } = render(<PickupCodePanel orderId="order-1" orderStatus="preparing" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('pickup-code-panel')).not.toBeInTheDocument();

    // Transitioning preparing -> ready triggers a fresh lookup.
    rerender(<PickupCodePanel orderId="order-1" orderStatus="ready" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('pickup-code-panel')).not.toBeInTheDocument();

    // Returning to visible tab recovers when code was null/failed.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(mocks.fetchMock).toHaveBeenCalledTimes(3);
    expect(await screen.findByText('8899')).toBeInTheDocument();
  });

  it('resets the code when orderId changes', async () => {
    mocks.fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: { code: '1111' } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: { code: null } }),
      });

    const { rerender } = render(<PickupCodePanel orderId="order-1" orderStatus="ready" />);
    expect(await screen.findByText('1111')).toBeInTheDocument();

    rerender(<PickupCodePanel orderId="order-2" orderStatus="ready" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('1111')).not.toBeInTheDocument();
    expect(mocks.fetchMock).toHaveBeenLastCalledWith(
      '/api/admin/orders/order-2/pickup-code',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('aborts a hanging lookup on bounded timeout without throwing', async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    mocks.fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    const { container } = render(<PickupCodePanel orderId="order-1" orderStatus="ready" />);
    expect(capturedSignal?.aborted).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(capturedSignal?.aborted).toBe(true);
    expect(container).toBeEmptyDOMElement();
  });
});
