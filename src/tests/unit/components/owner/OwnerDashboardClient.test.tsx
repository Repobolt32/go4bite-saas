import { render, act, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toOrderRecord } from '@/types/orders';
import type { OrderRow } from '@/types/orders';

const mocks = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  dispatchOrder: vi.fn(),
  markFoodReady: vi.fn(),
  toastPush: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => mocks.searchParams,
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: mocks.toastPush }),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/app/actions/ownerActions', () => ({
  acceptOrder: vi.fn(),
  markFoodReady: mocks.markFoodReady,
  dispatchOrder: mocks.dispatchOrder,
  markDeliveredByOwner: vi.fn(),
  ownerConfirmDelivery: vi.fn(),
  cancelOrderByOwner: vi.fn(),
  toggleOnlineStatus: vi.fn(),
  combineAndDispatch: vi.fn(),
  combineHeldPair: vi.fn(),
  bookForRapido: vi.fn(),
  unbookRapido: vi.fn(),
  getRiderInfoById: vi.fn(() => Promise.resolve(null)),
  getWeeklyRiderPayouts: vi.fn(() => Promise.resolve({ success: true, data: [] })),
}));

const staleOrderRow = {
  id: '00000000-0000-0000-0000-000000000001',
  friendly_id: '#1001',
  customer_name: 'Stale Customer',
  customer_phone: '9876543210',
  delivery_address: '123 Test St',
  order_status: 'confirmed',
  payment_status: 'pending',
  payment_method: 'cod',
  total_amount: 500,
  items: [{ name: 'Test Item', quantity: 1, price: 500 }],
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
} as unknown as OrderRow;

let snapshotOrders: OrderRow[] = [];

const flushAsync = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

function isOrdersListUrl(url: string) {
  if (url !== '/api/admin/orders' && !url.startsWith('/api/admin/orders?')) return false;
  const parsed = new URL(url, 'http://localhost');
  return parsed.pathname === '/api/admin/orders' && !parsed.searchParams.has('view');
}

function callsFor(prefix: string) {
  return mocks.fetchMock.mock.calls.filter(([url]) => {
    const u = String(url);
    if (prefix === '/api/admin/orders') return isOrdersListUrl(u);
    return u.startsWith(prefix);
  });
}

function okWith(data: unknown) {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: async () => ({ success: true, data }),
  });
}

function emptyOk(data: unknown = []) {
  return okWith(data);
}

