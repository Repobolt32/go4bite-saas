import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import RiderDashboardPage from './page';
import { markOrderAsDeliveredRider, updateLocation } from '@/app/actions/riderActions';

const fetchMock = vi.fn<typeof fetch>();

function historyFetchCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/rider/history'));
}

function dashboardFetchCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/rider/dashboard'));
}

function makeFetchResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function makeAbortablePendingFetch() {
  return (_url: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      if (init?.signal?.aborted) {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      });
    });
}

const mocks = vi.hoisted(() => ({
  getRiderActiveOrder: vi.fn(),
  getRiderActiveOrders: vi.fn(),
  getRiderStats: vi.fn(),
  getRiderDashboardData: vi.fn(),
  setRiderOnline: vi.fn(),
  getRider24HHistory: vi.fn(),
  refreshRiderSessionToken: vi.fn(),
  getRiderSession: vi.fn(),
}));

const terminalViewProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
const earningsViewProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

const mockPush = vi.fn();
const mockRouter = { push: mockPush };

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/rider/dashboard',
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: 'div',
    button: 'button',
    a: 'a',
    form: 'form',
    input: 'input',
    label: 'label',
    p: 'p',
    h1: 'h1',
    h2: 'h2',
    span: 'span',
    section: 'section',
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('lucide-react', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    Bike: () => null,
    BarChart3: () => null,
    LogOut: () => null,
    RefreshCw: () => null,
  };
});

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => Promise.resolve({ data: [], error: null })),
        order: vi.fn(() => Promise.resolve({ data: [], error: null })),
      })),
    })),
    channel: vi.fn(() => ({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn(() => ({
        unsubscribe: vi.fn(),
      })),
    })),
    removeChannel: vi.fn(),
  },
}));

const splashMocks = vi.hoisted(() => ({
  hideRiderSplash: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/capacitorSplash', () => ({
  hideRiderSplash: splashMocks.hideRiderSplash,
}));

vi.mock('@/app/actions/riderActions', () => ({
  getRiderDashboardData: mocks.getRiderDashboardData,
  getRiderStats: mocks.getRiderStats,
  getRiderActiveOrder: mocks.getRiderActiveOrder,
  getRiderActiveOrders: mocks.getRiderActiveOrders,
  updateLocation: vi.fn(),
  startRiding: vi.fn(),
  markOrderAsDeliveredRider: vi.fn(),
  setRiderOnline: mocks.setRiderOnline,
  getRider24HHistory: mocks.getRider24HHistory,
  logoutRider: vi.fn().mockResolvedValue({ success: true }),
  refreshRiderSessionToken: mocks.refreshRiderSessionToken,
  getRiderSession: mocks.getRiderSession,
}));

vi.mock('@/components/rider/TerminalView', () => ({
  default: (props: Record<string, unknown>) => {
    terminalViewProps.current = props;
    return <div data-testid="terminal-view">TerminalView Mock</div>;
  },
}));

vi.mock('@/components/rider/EarningsView', () => ({
  default: (props: Record<string, unknown>) => {
    earningsViewProps.current = props;
    return <div data-testid="earnings-view">EarningsView Mock</div>;
  },
}));

const historyViewProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

vi.mock('@/components/rider/HistoryView', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/rider/HistoryView')>();
  const RealHistoryView = actual.default;
  return {
    default: (props: React.ComponentProps<typeof RealHistoryView>) => {
      historyViewProps.current = props as unknown as Record<string, unknown>;
      return (
        <div data-testid="history-view">
          <RealHistoryView {...props} />
        </div>
      );
    },
  };
});

const riderSession = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Test Rider',
  phone: '9876543210',
  token: 'test-jwt-token',
};

const defaultStats = {
  totalDeliveries: 50,
  totalEarnings: 30000,
  todayDeliveries: 5,
  todayEarnings: 500,
  todayDistanceKm: 12.5,
  todayNightlyBonus: 0,
  todayDeliveryFees: 400,
  todayPickupPay: 100,
  nextBonusMilestone: 6,
  deliveriesUntilBonus: 1,
  bonusProgress: 5 / 6,
  bonusLabel: '₹100 bonus in 1 more deliveries',
};

