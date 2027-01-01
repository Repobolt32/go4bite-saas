import { cleanup, render, act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toOrderRecord, type OrderRow } from '@/types/orders';

const mocks = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => mocks.searchParams,
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: vi.fn() }),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: React.HTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));



vi.mock('@/app/actions/ownerActions', () => ({
  acceptOrder: vi.fn().mockResolvedValue({ success: true }),
  markFoodReady: vi.fn().mockResolvedValue({ success: true }),
  dispatchOrder: vi.fn().mockResolvedValue({ success: true }),
  markDeliveredByOwner: vi.fn().mockResolvedValue({ success: true }),
  ownerConfirmDelivery: vi.fn().mockResolvedValue({ success: true }),
  cancelOrderByOwner: vi.fn().mockResolvedValue({ success: true }),
  toggleOnlineStatus: vi.fn().mockResolvedValue({ success: true }),
  combineAndDispatch: vi.fn().mockResolvedValue({ success: true, data: {} }),
  combineHeldPair: vi.fn().mockResolvedValue({ success: true, data: {} }),
  bookForRapido: vi.fn().mockResolvedValue({ success: true }),
  unbookRapido: vi.fn().mockResolvedValue({ success: true }),
  fileReturnPenalty: vi.fn().mockResolvedValue({ success: true }),
  getRiderInfoById: vi.fn().mockResolvedValue(null),
  getWeeklyRiderPayouts: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));

import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';

function makeOrder(overrides: Partial<OrderRow> = {}): OrderRow {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    friendly_id: 'G4B-0001',
    customer_name: 'Customer One',
    customer_phone: '9876543210',
    delivery_address: '10 Main St',
    order_status: 'preparing',
    payment_status: 'paid',
    payment_method: 'online',
    total_amount: 320,
    items: [{ name: 'Paneer Roll', quantity: 1, price: 320 }],
    created_at: '2026-12-18T09:50:00.000Z',
    paid_at: '2026-12-18T09:50:05.000Z',
    updated_at: '2026-12-18T09:55:00.000Z',
    ...overrides,
  } as unknown as OrderRow;
}

function okWith(data: unknown) {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: async () => ({ success: true, data }),
  });
}

const flushPromises = async () => {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
  });
};

function isActiveOrdersUrl(url: string) {
  const parsed = new URL(url, 'http://localhost');
  return parsed.pathname === '/api/admin/orders' && !parsed.searchParams.has('view');
}

function callsFor(prefix: string) {
  return mocks.fetchMock.mock.calls.filter(([url]) => {
    const u = String(url);
    if (prefix === '/api/admin/orders') return isActiveOrdersUrl(u);
    return u.startsWith(prefix);
  });
}

const EMPTY_CANCELLED_PAGE = {
  orders: [],
  linkedOrder: null,
  highlightedId: null,
  returns: {},
  query: '',
  page: 1,
  nextPage: null,
};

const EMPTY_COMPLETED_PAGE = {
  orders: [],
  query: '',
  start: '2026-12-10',
  end: '2026-12-17',
  page: 1,
  nextPage: null,
};

function snapshotCalls() {
  return callsFor('/api/admin/dashboard-snapshot');
}

function penaltySnapshotCalls() {
  return snapshotCalls();
}

const defaultSnapshotResponse = () =>
  okWith({
    orders: [],
    recommendations: [],
    lostBatchAlerts: [],
    pendingReturnIds: [],
    penaltyCandidates: [],
    cancelledFingerprint: 'fp-0',
  });