describe('OwnerDashboardClient poll gate (F1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    snapshotOrders = [];
    mocks.searchParams = new URLSearchParams();
    mocks.dispatchOrder.mockReset();
    mocks.markFoodReady.mockReset();
    mocks.fetchMock.mockReset();
    mocks.fetchMock.mockImplementation((url: string) => {
      const u = String(url);
      if (isOrdersListUrl(u)) return emptyOk(snapshotOrders);
      if (u.startsWith('/api/admin/dashboard-snapshot')) {
        return emptyOk({ penaltyCandidates: [], cancelledFingerprint: 'fp-0' });
      }
      if (u.startsWith('/api/admin/orders?')) {
        const parsed = new URL(u, 'http://localhost');
        if (parsed.searchParams.get('view') === 'cancelled') {
          return emptyOk({
            orders: [],
            linkedOrder: null,
            highlightedId: null,
            returns: {},
            query: '',
            page: 1,
            nextPage: null,
          });
        }
      }
      return emptyOk([]);
    });
    vi.stubGlobal('fetch', mocks.fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does not fetch advisories or orders on ticks while document.hidden', async () => {
    vi.useFakeTimers();
    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

    try {
      render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
      await act(async () => {
        await Promise.resolve();
      });

      // Mount-time advisory fetches already happened; ticks while hidden must add none.
      const callsAfterMount = mocks.fetchMock.mock.calls.length;
      expect(callsAfterMount).toBeGreaterThan(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15000);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15000);
      });

      expect(mocks.fetchMock.mock.calls.length).toBe(callsAfterMount);
    } finally {
      hiddenSpy.mockRestore();
    }
  });

  it('refreshes orders and all advisories immediately when the tab becomes visible again', async () => {
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    await flushAsync();
    mocks.fetchMock.mockClear();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    await waitFor(() => expect(callsFor('/api/admin/orders')).toHaveLength(1));
    expect(callsFor('/api/admin/batch-recommendations')).toHaveLength(1);
    expect(callsFor('/api/admin/lost-batch-alerts')).toHaveLength(1);
    expect(callsFor('/api/admin/pending-returns')).toHaveLength(1);
    expect(callsFor('/api/admin/dashboard-snapshot')).toHaveLength(1);
    expect(callsFor('/api/admin/orders')[0]).toEqual([
      expect.stringMatching(/^\/api\/admin\/orders/),
      expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
    ]);
  });

  it('drops a pending row accepted elsewhere when the tab becomes visible', async () => {
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    snapshotOrders = [{ ...staleOrderRow, order_status: 'preparing' }];

    render(
      <OwnerDashboardClient
        initialOrders={[toOrderRecord(staleOrderRow)]}
        initialOnlineStatus={true}
      />,
    );

    expect(screen.getByRole('button', { name: /accept/i })).toBeInTheDocument();
    // Let the mount advisory fetches settle before triggering the visibility refresh.
    await flushAsync();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /accept/i })).not.toBeInTheDocument(),
    );
  });

  it('enforces single-flight so overlapping ticks and visibility refreshes do not stack orders fetches', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    let resolvePending!: (value: unknown) => void;
    let ordersCalls = 0;
    mocks.fetchMock.mockImplementation((url: string) => {
      if (isOrdersListUrl(String(url))) {
        ordersCalls += 1;
        if (ordersCalls === 1) {
          return new Promise((resolve) => {
            resolvePending = resolve;
          });
        }
      }
      return emptyOk([]);
    });

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    await act(async () => {
      await Promise.resolve();
    });

    // First poll tick starts an in-flight GET /api/admin/orders request.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(1);

    // Overlapping visibilitychange while still in-flight must not start a second request.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(1);

    // Resolving the in-flight request frees the single-flight guard for the next tick.
    await act(async () => {
      resolvePending({
        ok: true,
        json: async () => ({ success: true, data: [] }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(2);
  });

  it('aborts a hanging orders fetch after 10s, keeps current orders, and shows no error toast', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    let capturedSignal: AbortSignal | undefined;
    mocks.fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (isOrdersListUrl(String(url))) {
        capturedSignal = init?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          capturedSignal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      }
      return emptyOk([]);
    });

    render(
      <OwnerDashboardClient
        initialOrders={[toOrderRecord(staleOrderRow)]}
        initialOnlineStatus={true}
      />,
    );

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(1);
    expect(capturedSignal?.aborted).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9999);
    });
    expect(capturedSignal?.aborted).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(capturedSignal?.aborted).toBe(true);
    expect(screen.getByText('Stale Customer')).toBeInTheDocument();
    expect(mocks.toastPush).not.toHaveBeenCalled();
  });

  it('applies bounded exponential backoff on failures and resets to 15s cadence on success', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    const orderResponses: Array<() => Promise<unknown>> = [
      () => Promise.resolve({ ok: false, status: 500 }),
      () => Promise.reject(new Error('network down')),
      () => Promise.resolve({ ok: false, status: 503 }),
      () => Promise.resolve({ ok: false, status: 500 }),
      () => emptyOk([]),
      () => emptyOk([]),
    ];
    mocks.fetchMock.mockImplementation((url: string) => {
      if (isOrdersListUrl(String(url))) {
        const next = orderResponses.shift();
        return next ? next() : emptyOk([]);
      }
      return emptyOk([]);
    });

    render(
      <OwnerDashboardClient
        initialOrders={[toOrderRecord(staleOrderRow)]}
        initialOnlineStatus={true}
      />,
    );

    // t=15s: Poll 1 fails (streak=1, backoff=30s -> next eligible at t=45s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(1);
    expect(screen.getByText('Stale Customer')).toBeInTheDocument();
    expect(mocks.toastPush).not.toHaveBeenCalled();

    // t=30s: skipped during 30s backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(1);

    // t=45s: Poll 2 retries and fails (streak=2, backoff=60s -> next eligible at t=105s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(2);

    // t=60s, 75s, 90s: skipped during 60s backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(2);

    // t=105s: Poll 3 retries and fails (streak=3, backoff=120s -> next eligible at t=225s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(3);

    // t=120s..210s: skipped during 120s backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(105000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(3);

    // t=225s: Poll 4 retries and fails (streak=4, capped at 120s -> next eligible at t=345s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(4);

    // t=240s..330s: skipped during capped 120s backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(105000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(4);

    // t=345s: Poll 5 succeeds and resets backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(5);

    // t=360s: Poll 6 resumes healthy 15s cadence immediately.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(6);
    expect(mocks.toastPush).not.toHaveBeenCalled();
  });

  it('allows visibilitychange to trigger recovery during backoff and resets cadence on success', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    const orderResponses: Array<() => Promise<unknown>> = [
      () => Promise.resolve({ ok: false, status: 500 }),
      () =>
        Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: [{ ...staleOrderRow, order_status: 'preparing' }],
          }),
        }),
      () =>
        Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: [{ ...staleOrderRow, order_status: 'preparing' }],
          }),
        }),
    ];
    mocks.fetchMock.mockImplementation((url: string) => {
      if (isOrdersListUrl(String(url))) {
        const next = orderResponses.shift();
        return next ? next() : emptyOk([]);
      }
      return emptyOk([]);
    });

    render(
      <OwnerDashboardClient
        initialOrders={[toOrderRecord(staleOrderRow)]}
        initialOnlineStatus={true}
      />,
    );

    // Poll 1 fails -> enters 30s backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(1);

    // Visibility recovery bypasses backoff immediately when not in flight and succeeds.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /accept/i })).not.toBeInTheDocument();

    // Next 15s tick runs normally because recovery reset the backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(3);
  });

  it('forwards the active ?q= search parameter to GET /api/admin/orders on refresh', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    mocks.searchParams = new URLSearchParams('q=Riya+9876');

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });

    const orderCalls = callsFor('/api/admin/orders');
    expect(orderCalls).toHaveLength(1);
    const calledUrl = new URL(orderCalls[0][0] as string, 'http://localhost');
    expect(calledUrl.pathname).toBe('/api/admin/orders');
    expect(calledUrl.searchParams.get('q')).toBe('Riya 9876');
  });

  it('enforces single-flight, 10s timeout abort, and bounded backoff for advisories', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    let capturedSignal: AbortSignal | undefined;
    let recCalls = 0;

    mocks.fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/admin/batch-recommendations') {
        recCalls += 1;
        if (recCalls === 1) {
          capturedSignal = init?.signal ?? undefined;
          return new Promise((_resolve, reject) => {
            capturedSignal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            });
          });
        }
        if (recCalls === 2) {
          return Promise.resolve({ ok: false, status: 500 });
        }
      }
      return emptyOk([]);
    });

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);

    // Mount starts recommendation fetch #1 (hanging).
    expect(callsFor('/api/admin/batch-recommendations')).toHaveLength(1);
    expect(capturedSignal?.aborted).toBe(false);

    // Overlapping visibilitychange while still in-flight must not stack a second request.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(callsFor('/api/admin/batch-recommendations')).toHaveLength(1);

    // At 10s, hanging advisory aborts and records failure (streak=1, backoff=30s -> next eligible at t=40s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(capturedSignal?.aborted).toBe(true);
    expect(mocks.toastPush).not.toHaveBeenCalled();

    // t=15s tick: skipped due to 30s backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(callsFor('/api/admin/batch-recommendations')).toHaveLength(1);

    // t=30s tick: still in 30s backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/batch-recommendations')).toHaveLength(1);

    // t=45s tick: retries and fails (streak=2, backoff=60s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/batch-recommendations')).toHaveLength(2);

    // Visibility recovery bypasses backoff and succeeds -> resets cadence to 15s.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(callsFor('/api/admin/batch-recommendations')).toHaveLength(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/batch-recommendations')).toHaveLength(4);
  });

  it('triggers orders and advisories independently so one hung endpoint never blocks others', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    mocks.fetchMock.mockImplementation((url: string) => {
      // batch-recommendations hangs forever (never resolves or rejects on its own)
      if (url === '/api/admin/batch-recommendations') {
        return new Promise(() => {});
      }
      return emptyOk([]);
    });

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    await act(async () => {
      await Promise.resolve();
    });

    // Even with batch-recommendations hung on mount, lost-batch-alerts and pending-returns ran.
    expect(callsFor('/api/admin/lost-batch-alerts')).toHaveLength(1);
    expect(callsFor('/api/admin/pending-returns')).toHaveLength(1);

    // On the 15s poll tick, orders, lost-batch-alerts, and pending-returns must all fire
    // even while batch-recommendations is still hung.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(1);
    expect(callsFor('/api/admin/lost-batch-alerts')).toHaveLength(2);
    expect(callsFor('/api/admin/pending-returns')).toHaveLength(2);
  });

  it('discards a stale in-flight orders refresh that resolves after a completed dispatch mutation', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    const readyRow = {
      ...staleOrderRow,
      order_status: 'ready',
      updated_at: '2026-12-18T00:00:00.000Z',
    } as unknown as OrderRow;

    let resolveStaleOrders!: (value: unknown) => void;
    let ordersCalls = 0;
    mocks.fetchMock.mockImplementation((url: string) => {
      if (isOrdersListUrl(String(url))) {
        ordersCalls += 1;
        if (ordersCalls === 1) {
          return new Promise((resolve) => {
            resolveStaleOrders = resolve;
          });
        }
      }
      return emptyOk([]);
    });
    mocks.dispatchOrder.mockResolvedValueOnce({
      success: true,
      dispatchedVia: 'owner',
    });

    render(
      <OwnerDashboardClient
        initialOrders={[toOrderRecord(readyRow)]}
        initialOnlineStatus={true}
      />,
    );

    // Start an in-flight GET /api/admin/orders poll while the order is still ready.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(1);

    // Complete Manual dispatch before the in-flight GET resolves.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Manual dispatch/i }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('Manual dispatch')).toBeInTheDocument();

    // Even if the stale in-flight GET later resolves with the pre-dispatch 'ready' row,
    // it must not revert the card back to 'ready' / show Manual dispatch button again.
    await act(async () => {
      resolveStaleOrders({
        ok: true,
        json: async () => ({
          success: true,
          data: [readyRow],
        }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Manual dispatch')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Manual dispatch/i })).not.toBeInTheDocument();
  });

  it('optimistically dispatches only the selected parcel in a batch', async () => {
    const stopOne = {
      ...staleOrderRow,
      id: '00000000-0000-0000-0000-000000000021',
      friendly_id: '#1021',
      customer_name: 'Parcel One',
      order_status: 'ready',
      batch_id: 'batch-1',
      batch_index: 1,
      rider_id: null,
    } as unknown as OrderRow;
    const stopTwo = {
      ...staleOrderRow,
      id: '00000000-0000-0000-0000-000000000022',
      friendly_id: '#1022',
      customer_name: 'Parcel Two',
      order_status: 'ready',
      batch_id: 'batch-1',
      batch_index: 2,
      rider_id: null,
    } as unknown as OrderRow;
    mocks.dispatchOrder.mockResolvedValueOnce({ success: true, dispatchedVia: 'owner' });

    render(
      <OwnerDashboardClient
        initialOrders={[toOrderRecord(stopOne), toOrderRecord(stopTwo)]}
        initialOnlineStatus={true}
      />,
    );

    expect(screen.getAllByRole('button', { name: /Manual dispatch/i })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: /Manual dispatch/i })[0]);

    await waitFor(() => expect(mocks.dispatchOrder).toHaveBeenCalledWith(stopOne.id));
    await waitFor(() =>
      expect(screen.queryAllByRole('button', { name: /Manual dispatch/i })).toHaveLength(1)
    );
    // The sibling stays ready while the dispatched parcel shows Manual dispatch state.
    expect(screen.getAllByText('Manual dispatch').length).toBeGreaterThan(0);
  });

  it('clears the pickup issue label when readiness is reconfirmed', async () => {
    const issueOrder = {
      ...staleOrderRow,
      id: '00000000-0000-0000-0000-000000000031',
      friendly_id: '#1031',
      customer_name: 'Pickup Issue Customer',
      order_status: 'preparing',
      pickup_issue_at: '2027-01-01T10:00:00.000Z',
    } as unknown as OrderRow;
    mocks.markFoodReady.mockResolvedValueOnce({
      success: true,
      data: { order_status: 'ready', food_ready_at: '2027-01-01T10:05:00.000Z' },
    });

    render(
      <OwnerDashboardClient
        initialOrders={[toOrderRecord(issueOrder)]}
        initialOnlineStatus={true}
      />,
    );

    expect(screen.getByTestId('pickup-issue-label')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Food Ready/i }));

    await waitFor(() => expect(mocks.markFoodReady).toHaveBeenCalledWith(issueOrder.id));
    await waitFor(() =>
      expect(screen.queryByTestId('pickup-issue-label')).not.toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: /Manual dispatch/i })).toBeInTheDocument();
  });
});