describe('RiderDashboardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // A late async write from the previous test can land after afterEach ran;
    // clear here too so state can never leak across tests.
    localStorage.clear();
    sessionStorage.clear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValue(
      makeFetchResponse({
        success: true,
        stats: defaultStats,
        activeOrders: [],
        pendingReturns: [],
        penaltyNotice: null,
        authExpired: false,
      }),
    );
    // BUG-011 (c): session hydrates from the httpOnly cookie via
    // getRiderSession() — never from localStorage.
    mocks.getRiderSession.mockResolvedValue({
      success: true,
      rider: {
        id: riderSession.id,
        name: riderSession.name,
        phone: riderSession.phone,
        is_online: false,
        restaurantId: 'tenant-a',
      },
      token: riderSession.token,
    });
    mocks.getRiderStats.mockResolvedValue(defaultStats);
    mocks.getRiderActiveOrder.mockResolvedValue(null);
    mocks.getRiderActiveOrders.mockResolvedValue({ data: [], authExpired: false });
    mocks.setRiderOnline.mockResolvedValue({ success: true });
    mocks.getRider24HHistory.mockResolvedValue({ success: true, data: [] });
    mocks.refreshRiderSessionToken.mockResolvedValue({ success: true, token: 'new-test-token' });
    // jsdom ships no geolocation; stub it so online-path effects and their
    // unmount cleanup (F12 hook) do not crash or roll state back mid-test.
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { watchPosition: vi.fn(() => 1), clearWatch: vi.fn(), getCurrentPosition: vi.fn() },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });

  // ─── Tab Navigation ──────────────────────────────────────────────
  it('should render TerminalView by default (activeTab = terminal)', async () => {
    render(<RiderDashboardPage />);

    const terminalView = await screen.findByTestId('terminal-view');
    expect(terminalView).toBeInTheDocument();
    expect(screen.queryByTestId('earnings-view')).not.toBeInTheDocument();
  });

  it('should switch to EarningsView when Earnings tab is clicked', async () => {
    render(<RiderDashboardPage />);

    // Wait for terminal view to render first
    await screen.findByTestId('terminal-view');

    const earningsTab = screen.getByText('Earnings');
    fireEvent.click(earningsTab);

    expect(screen.getByTestId('earnings-view')).toBeInTheDocument();
    expect(screen.queryByTestId('terminal-view')).not.toBeInTheDocument();
  });

  it('should switch back to TerminalView when Terminal tab is clicked from Earnings', async () => {
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');

    // Go to Earnings
    fireEvent.click(screen.getByText('Earnings'));
    expect(screen.getByTestId('earnings-view')).toBeInTheDocument();

    // Go back to Terminal
    fireEvent.click(screen.getByText('Terminal'));
    expect(screen.getByTestId('terminal-view')).toBeInTheDocument();
    expect(screen.queryByTestId('earnings-view')).not.toBeInTheDocument();
  });

  it('forwards the rider session token and id to EarningsView', async () => {
    // Keep the mount-time token refresh from replacing the session token so the
    // forwarded value is deterministic.
    mocks.refreshRiderSessionToken.mockResolvedValue({ success: false });

    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    // A cached placeholder can render with an empty token; wait until the
    // authenticated session has hydrated and triggered the first data fetch.
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(mocks.getRiderDashboardData).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Earnings'));

    expect(screen.getByTestId('earnings-view')).toBeInTheDocument();
    expect(earningsViewProps.current?.sessionToken).toBe('test-jwt-token');
    expect(earningsViewProps.current?.riderId).toBe(riderSession.id);
  });

  // ─── Header ──────────────────────────────────────────────────────
  it('should show rider name in header', async () => {
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    expect(screen.getByText(/Hi, Test Rider/)).toBeInTheDocument();
  });

  it('should show online status in header', async () => {
    // Default is offline
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    expect(screen.getByText(/Currently Offline/)).toBeInTheDocument();
  });

  it('should show logout button', async () => {
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    expect(screen.getByRole('button', { name: 'Logout' })).toBeInTheDocument();
  });

  // ─── Logout ──────────────────────────────────────────────────────
  it('BUG-011: logout calls logoutRider with the rider id and redirects (no session storage involved)', async () => {
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    const logoutBtn = screen.getByRole('button', { name: 'Logout' });
    await act(async () => {
      fireEvent.click(logoutBtn);
    });

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/rider/login'));
    // Token never lived in localStorage to begin with.
    expect(localStorage.getItem('rider_session')).toBeNull();
  });

  // ─── No Session → Redirect ───────────────────────────────────────
  it('should redirect to login when getRiderSession fails (no valid cookie)', async () => {
    mocks.getRiderSession.mockResolvedValue({ success: false });
    render(<RiderDashboardPage />);

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/rider/login');
    });
  });

  // ─── Tab Bar Styling ────────────────────────────────────────────
  it('should highlight active tab with Zomato red color', async () => {
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');

    const terminalBtn = screen.getByText('Terminal').closest('button');
    const earningsBtn = screen.getByText('Earnings').closest('button');

    // Terminal should be active (red)
    expect(terminalBtn!.className).toContain('text-[#E23744]');
    expect(earningsBtn!.className).toContain('text-[#696969]');

    // Click Earnings
    fireEvent.click(screen.getByText('Earnings'));

    // Now Earnings should be active
    const newEarningsBtn = screen.getByText('Earnings').closest('button');
    const newTerminalBtn = screen.getByText('Terminal').closest('button');

    expect(newEarningsBtn!.className).toContain('text-[#E23744]');
    expect(newTerminalBtn!.className).toContain('text-[#696969]');
  });

  // ─── Online-state reconciliation (F13: optimistic + rollback) ────
  // Policy: localStorage restores the hook's UI state at mount; DB writes
  // happen only on explicit toggle, app-resume reconcile, or logout. The
  // rollback-on-DB-failure path is covered by useRiderOnlineSync.test.tsx.
  it('hydrates online state from the DB session even when localStorage says false', async () => {
    localStorage.setItem('rider_isOnline', 'false');
    mocks.getRiderSession.mockResolvedValue({
      success: true,
      rider: {
        id: riderSession.id,
        name: riderSession.name,
        phone: riderSession.phone,
        is_online: true,
        restaurantId: 'tenant-a',
      },
      token: riderSession.token,
    });

    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    expect(screen.getByText(/Online & Ready/)).toBeInTheDocument();
    expect(mocks.setRiderOnline).not.toHaveBeenCalled();
  });

  it('does not restore online from localStorage when the DB says offline', async () => {
    localStorage.setItem('rider_isOnline', 'true');
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    expect(screen.queryByText(/Online & Ready/)).toBeNull();
    expect(mocks.setRiderOnline).not.toHaveBeenCalled();
  });

  it('resume re-reads the DB session instead of re-pushing localStorage', async () => {
    localStorage.setItem('rider_isOnline', 'true');
    mocks.getRiderSession
      .mockResolvedValueOnce({
        success: true,
        rider: {
          id: riderSession.id,
          name: riderSession.name,
          phone: riderSession.phone,
          is_online: false,
        },
        token: riderSession.token,
      })
      .mockResolvedValueOnce({
        success: true,
        rider: {
          id: riderSession.id,
          name: riderSession.name,
          phone: riderSession.phone,
          is_online: true,
        },
        token: riderSession.token,
      });

    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    expect(screen.queryByText(/Online & Ready/)).toBeNull();

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    await waitFor(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      expect(screen.getByText(/Online & Ready/)).toBeInTheDocument();
    });
    expect(mocks.setRiderOnline).not.toHaveBeenCalled();
    visibility.mockRestore();
  });

  it('should mark offline in DB on logout while the session is still valid', async () => {
    localStorage.setItem('rider_isOnline', 'true');
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    const logoutBtn = screen.getByRole('button', { name: 'Logout' });
    await act(async () => {
      fireEvent.click(logoutBtn);
    });

    // Offline write lands (token may already be refreshed — match any). The
    // handler awaits location tracking teardown first, so poll rather than
    // assuming the click's microtask chain already finished.
    await waitFor(() => {
      expect(mocks.setRiderOnline).toHaveBeenCalledWith(
        expect.any(String),
        riderSession.id,
        false,
      );
      expect(mockPush).toHaveBeenCalledWith('/rider/login');
    });
  });

  // ─── Transient-failure tolerance (VC6 / RD-6) ───────────────────
  it('a single authExpired poll does not redirect to login (VC6)', async () => {
    fetchMock.mockResolvedValue(
      makeFetchResponse({ success: false, authExpired: true, error: 'Unauthorized' }, 401),
    );
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(mockPush).not.toHaveBeenCalledWith('/rider/login');
    expect(screen.queryByText(/Session Expired/)).not.toBeInTheDocument();
  });

  it('three consecutive unavailable polls keep state and do not log out', async () => {
    fetchMock
      .mockResolvedValueOnce(
        makeFetchResponse({
          success: true,
          stats: defaultStats,
          activeOrders: [],
          authExpired: false,
        }),
      )
      .mockResolvedValue(
        makeFetchResponse(
          {
            success: false,
            authExpired: false,
            error: 'Dashboard refresh temporarily unavailable',
          },
          503,
        ),
      );
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(terminalViewProps.current?.stats).toEqual(defaultStats));

    for (let i = 0; i < 3; i++) {
      const btn = screen.queryByTitle('Refresh') as HTMLButtonElement | null;
      if (!btn) break;
      await act(async () => { fireEvent.click(btn); });
      await waitFor(() => {
        const again = screen.queryByTitle('Refresh') as HTMLButtonElement | null;
        if (!again) return;
        expect(again).toBeEnabled();
      });
    }

    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(mockPush).not.toHaveBeenCalledWith('/rider/login');
    expect(screen.queryByText(/Session Expired/)).not.toBeInTheDocument();
    expect(terminalViewProps.current?.stats).toEqual(defaultStats);
  });

  it('a thrown network error during refresh does not redirect to login (VC6)', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(mockPush).not.toHaveBeenCalledWith('/rider/login');
  });

  it('three consecutive definitive auth expiries trigger handleAuthExpired (VC6)', async () => {
    fetchMock.mockResolvedValue(
      makeFetchResponse({ success: false, authExpired: true, error: 'Unauthorized' }, 401),
    );
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');

    // Initial refreshData already counted as #1; manual refreshes reach 3.
    // The refresh button is disabled while a refresh is in flight, so a
    // back-to-back second click can be swallowed on a slow/loaded worker.
    // Re-query the button each pass and wait for it to settle (re-enable) —
    // or for the expiry overlay to replace it — before clicking again.
    for (let i = 0; i < 3; i++) {
      if (screen.queryByText(/Session Expired/)) break;
      const btn = screen.queryByTitle('Refresh') as HTMLButtonElement | null;
      if (!btn) break;
      await act(async () => { fireEvent.click(btn); });
      await waitFor(() => {
        const again = screen.queryByTitle('Refresh') as HTMLButtonElement | null;
        if (!again) return; // overlay replaced the dashboard — streak tripped
        expect(again).toBeEnabled();
      });
    }

    await waitFor(
      () => expect(screen.getByText(/Session Expired/)).toBeInTheDocument(),
      { timeout: 3000 },
    );
  });

  // ─── Refresh cadence (VC7) ────────────────────────────────────────
  it('refreshes the rider session token on mount and again every 24h (VC7)', async () => {
    // Freeze the data fetches so the 10s poll cannot cause render churn while
    // the clock jumps by 24h.
    fetchMock.mockImplementation(makeAbortablePendingFetch());
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);

      // Flush hydration + mount effects (promise microtasks).
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(mocks.refreshRiderSessionToken).toHaveBeenCalled();

      const afterMount = mocks.refreshRiderSessionToken.mock.calls.length;

      await act(async () => { await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000); });
      expect(mocks.refreshRiderSessionToken.mock.calls.length).toBe(afterMount + 1);
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  // ─── Idle chatter & on-demand history (RD-1, RD-2, RD-3) ──────────
  it('poll calls GET /api/rider/dashboard with bearer token, not getRiderDashboardData or the 3 separate actions (10s cadence) (RD-1)', async () => {
    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const afterMount = fetchMock.mock.calls.length;
      expect(afterMount).toBeGreaterThanOrEqual(1);
      expect(fetchMock.mock.calls[0]?.[0]).toBe(
        `/api/rider/dashboard?riderId=${encodeURIComponent(riderSession.id)}`,
      );
      expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
        headers: { Authorization: `Bearer ${riderSession.token}` },
        cache: 'no-store',
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(fetchMock.mock.calls.length).toBeGreaterThan(afterMount);
      expect(mocks.getRiderDashboardData).not.toHaveBeenCalled();
      expect(mocks.getRiderStats).not.toHaveBeenCalled();
      expect(mocks.getRiderActiveOrders).not.toHaveBeenCalled();
      expect(mocks.getRider24HHistory).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('RD-2: History tab never whispers in the background (no calls over 120s idle)', async () => {
    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
      expect(mocks.getRider24HHistory).not.toHaveBeenCalled();
      expect(historyFetchCalls()).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it('History tab click fetches /api/rider/history with bearer token only (no full refresh)', async () => {
    mocks.refreshRiderSessionToken.mockResolvedValue({ success: false });
    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(dashboardFetchCalls().length).toBeGreaterThan(0));
    const dashBefore = dashboardFetchCalls().length;

    await act(async () => { fireEvent.click(screen.getByText('History')); });
    await waitFor(() => expect(historyFetchCalls()).toHaveLength(1));

    expect(historyFetchCalls()[0]?.[0]).toBe(
      `/api/rider/history?riderId=${encodeURIComponent(riderSession.id)}`,
    );
    expect(historyFetchCalls()[0]?.[1]).toMatchObject({
      headers: { Authorization: `Bearer ${riderSession.token}` },
      cache: 'no-store',
    });
    expect(historyFetchCalls()[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(mocks.getRider24HHistory).not.toHaveBeenCalled();
    expect(dashboardFetchCalls().length).toBe(dashBefore);
    expect(screen.getByTestId('history-view')).toBeInTheDocument();
  });

  it('History refetch is guarded within 30s (second click is free)', async () => {
    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => { fireEvent.click(screen.getByText('History')); });
    await waitFor(() => expect(historyFetchCalls()).toHaveLength(1));
    await act(async () => { fireEvent.click(screen.getByText('Terminal')); });
    await act(async () => { fireEvent.click(screen.getByText('History')); });
    expect(historyFetchCalls()).toHaveLength(1);
  });

  it('RD-3: History refetches after 30s TTL expiry and manual Refresh forces fresh fetch', async () => {
    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { fireEvent.click(screen.getByText('History')); });
      expect(historyFetchCalls()).toHaveLength(1);

      // After 30s TTL expiry, visiting history again refetches
      await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
      await act(async () => { fireEvent.click(screen.getByText('History')); });
      expect(historyFetchCalls()).toHaveLength(2);

      // Manual Refresh button while on History forces fresh fetch
      const refreshBtn = screen.getByTitle('Refresh');
      await act(async () => { fireEvent.click(refreshBtn); });
      expect(historyFetchCalls()).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });

  // ─── Cache & Skeleton (RD-7, RD-8, RD-9, RD-10) ───────────────────
  it('no cache and pending session -> skeleton, not blank (RD-8)', async () => {
    mocks.getRiderSession.mockReturnValue(new Promise(() => {}));
    render(<RiderDashboardPage />);
    expect(screen.getByText(/Loading your dashboard/)).toBeInTheDocument();
  });

  it('RD-7: hydrates stats from the active tenant cache after session resolution', async () => {
    const cachedStats = { totalDeliveries: 10, totalEarnings: 1000 };
    sessionStorage.setItem('rider_dash_cache:t:tenant-a', JSON.stringify({
      rider: { id: riderSession.id, name: riderSession.name, phone: riderSession.phone },
      stats: cachedStats,
      savedAt: Date.now(),
    }));
    // Keep the live refresh pending so the cached stats stay on screen.
    fetchMock.mockImplementation(makeAbortablePendingFetch());

    render(<RiderDashboardPage />);

    await waitFor(() => expect(terminalViewProps.current?.stats).toEqual(cachedStats));
    expect(screen.getByText(/Hi, Test Rider/)).toBeInTheDocument();
  });

  it('S2-11: a cache written for another tenant is never read', async () => {
    sessionStorage.setItem('rider_dash_cache:t:tenant-b', JSON.stringify({
      rider: { id: riderSession.id, name: 'Other Tenant Rider', phone: '9' },
      stats: { totalDeliveries: 999, totalEarnings: 99999 },
      savedAt: Date.now(),
    }));
    fetchMock.mockImplementation(makeAbortablePendingFetch());

    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    // tenant-b stats must not hydrate; the refresh is still pending so stats stay null.
    expect(terminalViewProps.current?.stats).toBeNull();
    expect(screen.queryByText(/Other Tenant Rider/)).not.toBeInTheDocument();
  });

  it('successful refresh persists under the tenant key; logout clears every cache', async () => {
    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() =>
      expect(sessionStorage.getItem('rider_dash_cache:t:tenant-a')).not.toBeNull(),
    );
    const raw = sessionStorage.getItem('rider_dash_cache:t:tenant-a');
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed.rider.name).toBe('Test Rider');
    // Token must never be in cache.
    expect(raw).not.toContain(riderSession.token);
    expect(parsed.rider.token).toBeUndefined();

    sessionStorage.setItem('rider_dash_cache:t:tenant-b', '{}');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Logout' })); });
    expect(sessionStorage.getItem('rider_dash_cache:t:tenant-a')).toBeNull();
    expect(sessionStorage.getItem('rider_dash_cache:t:tenant-b')).toBeNull();
  });

  it('RD-9: while the session is pending, no authenticated calls are made', async () => {
    mocks.getRiderSession.mockReturnValue(new Promise(() => {})); // pending

    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      // Poll and token refresh effects are gated on real token
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mocks.getRiderDashboardData).not.toHaveBeenCalled();
      expect(mocks.refreshRiderSessionToken).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('RD-10: failed mount session check clears every tenant cache and redirects', async () => {
    sessionStorage.setItem('rider_dash_cache:t:tenant-a', JSON.stringify({
      rider: { id: 'cached-id', name: 'Cached Rider', phone: '9' },
      stats: null, savedAt: Date.now(),
    }));
    mocks.getRiderSession.mockResolvedValue({ success: false });

    render(<RiderDashboardPage />);
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/rider/login');
      expect(sessionStorage.getItem('rider_dash_cache:t:tenant-a')).toBeNull();
    });
  });

  it('RD-11: cached activeOrders are never hydrated — no stale actionable orders', async () => {
    // Regression: a cached delivered/out_for_delivery stop used to hydrate as an
    // enabled action, letting the rider re-tap an already-delivered order.
    const staleOrder = {
      id: 'o1', friendly_id: 'A1', order_status: 'out_for_delivery',
      customer_name: 'X', delivery_address: 'Y', distance_km: 3,
      rider_earning: 45, lat: 1, lng: 2, manual_dispatch: true,
      batch_id: 'b1', batch_index: 1, rider_accepted_at: null,
    };
    sessionStorage.setItem('rider_dash_cache:t:tenant-a', JSON.stringify({
      rider: { id: riderSession.id, name: riderSession.name, phone: '9' },
      stats: null, activeOrders: [staleOrder], savedAt: Date.now(),
    }));
    // Keep the live refresh pending so only a cache hydration bug could expose the stale order.
    fetchMock.mockImplementation(makeAbortablePendingFetch());

    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    expect(terminalViewProps.current?.activeOrders).toEqual([]);
  });

  // ─── Penalty Banner ──────────────────────────────────────────────
  it('shows the penalty banner when the dashboard reports a current-week penalty', async () => {
    fetchMock.mockResolvedValue(
      makeFetchResponse({
        success: true,
        stats: defaultStats,
        activeOrders: [],
        authExpired: false,
        penaltyNotice: { count: 1, total: 410 },
      }),
    );

    render(<RiderDashboardPage />);

    const banner = await screen.findByTestId('penalty-banner');
    expect(banner).toHaveTextContent('Penalty this week: ₹410');
    expect(banner).toHaveTextContent(/see the Earnings tab/i);
  });

  it('dismisses the penalty banner', async () => {
    fetchMock.mockResolvedValue(
      makeFetchResponse({
        success: true,
        stats: defaultStats,
        activeOrders: [],
        authExpired: false,
        penaltyNotice: { count: 1, total: 410 },
      }),
    );

    render(<RiderDashboardPage />);

    await screen.findByTestId('penalty-banner');
    fireEvent.click(screen.getByLabelText('Dismiss penalty notice'));
    expect(screen.queryByTestId('penalty-banner')).not.toBeInTheDocument();
  });

  it('does not show the penalty banner when there is no penalty', async () => {
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId('penalty-banner')).not.toBeInTheDocument();
  });

  it('keeps the penalty banner dismissed across the 10s poll', async () => {
    fetchMock.mockResolvedValue(
      makeFetchResponse({
        success: true,
        stats: defaultStats,
        activeOrders: [],
        authExpired: false,
        penaltyNotice: { count: 1, total: 410 },
      }),
    );

    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByTestId('penalty-banner')).toBeInTheDocument();

      fireEvent.click(screen.getByLabelText('Dismiss penalty notice'));
      expect(screen.queryByTestId('penalty-banner')).not.toBeInTheDocument();

      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(screen.queryByTestId('penalty-banner')).not.toBeInTheDocument();
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hides the native splash before the session round trip resolves', async () => {
    mocks.getRiderSession.mockReturnValue(new Promise(() => {}));
    render(<RiderDashboardPage />);

    await waitFor(() => expect(splashMocks.hideRiderSplash).toHaveBeenCalledTimes(1));
  });

  it('keeps the last active orders when a response omits them (timed-out read)', async () => {
    const order = {
      id: 'o1', friendly_id: 'F1', order_status: 'out_for_delivery',
      customer_name: 'A', delivery_address: 'X', distance_km: 2,
      rider_earning: 41, lat: 1, lng: 2, manual_dispatch: false,
      batch_id: null, batch_index: null, rider_accepted_at: null,
    };
    fetchMock
      .mockResolvedValueOnce(
        makeFetchResponse({
          success: true, stats: defaultStats, activeOrders: [order],
          pendingReturns: [], penaltyNotice: null, authExpired: false,
        }),
      )
      .mockResolvedValueOnce(
        makeFetchResponse({ success: true, stats: defaultStats, authExpired: false }),
      );

    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(terminalViewProps.current?.activeOrders).toEqual([order]);

      await act(async () => { fireEvent.click(screen.getByTitle('Refresh')); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(terminalViewProps.current?.activeOrders).toEqual([order]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not overlap poll requests and aborts hung poll after 10s via AbortController', async () => {
    let observedSignal: AbortSignal | undefined;
    fetchMock
      .mockResolvedValueOnce(
        makeFetchResponse({ success: true, stats: defaultStats, activeOrders: [], authExpired: false }),
      )
      .mockImplementationOnce((url, init) => {
        observedSignal = init?.signal;
        return makeAbortablePendingFetch()(url, init);
      });

    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const afterMount = fetchMock.mock.calls.length;

      // t=10s: first poll starts and hangs until aborted at t=20s.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(fetchMock.mock.calls.length).toBe(afterMount + 1);
      expect(observedSignal?.aborted).toBe(false);

      // t=20s: overlapping interval tick skips while in-flight, and timeout aborts the signal.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(fetchMock.mock.calls.length).toBe(afterMount + 1);
      expect(observedSignal?.aborted).toBe(true);

      // t=30s: still in backoff after timeout failure -> tick skipped.
      fetchMock.mockResolvedValue(
        makeFetchResponse({ success: true, stats: defaultStats, activeOrders: [], authExpired: false }),
      );
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(fetchMock.mock.calls.length).toBe(afterMount + 1);

      // t=40s: backoff window elapsed -> poll resumes and succeeds, resetting backoff.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(fetchMock.mock.calls.length).toBe(afterMount + 2);

      // t=50s: normal 10s cadence restored after success.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(fetchMock.mock.calls.length).toBe(afterMount + 3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('manual refresh resets poll backoff and preserves existing data on aborted/503 refresh without logout', async () => {
    const order = {
      id: 'o1', friendly_id: 'F1', order_status: 'ready',
      customer_name: 'A', delivery_address: 'X', distance_km: 2,
      rider_earning: 41, lat: 1, lng: 2, manual_dispatch: false,
      batch_id: null, batch_index: null, rider_accepted_at: null,
    };
    fetchMock
      .mockResolvedValueOnce(
        makeFetchResponse({
          success: true,
          stats: defaultStats,
          activeOrders: [order],
          pendingReturns: [],
          penaltyNotice: { count: 1, total: 100 },
          authExpired: false,
        }),
      )
      .mockResolvedValueOnce(
        makeFetchResponse({ success: false, authExpired: false, error: 'Service Unavailable' }, 503),
      )
      .mockImplementationOnce(makeAbortablePendingFetch());

    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(terminalViewProps.current?.activeOrders).toEqual([order]);
      expect(screen.getByTestId('penalty-banner')).toBeInTheDocument();

      // t=10s: 503 failure -> data stays on screen, no logout.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(terminalViewProps.current?.activeOrders).toEqual([order]);
      expect(terminalViewProps.current?.stats).toEqual(defaultStats);
      expect(screen.getByTestId('penalty-banner')).toBeInTheDocument();
      expect(mockPush).not.toHaveBeenCalledWith('/rider/login');

      // t=20s: skipped due to 20s backoff after first failure; manual Refresh runs immediately.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Manual refresh starts a hung request and aborts after 10s, keeping data and not logging out.
      await act(async () => { fireEvent.click(screen.getByTitle('Refresh')); });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(terminalViewProps.current?.activeOrders).toEqual([order]);
      expect(terminalViewProps.current?.stats).toEqual(defaultStats);
      expect(mockPush).not.toHaveBeenCalledWith('/rider/login');
      expect(screen.queryByText(/Session Expired/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('immediate refresh on visibilitychange to visible resets poll backoff', async () => {
    fetchMock
      .mockResolvedValueOnce(
        makeFetchResponse({ success: true, stats: defaultStats, activeOrders: [], authExpired: false }),
      )
      .mockResolvedValueOnce(
        makeFetchResponse({ success: false, authExpired: false, error: 'Service Unavailable' }, 503),
      )
      .mockResolvedValue(
        makeFetchResponse({ success: true, stats: defaultStats, activeOrders: [], authExpired: false }),
      );

    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // t=10s: poll fails with 503 -> enters 20s backoff (t=20s will be skipped).
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // App resumes to visible -> immediate refresh runs and resets backoff.
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);

      // t=20s: normal 10s cadence was restored by visibility refresh success.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('503 between 401 responses does not increment authExpiryStreak', async () => {
    fetchMock
      .mockResolvedValueOnce(
        makeFetchResponse({ success: false, authExpired: true, error: 'Unauthorized' }, 401),
      )
      .mockResolvedValueOnce(
        makeFetchResponse({ success: false, authExpired: false, error: 'Unavailable' }, 503),
      )
      .mockResolvedValueOnce(
        makeFetchResponse({ success: false, authExpired: true, error: 'Unauthorized' }, 401),
      )
      .mockResolvedValueOnce(
        makeFetchResponse({ success: false, authExpired: true, error: 'Unauthorized' }, 401),
      );

    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // Click #1 -> 503 (streak remains 1, no Session Expired).
    await act(async () => { fireEvent.click(screen.getByTitle('Refresh')); });
    await waitFor(() => expect(screen.getByTitle('Refresh')).toBeEnabled());
    expect(screen.queryByText(/Session Expired/)).not.toBeInTheDocument();

    // Click #2 -> 401 (streak reaches 2, still no Session Expired).
    await act(async () => { fireEvent.click(screen.getByTitle('Refresh')); });
    await waitFor(() => expect(screen.getByTitle('Refresh')).toBeEnabled());
    expect(screen.queryByText(/Session Expired/)).not.toBeInTheDocument();

    // Click #3 -> 401 (streak reaches 3 -> triggers Session Expired).
    await act(async () => { fireEvent.click(screen.getByTitle('Refresh')); });
    await waitFor(() => expect(screen.getByText(/Session Expired/)).toBeInTheDocument());
  });

  it('skips the 10s poll while the app is backgrounded', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const afterMount = fetchMock.mock.calls.length;

      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(fetchMock.mock.calls.length).toBe(afterMount);
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps the previous history list visible while revalidating (no skeleton)', async () => {
    const first = [{
      id: 'o1', friendly_id: 'F1', customer_name: 'A', delivery_address: 'Addr',
      distance_km: 2, rider_earning: 41, delivered_at: new Date().toISOString(),
      updated_at: new Date().toISOString(), order_status: 'delivered',
    }];
    let historyCallNum = 0;
    let resolveSecond!: (value: Response) => void;
    fetchMock.mockImplementation((url) => {
      if (String(url).startsWith('/api/rider/history')) {
        historyCallNum += 1;
        if (historyCallNum === 1) {
          return Promise.resolve(makeFetchResponse({ success: true, data: first }));
        }
        return new Promise<Response>((resolve) => { resolveSecond = resolve; });
      }
      return Promise.resolve(
        makeFetchResponse({
          success: true,
          stats: defaultStats,
          activeOrders: [],
          pendingReturns: [],
          penaltyNotice: null,
          authExpired: false,
        }),
      );
    });

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      render(<RiderDashboardPage />);
      await screen.findByTestId('terminal-view');
      await waitFor(() => expect(dashboardFetchCalls().length).toBeGreaterThan(0));

      await act(async () => { fireEvent.click(screen.getByText('History')); });
      await waitFor(() => expect(historyViewProps.current?.orders).toEqual(first));
      expect(historyViewProps.current?.loading).toBe(false);

      // Expire the 30s TTL and leave the refetch hanging.
      nowSpy.mockReturnValue(1_031_000);
      await act(async () => { fireEvent.click(screen.getByText('Terminal')); });
      await act(async () => { fireEvent.click(screen.getByText('History')); });
      await waitFor(() => expect(historyFetchCalls()).toHaveLength(2));

      expect(historyViewProps.current?.orders).toEqual(first);
      expect(historyViewProps.current?.loading).toBe(false);

      resolveSecond(makeFetchResponse({ success: true, data: first }));
      await act(async () => { await Promise.resolve(); });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('forwards this week\'s earnings to TerminalView', async () => {
    fetchMock.mockResolvedValue(
      makeFetchResponse({
        success: true,
        stats: { ...defaultStats, weekEarnings: 2450, weekDeliveries: 18 },
        activeOrders: [],
        authExpired: false,
      }),
    );

    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() =>
      expect(terminalViewProps.current?.stats).toMatchObject({
        weekEarnings: 2450,
        weekDeliveries: 18,
      }),
    );
  });

  it('forwards the 4th deliveryCode argument to markOrderAsDeliveredRider without storing it in web storage', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        watchPosition: vi.fn(() => 1),
        clearWatch: vi.fn(),
        getCurrentPosition: vi.fn((ok: (pos: GeolocationPosition) => void) =>
          ok({ coords: { latitude: 24.79, longitude: 85.01 } } as GeolocationPosition),
        ),
      },
    });
    vi.mocked(updateLocation).mockResolvedValueOnce({ success: true });
    vi.mocked(markOrderAsDeliveredRider).mockResolvedValueOnce({ success: true });
    mocks.refreshRiderSessionToken.mockResolvedValue({ success: false });

    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    const onDelivered = terminalViewProps.current?.onDelivered as (
      orderId: string,
      code?: string,
    ) => Promise<{ success: boolean; error?: string }>;
    let res!: { success: boolean; error?: string };
    await act(async () => {
      res = await onDelivered('11111111-1111-4111-8111-111111111111', '246810');
    });

    expect(res).toEqual({ success: true });
    expect(updateLocation).toHaveBeenCalledWith('test-jwt-token', riderSession.id, 24.79, 85.01);
    expect(markOrderAsDeliveredRider).toHaveBeenCalledWith(
      'test-jwt-token',
      '11111111-1111-4111-8111-111111111111',
      riderSession.id,
      '246810',
    );
    expect(JSON.stringify(localStorage)).not.toContain('246810');
    expect(JSON.stringify(sessionStorage)).not.toContain('246810');
  });
  // ─── Abortable History + Error / Retry (Ticket #147) ──────────────
  it('aborts hung history fetch after 8s timeout, shows history-error + Retry without empty state, and does not stamp 30s TTL', async () => {
    let observedSignal: AbortSignal | undefined;
    let historyCallNum = 0;
    fetchMock.mockImplementation((url, init) => {
      if (String(url).startsWith('/api/rider/history')) {
        historyCallNum += 1;
        if (historyCallNum === 1) {
          observedSignal = init?.signal;
          return makeAbortablePendingFetch()(url, init);
        }
        return Promise.resolve(makeFetchResponse({ success: true, data: [] }));
      }
      return Promise.resolve(
        makeFetchResponse({
          success: true,
          stats: defaultStats,
          activeOrders: [],
          pendingReturns: [],
          penaltyNotice: null,
          authExpired: false,
        }),
      );
    });

    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      await act(async () => { fireEvent.click(screen.getByText('History')); });
      expect(historyFetchCalls()).toHaveLength(1);
      expect(observedSignal?.aborted).toBe(false);

      await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
      expect(observedSignal?.aborted).toBe(true);
      expect(screen.getByTestId('history-error')).toBeInTheDocument();
      expect(screen.getByTestId('history-retry')).toBeInTheDocument();
      expect(screen.queryByText('No trips in the last 24 hours')).not.toBeInTheDocument();

      // Timeout must NOT stamp the 30s TTL — switching away and back immediately refetches.
      await act(async () => { fireEvent.click(screen.getByText('Terminal')); });
      await act(async () => { fireEvent.click(screen.getByText('History')); });
      expect(historyFetchCalls()).toHaveLength(2);
      expect(screen.queryByTestId('history-error')).not.toBeInTheDocument();
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('Retry button triggers fresh history fetch and clears error on success', async () => {
    const trip = {
      id: 'o-retry-1',
      friendly_id: 'R101',
      customer_name: 'Kiran',
      delivery_address: '42 MG Road',
      distance_km: 3.1,
      rider_earning: 52,
      delivered_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      order_status: 'delivered',
    };
    let historyCallNum = 0;
    fetchMock.mockImplementation((url) => {
      if (String(url).startsWith('/api/rider/history')) {
        historyCallNum += 1;
        if (historyCallNum === 1) {
          return Promise.resolve(makeFetchResponse({ success: false, error: 'Unavailable' }, 503));
        }
        return Promise.resolve(makeFetchResponse({ success: true, data: [trip] }));
      }
      return Promise.resolve(
        makeFetchResponse({
          success: true,
          stats: defaultStats,
          activeOrders: [],
          pendingReturns: [],
          penaltyNotice: null,
          authExpired: false,
        }),
      );
    });

    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(dashboardFetchCalls().length).toBeGreaterThan(0));

    await act(async () => { fireEvent.click(screen.getByText('History')); });
    await screen.findByTestId('history-error');
    expect(screen.queryByText('No trips in the last 24 hours')).not.toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByTestId('history-retry')); });
    await waitFor(() => expect(screen.queryByTestId('history-error')).not.toBeInTheDocument());
    expect(historyFetchCalls()).toHaveLength(2);
    expect(screen.getByText('Kiran')).toBeInTheDocument();
  });

  it('keeps previously loaded history orders visible with error banner when a refetch fails', async () => {
    const existingTrip = {
      id: 'o-prev-1',
      friendly_id: 'P100',
      customer_name: 'Meera',
      delivery_address: '15 Lake View',
      distance_km: 1.8,
      rider_earning: 35,
      delivered_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      order_status: 'delivered',
    };
    let historyCallNum = 0;
    fetchMock.mockImplementation((url) => {
      if (String(url).startsWith('/api/rider/history')) {
        historyCallNum += 1;
        if (historyCallNum === 1) {
          return Promise.resolve(makeFetchResponse({ success: true, data: [existingTrip] }));
        }
        return Promise.resolve(makeFetchResponse({ success: false, error: 'DB down' }, 503));
      }
      return Promise.resolve(
        makeFetchResponse({
          success: true,
          stats: defaultStats,
          activeOrders: [],
          pendingReturns: [],
          penaltyNotice: null,
          authExpired: false,
        }),
      );
    });

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(2_000_000);
    try {
      render(<RiderDashboardPage />);
      await screen.findByTestId('terminal-view');
      await waitFor(() => expect(dashboardFetchCalls().length).toBeGreaterThan(0));

      await act(async () => { fireEvent.click(screen.getByText('History')); });
      await screen.findByText('Meera');

      nowSpy.mockReturnValue(2_031_000);
      await act(async () => { fireEvent.click(screen.getByText('Terminal')); });
      await act(async () => { fireEvent.click(screen.getByText('History')); });

      await screen.findByTestId('history-error');
      expect(screen.getByTestId('history-retry')).toBeInTheDocument();
      expect(screen.getByText('Meera')).toBeInTheDocument();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('aborts in-flight history fetch on unmount and on logout', async () => {
    let observedSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((url, init) => {
      if (String(url).startsWith('/api/rider/history')) {
        observedSignal = init?.signal;
        return makeAbortablePendingFetch()(url, init);
      }
      return Promise.resolve(
        makeFetchResponse({
          success: true,
          stats: defaultStats,
          activeOrders: [],
          pendingReturns: [],
          penaltyNotice: null,
          authExpired: false,
        }),
      );
    });

    const firstRender = render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(dashboardFetchCalls().length).toBeGreaterThan(0));

    await act(async () => { fireEvent.click(screen.getByText('History')); });
    await waitFor(() => expect(historyFetchCalls()).toHaveLength(1));
    expect(observedSignal?.aborted).toBe(false);

    firstRender.unmount();
    expect(observedSignal?.aborted).toBe(true);

    // Logout also aborts in-flight history fetch.
    observedSignal = undefined;
    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(dashboardFetchCalls().length).toBeGreaterThan(1));

    await act(async () => { fireEvent.click(screen.getByText('History')); });
    await waitFor(() => expect(historyFetchCalls()).toHaveLength(2));
    expect(observedSignal?.aborted).toBe(false);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Logout' })); });
    expect(observedSignal?.aborted).toBe(true);
  });

  it('forced refresh aborts previous in-flight history fetch and ignores its stale response', async () => {
    const freshTrip = {
      id: 'o-fresh-1',
      friendly_id: 'F999',
      customer_name: 'Fresh Customer',
      delivery_address: '1 New St',
      distance_km: 2.0,
      rider_earning: 50,
      delivered_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      order_status: 'delivered',
    };
    const signals: AbortSignal[] = [];
    let historyCallNum = 0;

    fetchMock.mockImplementation((url, init) => {
      if (String(url).startsWith('/api/rider/history')) {
        historyCallNum += 1;
        if (init?.signal) signals.push(init.signal);
        if (historyCallNum === 1) {
          return makeAbortablePendingFetch()(url, init);
        }
        return Promise.resolve(makeFetchResponse({ success: true, data: [freshTrip] }));
      }
      return Promise.resolve(
        makeFetchResponse({
          success: true,
          stats: defaultStats,
          activeOrders: [],
          pendingReturns: [],
          penaltyNotice: null,
          authExpired: false,
        }),
      );
    });

    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(dashboardFetchCalls().length).toBeGreaterThan(0));

    // Start first history fetch (stays pending).
    await act(async () => { fireEvent.click(screen.getByText('History')); });
    await waitFor(() => expect(historyFetchCalls()).toHaveLength(1));
    expect(signals[0]?.aborted).toBe(false);

    // Clicking History again within single-flight guard does NOT overlap.
    await act(async () => { fireEvent.click(screen.getByText('History')); });
    expect(historyFetchCalls()).toHaveLength(1);

    // Forced Refresh preempts the in-flight history fetch and resolves with freshTrip.
    await act(async () => { fireEvent.click(screen.getByTitle('Refresh')); });
    await waitFor(() => expect(historyFetchCalls()).toHaveLength(2));
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    await screen.findByText('Fresh Customer');
    expect(screen.queryByTestId('history-error')).not.toBeInTheDocument();
  });

  describe('Spec #146 review regressions (History hydration & body timeout)', () => {
    it('shows loading when History is tapped and clears it once the history fetch resolves', async () => {
      const simulatedTrip = {
        id: 'o-hydrate-1',
        friendly_id: 'H1',
        customer_name: 'Hydrated Customer',
        delivery_address: '7 Cache Rd',
        distance_km: 2.2,
        rider_earning: 37,
        delivered_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        order_status: 'delivered',
      };
      let resolveHistory!: (value: Response) => void;
      fetchMock.mockImplementation((input: RequestInfo | URL) => {
        if (String(input).startsWith('/api/rider/history')) {
          return new Promise<Response>((resolve) => { resolveHistory = resolve; });
        }
        return Promise.resolve(
          makeFetchResponse({
            success: true,
            stats: defaultStats,
            activeOrders: [],
            pendingReturns: [],
            penaltyNotice: null,
            authExpired: false,
          }),
        );
      });

      render(<RiderDashboardPage />);
      await screen.findByTestId('terminal-view');
      await waitFor(() => expect(dashboardFetchCalls().length).toBeGreaterThan(0));

      await act(async () => {
        fireEvent.click(screen.getByText('History'));
      });
      expect(historyViewProps.current?.loading).toBe(true);
      expect(historyViewProps.current?.error).toBeNull();
      await waitFor(() => expect(historyFetchCalls()).toHaveLength(1));

      await act(async () => {
        resolveHistory(makeFetchResponse({ success: true, data: [simulatedTrip] }));
        await Promise.resolve();
      });
      await waitFor(() => expect(historyViewProps.current?.loading).toBe(false));
      expect(historyViewProps.current?.orders).toEqual([simulatedTrip]);
    });

    it('times out and aborts if History response.json() hangs after headers arrive', async () => {
      vi.useFakeTimers();
      try {
        let historySignal: AbortSignal | undefined;
        fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/api/rider/history')) {
            historySignal = init?.signal;
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () => new Promise(() => {}),
            } as unknown as Response);
          }
          return Promise.resolve(
            makeFetchResponse({
              success: true,
              stats: defaultStats,
              activeOrders: [],
              authExpired: false,
            }),
          );
        });

        render(<RiderDashboardPage />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });

        await act(async () => {
          fireEvent.click(screen.getByText('History'));
        });
        expect(historySignal?.aborted).toBe(false);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(8_000);
        });

        expect(historySignal?.aborted).toBe(true);
        expect(historyViewProps.current?.loading).toBe(false);
        expect(historyViewProps.current?.error).toBe(
          'History request timed out. Please try again.',
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
