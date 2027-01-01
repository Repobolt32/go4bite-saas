import { render, act, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { CancelledOrdersPage } from '@/lib/cancelledOrdersRead';
import type { CompletedOrdersPage } from '@/lib/completedOrdersRead';
import {
  makeCancelledOrder,
  makeCancelledReturn,
  makeCompletedOrder,
} from '../../helpers/ownerOrderFixtures';

const mocks = vi.hoisted(() => ({
  fetchMock: vi.fn(),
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
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
      <div {...props}>{children}</div>
    ),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/app/actions/ownerActions', () => ({
  acceptOrder: vi.fn(),
  markFoodReady: vi.fn(),
  dispatchOrder: vi.fn(),
  markDeliveredByOwner: vi.fn(),
  ownerConfirmDelivery: vi.fn(),
  cancelOrderByOwner: vi.fn(),
  toggleOnlineStatus: vi.fn(),
  combineAndDispatch: vi.fn(),
  combineHeldPair: vi.fn(),
  bookForRapido: vi.fn(),
  unbookRapido: vi.fn(),
  confirmFoodReturn: vi.fn(() => Promise.resolve({ success: true })),
  forceCloseReturn: vi.fn(() => Promise.resolve({ success: true })),
  getRiderInfoById: vi.fn(() => Promise.resolve(null)),
  getWeeklyRiderPayouts: vi.fn(() => Promise.resolve({ success: true, data: [] })),
}));

vi.mock('@/app/actions/returnOtpActions', () => ({
  getOrderReturnOtp: vi.fn(() =>
    Promise.resolve({ success: true, data: { otp: null, expiresAt: null, attempts: 0, lockedUntil: null } }),
  ),
}));

vi.mock('@/components/owner/UnreachableReportsPanel', () => ({ default: () => null }));
vi.mock('@/components/owner/RiderPayoutsPanel', () => ({
  default: () => <div data-testid="rider-payouts" />,
}));
vi.mock('@/components/owner/RiderPanel', () => ({ default: () => null }));
vi.mock('@/components/owner/RapidoDispatch', () => ({ default: () => null }));
vi.mock('@/components/owner/ReturnPenaltyControl', () => ({ default: () => null }));
vi.mock('@/components/owner/ReturnOtpPanel', () => ({ default: () => null }));
vi.mock('@/components/owner/ReturnControl', () => ({
  default: (props: {
    orderId: string;
    codeSlot?: React.ReactNode;
    onDone?: () => void;
    onOpenPenalty?: () => void;
  }) => (
    <div data-testid="mock-return-control" data-order-id={props.orderId}>
      {props.codeSlot}
      <button type="button" data-testid="mock-return-done" onClick={() => props.onDone?.()}>
        done
      </button>
      <button
        type="button"
        data-testid="mock-return-penalty"
        onClick={() => props.onOpenPenalty?.()}
      >
        penalty
      </button>
    </div>
  ),
}));

import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';

interface ResponseLike {
  ok: boolean;
  status: number;
  json?: () => Promise<unknown>;
}

function okWith(data: unknown): ResponseLike {
  return {
    ok: true,
    status: 200,
    json: async () => ({ success: true, data }),
  };
}

const ORDER_LINKED_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function cancelledPage(overrides: Partial<CancelledOrdersPage> = {}): CancelledOrdersPage {
  return {
    orders: [],
    linkedOrder: null,
    highlightedId: null,
    returns: {},
    query: '',
    page: 1,
    nextPage: null,
    ...overrides,
  };
}

function completedPage(overrides: Partial<CompletedOrdersPage> = {}): CompletedOrdersPage {
  return {
    orders: [],
    query: '',
    page: 1,
    nextPage: null,
    ...overrides,
  };
}

const state = {
  currentFingerprint: 'fp-0',
  snapshotFailed: false,
  cancelledHandler:
    null as null | ((url: URL, init?: RequestInit) => Promise<ResponseLike> | ResponseLike | undefined),
  allHandler:
    null as null | ((url: URL, init?: RequestInit) => Promise<ResponseLike> | ResponseLike | undefined),
};

function makeUrl(url: string): URL {
  return new URL(url, 'http://localhost');
}

function allFetchUrls(): string[] {
  return mocks.fetchMock.mock.calls.map(([url]) => String(url));
}

function callsForView(view: 'cancelled' | 'all'): string[] {
  return allFetchUrls().filter((raw) => {
    if (!raw.startsWith('/api/admin/orders?')) return false;
    return makeUrl(raw).searchParams.get('view') === view;
  });
}