describe('OwnerDashboardClient advisory GET endpoints', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams();
    mocks.fetchMock.mockReset();
    mocks.fetchMock.mockImplementation((url: string) => {
      const u = String(url);
      if (u.startsWith('/api/admin/dashboard-snapshot')) {
        return defaultSnapshotResponse();
      }
      if (u.startsWith('/api/admin/orders?')) {
        const parsed = new URL(u, 'http://localhost');
        if (parsed.searchParams.get('view') === 'cancelled') return okWith(EMPTY_CANCELLED_PAGE);
        if (parsed.searchParams.get('view') === 'all') return okWith(EMPTY_COMPLETED_PAGE);
      }
      return okWith([]);
    });
    vi.stubGlobal('fetch', mocks.fetchMock);
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('polls orders and advisory GET endpoints per 15s tick while preserving hidden-tab skip', async () => {
    const initial = toOrderRecord(makeOrder());
    render(<OwnerDashboardClient initialOrders={[initial]} initialOnlineStatus={true} />);
    await flushPromises();

    // Mount fetches advisories and penalties — never orders.
    expect(callsFor('/api/admin/orders')).toHaveLength(0);
    expect(penaltySnapshotCalls()).toHaveLength(1);
    mocks.fetchMock.mockClear();

    // Tick 1 (visible): orders + advisories + penalty snapshot.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(1);
    expect(callsFor('/api/admin/batch-recommendations')).toHaveLength(1);
    expect(callsFor('/api/admin/lost-batch-alerts')).toHaveLength(1);
    expect(callsFor('/api/admin/pending-returns')).toHaveLength(1);
    expect(penaltySnapshotCalls()).toHaveLength(1);

    const tickUrl = new URL(
      penaltySnapshotCalls()[0][0] as string,
      'http://localhost',
    );
    expect(tickUrl.searchParams.get('includeOrders')).toBe('0');
    expect(tickUrl.searchParams.get('includeRecommendations')).toBe('0');
    expect(tickUrl.searchParams.get('includeAlerts')).toBe('0');
    expect(tickUrl.searchParams.get('includeReturns')).toBe('0');

    // Hidden tab: ticks do not fire.
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    const callsAfterTick = mocks.fetchMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(mocks.fetchMock.mock.calls.length).toBe(callsAfterTick);

    // Visibility restore: fires one immediate refresh.
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(callsFor('/api/admin/orders')).toHaveLength(2);
    expect(callsFor('/api/admin/batch-recommendations')).toHaveLength(2);
    expect(callsFor('/api/admin/lost-batch-alerts')).toHaveLength(2);
    expect(callsFor('/api/admin/pending-returns')).toHaveLength(2);
    expect(penaltySnapshotCalls()).toHaveLength(2);
  });

  it('preserves existing orders when the orders endpoint fails', async () => {
    const initial = toOrderRecord(makeOrder({ customer_name: 'Kept Customer' }));
    mocks.fetchMock.mockImplementation((url: string) => {
      if (isActiveOrdersUrl(String(url))) {
        return Promise.resolve({ ok: false, status: 500 });
      }
      if (String(url).startsWith('/api/admin/dashboard-snapshot')) {
        return defaultSnapshotResponse();
      }
      return okWith([]);
    });

    render(<OwnerDashboardClient initialOrders={[initial]} initialOnlineStatus={true} />);
    await flushPromises();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await flushPromises();

    expect(callsFor('/api/admin/orders')).toHaveLength(1);
    expect(screen.getByText('Kept Customer')).toBeInTheDocument();
  });

  it('forwards the active ?q= filter on poll order requests only', async () => {
    mocks.searchParams = new URLSearchParams('q=Riya');
    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    await flushPromises();

    // Mount does not fetch orders, so it has no reason to send the search filter.
    expect(callsFor('/api/admin/orders')).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    const orderCalls = callsFor('/api/admin/orders');
    expect(orderCalls).toHaveLength(1);
    const tickUrl = new URL(orderCalls[0][0] as string, 'http://localhost');
    expect(tickUrl.pathname).toBe('/api/admin/orders');
    expect(tickUrl.searchParams.get('q')).toBe('Riya');
  });

  it('loads return penalty candidates from the penalty snapshot endpoint', async () => {
    mocks.fetchMock.mockImplementation((url: string) => {
      const parsed = new URL(String(url), 'http://localhost');
      if (parsed.pathname === '/api/admin/dashboard-snapshot') {
        return okWith({
          penaltyCandidates: [
            {
              orderId: '00000000-0000-0000-0000-000000000001',
              status: 'returned',
              createdAt: new Date().toISOString(),
              maxPenalty: 40,
            },
          ],
        });
      }
      return okWith([]);
    });

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);
    await flushPromises();

    expect(screen.getByText(/Return Penalties \(1\)/)).toBeInTheDocument();
  });
});