function activeOrdersCalls(): string[] {
  return allFetchUrls().filter((raw) => {
    if (raw !== '/api/admin/orders' && !raw.startsWith('/api/admin/orders?')) return false;
    return !makeUrl(raw).searchParams.has('view');
  });
}

function callsTo(pathname: string): string[] {
  return allFetchUrls().filter((raw) => makeUrl(raw).pathname === pathname);
}

const flushAsync = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const flushMicrotasks = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

describe('OwnerDashboardClient — three-view owner orders shell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.currentFingerprint = 'fp-0';
    state.snapshotFailed = false;
    state.cancelledHandler = null;
    state.allHandler = null;
    mocks.searchParams = new URLSearchParams();
    window.history.replaceState(null, '', '/admin/orders');
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });

    mocks.fetchMock.mockImplementation((input: string, init?: RequestInit) => {
      const url = makeUrl(String(input));
      if (url.pathname === '/api/admin/orders') {
        const view = url.searchParams.get('view');
        if (view === 'cancelled') {
          const handled = state.cancelledHandler?.(url, init);
          if (handled) return Promise.resolve(handled);
          return Promise.resolve(okWith(cancelledPage()));
        }
        if (view === 'all' || view === 'completed') {
          const handled = state.allHandler?.(url, init);
          if (handled) return Promise.resolve(handled);
          return Promise.resolve(okWith(completedPage()));
        }
        return Promise.resolve(okWith([]));
      }
      if (url.pathname === '/api/admin/dashboard-snapshot') {
        return Promise.resolve(
          okWith({
            penaltyCandidates: [],
            cancelledFingerprint: state.currentFingerprint,
            ...(state.snapshotFailed ? { failed: { cancelled: 'Cancelled unavailable' } } : {}),
          }),
        );
      }
      return Promise.resolve(okWith([]));
    });
    vi.stubGlobal('fetch', mocks.fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders the three tabs, defaults to Orders and shows the active board', async () => {
    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    await flushAsync();

    const ordersTab = screen.getByRole('tab', { name: 'Orders' });
    const cancelledTab = screen.getByRole('tab', { name: 'Cancelled' });
    const allTab = screen.getByRole('tab', { name: 'All Orders' });
    expect(ordersTab.getAttribute('aria-selected')).toBe('true');
    expect(cancelledTab.getAttribute('aria-selected')).toBe('false');
    expect(allTab.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('Current Orders (0)')).toBeTruthy();
    expect(callsForView('cancelled')).toHaveLength(0);
    expect(callsForView('all')).toHaveLength(0);
  });

  it('switches to the Cancelled tab using the server-provided initial page without a fetch', async () => {
    const order = makeCancelledOrder({ id: 'c1', friendly_id: 'ORD-C1' });
    render(
      <OwnerDashboardClient
        initialOrders={[]}
        initialOnlineStatus={true}
        initialCancelledData={cancelledPage({ orders: [order] })}
      />,
    );
    await flushAsync();

    fireEvent.click(screen.getByRole('tab', { name: 'Cancelled' }));
    expect(screen.getByRole('tab', { name: 'Cancelled' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Orders' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('#ORD-C1')).toBeTruthy();
    expect(screen.getByText('Cancelled (1)')).toBeTruthy();
    expect(callsForView('cancelled')).toHaveLength(0);
    expect(callsForView('all')).toHaveLength(0);
  });

  it('lazily fetches All Orders only when its tab is opened', async () => {
    state.allHandler = () =>
      okWith(completedPage({ orders: [makeCompletedOrder({ id: 'a1', friendly_id: 'ORD-A1' })] }));

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    await flushAsync();
    expect(callsForView('all')).toHaveLength(0);

    fireEvent.click(screen.getByRole('tab', { name: 'All Orders' }));

    await waitFor(() => expect(callsForView('all')).toHaveLength(1));
    const url = makeUrl(callsForView('all')[0]);
    expect(url.searchParams.get('view')).toBe('all');
    expect(url.searchParams.has('q')).toBe(false);
    expect(await screen.findByText('#ORD-A1')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'All Orders' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByText('Current Orders (0)')).toBeNull();
  });

  it('keeps All Orders data when switching away and back to the tab', async () => {
    state.allHandler = () =>
      okWith(completedPage({ orders: [makeCompletedOrder({ id: 'a1', friendly_id: 'ORD-A1' })] }));

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    await flushAsync();

    fireEvent.click(screen.getByRole('tab', { name: 'All Orders' }));
    expect(await screen.findByText('#ORD-A1')).toBeTruthy();
    expect(callsForView('all')).toHaveLength(1);

    fireEvent.click(screen.getByRole('tab', { name: 'Orders' }));
    fireEvent.click(screen.getByRole('tab', { name: 'All Orders' }));

    expect(await screen.findByText('#ORD-A1')).toBeTruthy();
    expect(screen.queryByText('No orders in this range')).toBeNull();
    expect(callsForView('all')).toHaveLength(1);
  });

  it('preserves a tenant-prefixed admin path when switching tabs', async () => {
    window.history.replaceState(null, '', '/acme/admin/orders');
    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    await flushAsync();

    fireEvent.click(screen.getByRole('tab', { name: 'Cancelled' }));
    expect(window.location.pathname).toBe('/acme/admin/orders');
    expect(new URLSearchParams(window.location.search).get('view')).toBe('cancelled');

    fireEvent.click(screen.getByRole('tab', { name: 'All Orders' }));
    expect(window.location.pathname).toBe('/acme/admin/orders');
    expect(new URLSearchParams(window.location.search).get('view')).toBe('all');
  });

  it('debounces cancelled search, requests cancelled_q separately, then refetches immediately on clear', async () => {
    mocks.searchParams = new URLSearchParams('view=cancelled');
    state.cancelledHandler = (url) => {
      const q = url.searchParams.get('cancelled_q') ?? '';
      return okWith(
        cancelledPage({
          query: q,
          orders: [
            makeCancelledOrder({
              id: `c-${q || 'all'}`,
              friendly_id: q ? 'ORD-RIYA' : 'ORD-DEFAULT',
            }),
          ],
        }),
      );
    };

    render(
      <OwnerDashboardClient
        initialOrders={[]}
        initialOnlineStatus={true}
        initialCancelledData={cancelledPage({
          orders: [makeCancelledOrder({ id: 'initial', friendly_id: 'ORD-INITIAL' })],
        })}
      />,
    );
    await flushAsync();
    expect(callsForView('cancelled')).toHaveLength(0);

    const input = screen.getByTestId('cancelled-search-input');
    fireEvent.change(input, { target: { value: 'Riya' } });
    expect(callsForView('cancelled')).toHaveLength(0);

    await waitFor(() => expect(callsForView('cancelled')).toHaveLength(1), { timeout: 1500 });
    const searchParams = makeUrl(callsForView('cancelled')[0]).searchParams;
    expect(searchParams.get('view')).toBe('cancelled');
    expect(searchParams.get('cancelled_q')).toBe('Riya');
    expect(searchParams.has('q')).toBe(false);
    expect(await screen.findByText('#ORD-RIYA')).toBeTruthy();

    fireEvent.click(screen.getByTestId('cancelled-search-clear'));
    await waitFor(() => expect(callsForView('cancelled')).toHaveLength(2));
    const clearParams = makeUrl(callsForView('cancelled')[1]).searchParams;
    expect(clearParams.get('view')).toBe('cancelled');
    expect(clearParams.has('cancelled_q')).toBe(false);
    expect(await screen.findByText('#ORD-DEFAULT')).toBeTruthy();
  });

  it('aborts an in-flight cancelled fetch as soon as the owner types', async () => {
    mocks.searchParams = new URLSearchParams('view=cancelled');
    let capturedSignal: AbortSignal | undefined;
    let requestCount = 0;
    state.cancelledHandler = (_url, init) => {
      requestCount += 1;
      if (requestCount === 1) {
        capturedSignal = init?.signal ?? undefined;
        return new Promise(() => {});
      }
      return okWith(cancelledPage());
    };

    render(
      <OwnerDashboardClient
        initialOrders={[]}
        initialOnlineStatus={true}
        initialCancelledData={cancelledPage()}
      />,
    );
    await flushAsync();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    await waitFor(() => expect(callsForView('cancelled')).toHaveLength(1));
    expect(capturedSignal?.aborted).toBe(false);

    fireEvent.change(screen.getByTestId('cancelled-search-input'), {
      target: { value: 'R' },
    });
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('loads more cancelled orders with page and query params and dedupes incoming rows', async () => {
    mocks.searchParams = new URLSearchParams('view=cancelled');
    const first = makeCancelledOrder({ id: 'c1', friendly_id: 'ORD-C1' });
    const second = makeCancelledOrder({ id: 'c2', friendly_id: 'ORD-C2' });
    state.cancelledHandler = (url) => {
      expect(url.searchParams.get('page')).toBe('2');
      return okWith(
        cancelledPage({
          query: 'Riya',
          page: 2,
          nextPage: null,
          orders: [first, second],
        }),
      );
    };

    render(
      <OwnerDashboardClient
        initialOrders={[]}
        initialOnlineStatus={true}
        initialCancelledData={cancelledPage({
          query: 'Riya',
          orders: [first],
          nextPage: 2,
        })}
      />,
    );
    await flushAsync();
    expect(screen.getAllByTestId('cancelled-order-card')).toHaveLength(1);

    fireEvent.click(screen.getByText('Load more'));
    await waitFor(() => expect(callsForView('cancelled')).toHaveLength(1));
    const params = makeUrl(callsForView('cancelled')[0]).searchParams;
    expect(params.get('view')).toBe('cancelled');
    expect(params.get('page')).toBe('2');
    expect(params.get('cancelled_q')).toBe('Riya');

    await waitFor(() => expect(screen.getAllByTestId('cancelled-order-card')).toHaveLength(2));
    expect(screen.queryByText('Load more')).toBeNull();
  });

  it('shows an All Orders error with Retry, then refetches successfully', async () => {
    mocks.searchParams = new URLSearchParams('view=all');
    let attempt = 0;
    state.allHandler = () => {
      attempt += 1;
      if (attempt === 1) return { ok: false, status: 500 };
      return okWith(completedPage({ orders: [makeCompletedOrder({ id: 'a2', friendly_id: 'ORD-A2' })] }));
    };

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    expect(await screen.findByText('Failed to load all orders.')).toBeTruthy();
    expect(callsForView('all')).toHaveLength(1);

    fireEvent.click(screen.getByText('Retry'));
    expect(await screen.findByText('#ORD-A2')).toBeTruthy();
    expect(callsForView('all')).toHaveLength(2);
  });

  it('applies All Orders search, date range, and load more params', async () => {
    mocks.searchParams = new URLSearchParams('view=all');
    state.allHandler = (url) => {
      const params = url.searchParams;
      const page = params.get('page') ?? '1';
      if (page === '2') {
        return okWith(
          completedPage({
            query: params.get('q') ?? '',
            start: params.get('start') ?? undefined,
            end: params.get('end') ?? undefined,
            page: 2,
            nextPage: null,
            orders: [makeCompletedOrder({ id: 'p2', friendly_id: 'ORD-PAGE2' })],
          }),
        );
      }
      return okWith(
        completedPage({
          query: params.get('q') ?? '',
          start: params.get('start') ?? '2026-12-20',
          end: params.get('end') ?? '2026-12-26',
          page: 1,
          nextPage: 2,
          orders: [makeCompletedOrder({ id: 'p1', friendly_id: 'ORD-PAGE1' })],
        }),
      );
    };

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    expect(await screen.findByText('#ORD-PAGE1')).toBeTruthy();
    expect(callsForView('all')).toHaveLength(1);

    fireEvent.change(screen.getByTestId('all-orders-search-input'), {
      target: { value: 'Riya' },
    });
    await waitFor(() => expect(callsForView('all')).toHaveLength(2), { timeout: 1500 });
    expect(makeUrl(callsForView('all')[1]).searchParams.get('q')).toBe('Riya');

    fireEvent.change(screen.getByTestId('report-range-start'), {
      target: { value: '2026-12-01' },
    });
    fireEvent.change(screen.getByTestId('report-range-end'), {
      target: { value: '2026-12-10' },
    });
    fireEvent.click(screen.getByText('Apply'));
    await waitFor(() => expect(callsForView('all')).toHaveLength(3));
    const rangeParams = makeUrl(callsForView('all')[2]).searchParams;
    expect(rangeParams.get('q')).toBe('Riya');
    expect(rangeParams.get('start')).toBe('2026-12-01');
    expect(rangeParams.get('end')).toBe('2026-12-10');

    expect(await screen.findByText('#ORD-PAGE1')).toBeTruthy();
    fireEvent.click(screen.getByText('Load more'));
    await waitFor(() => expect(callsForView('all')).toHaveLength(4));
    const moreParams = makeUrl(callsForView('all')[3]).searchParams;
    expect(moreParams.get('view')).toBe('all');
    expect(moreParams.get('page')).toBe('2');
    expect(moreParams.get('q')).toBe('Riya');
    expect(moreParams.get('start')).toBe('2026-12-01');
    expect(moreParams.get('end')).toBe('2026-12-10');
    expect(await screen.findByText('#ORD-PAGE2')).toBeTruthy();
    expect(screen.getByText('#ORD-PAGE1')).toBeTruthy();
    expect(screen.queryByText('Load more')).toBeNull();
  });

  it('refetches cancelled orders on visibility with linked order params', async () => {
    mocks.searchParams = new URLSearchParams(
      `view=cancelled&order=ORD-L&orderId=${ORDER_LINKED_ID}`,
    );
    const linked = makeCancelledOrder({ id: ORDER_LINKED_ID, friendly_id: 'ORD-L' });

    render(
      <OwnerDashboardClient
        initialOrders={[]}
        initialOnlineStatus={true}
        initialCancelledData={cancelledPage({ linkedOrder: linked, highlightedId: linked.id })}
      />,
    );
    await flushAsync();
    expect(callsForView('cancelled')).toHaveLength(0);
    expect(screen.getByTestId('cancelled-order-card').getAttribute('data-highlighted')).toBe('true');

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    await waitFor(() => expect(callsForView('cancelled')).toHaveLength(1));
    const params = makeUrl(callsForView('cancelled')[0]).searchParams;
    expect(params.get('view')).toBe('cancelled');
    expect(params.get('order')).toBe('ORD-L');
    expect(params.get('orderId')).toBe(ORDER_LINKED_ID);
  });

  it('refreshes cancelled orders and advisories when a pending return is resolved', async () => {
    mocks.searchParams = new URLSearchParams('view=cancelled');
    const pendingOrder = makeCancelledOrder({
      id: 'p1',
      friendly_id: 'ORD-P1',
      payment_method: 'cod',
      payment_status: 'pending',
      refund_status: null,
      cancellation_refund_amount: 0,
      rider_id: 'rider-1',
      riders: { name: 'Ravi', phone: '9000000000' },
    });
    const ret = makeCancelledReturn({ order_id: 'p1', status: 'pending' });

    render(
      <OwnerDashboardClient
        initialOrders={[]}
        initialOnlineStatus={true}
        initialCancelledData={cancelledPage({
          orders: [pendingOrder],
          returns: { p1: ret },
        })}
      />,
    );
    await flushAsync();
    const pendingBefore = callsTo('/api/admin/pending-returns').length;
    const snapshotBefore = callsTo('/api/admin/dashboard-snapshot').length;

    fireEvent.click(screen.getByTestId('mock-return-done'));

    await waitFor(() => expect(callsForView('cancelled')).toHaveLength(1));
    expect(makeUrl(callsForView('cancelled')[0]).searchParams.get('view')).toBe('cancelled');
    await waitFor(() => expect(callsTo('/api/admin/pending-returns').length).toBeGreaterThan(pendingBefore));
    await waitFor(() => expect(callsTo('/api/admin/dashboard-snapshot').length).toBeGreaterThan(snapshotBefore));
  });

  it('refetches cancelled orders only when the snapshot fingerprint changes and not on failure', async () => {
    vi.useFakeTimers();

    render(
      <OwnerDashboardClient
        initialOrders={[]}
        initialOnlineStatus={true}
        initialCancelledData={cancelledPage()}
      />,
    );
    await flushMicrotasks();

    expect(callsTo('/api/admin/dashboard-snapshot')).toHaveLength(1);
    expect(callsForView('cancelled')).toHaveLength(0);

    // First poll: same fingerprint -> no cancelled refetch.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await flushMicrotasks();
    expect(callsTo('/api/admin/dashboard-snapshot')).toHaveLength(2);
    expect(callsForView('cancelled')).toHaveLength(0);

    // Second poll: changed fingerprint -> refetch unresolved cancelled.
    state.currentFingerprint = 'fp-1';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await flushMicrotasks();
    expect(callsTo('/api/admin/dashboard-snapshot')).toHaveLength(3);
    expect(callsForView('cancelled')).toHaveLength(1);
    expect(makeUrl(callsForView('cancelled')[0]).searchParams.get('view')).toBe('cancelled');

    // Failed cancelled section never triggers a refetch even if fingerprint value moves.
    state.snapshotFailed = true;
    state.currentFingerprint = 'fp-2';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await flushMicrotasks();
    expect(callsTo('/api/admin/dashboard-snapshot')).toHaveLength(4);
    expect(callsForView('cancelled')).toHaveLength(1);
    expect(activeOrdersCalls().length).toBeGreaterThanOrEqual(3);
  });
});
