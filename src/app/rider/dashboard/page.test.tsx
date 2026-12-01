import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import RiderDashboardPage from './page';
import { markOrderAsDeliveredRider, updateLocation } from '@/app/actions/riderActions';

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

vi.mock('@/components/rider/HistoryView', () => ({
  default: (props: Record<string, unknown>) => {
    historyViewProps.current = props;
    return <div data-testid="history-view">HistoryView Mock</div>;
  },
}));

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
    // BUG-011 (c): session hydrates from the httpOnly cookie via
    // getRiderSession() — never from localStorage.
    mocks.getRiderSession.mockResolvedValue({
      success: true,
      rider: {
        id: riderSession.id,
        name: riderSession.name,
        phone: riderSession.phone,
        is_online: false,
      },
      token: riderSession.token,
    });
    mocks.getRiderStats.mockResolvedValue(defaultStats);
    mocks.getRiderDashboardData.mockResolvedValue({
      success: true,
      stats: defaultStats,
      activeOrders: [],
      authExpired: false,
    });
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
    await waitFor(() => expect(mocks.getRiderDashboardData).toHaveBeenCalled());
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
    mocks.getRiderDashboardData.mockResolvedValue({ success: false, authExpired: true });
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    expect(mockPush).not.toHaveBeenCalledWith('/rider/login');
    expect(screen.queryByText(/Session Expired/)).not.toBeInTheDocument();
  });

  it('three consecutive unavailable polls keep state and do not log out', async () => {
    mocks.getRiderDashboardData
      .mockResolvedValueOnce({
        success: true,
        stats: defaultStats,
        activeOrders: [],
        authExpired: false,
      })
      .mockResolvedValue({
        success: false,
        authExpired: false,
        error: 'Dashboard refresh temporarily unavailable',
      });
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

    expect(mocks.getRiderDashboardData.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(mockPush).not.toHaveBeenCalledWith('/rider/login');
    expect(screen.queryByText(/Session Expired/)).not.toBeInTheDocument();
    expect(terminalViewProps.current?.stats).toEqual(defaultStats);
  });

  it('a thrown network error during refresh does not redirect to login (VC6)', async () => {
    mocks.getRiderDashboardData.mockRejectedValue(new Error('network down'));
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    expect(mockPush).not.toHaveBeenCalledWith('/rider/login');
  });

  it('three consecutive definitive auth expiries trigger handleAuthExpired (VC6)', async () => {
    mocks.getRiderDashboardData.mockResolvedValue({ success: false, authExpired: true });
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
    const pending = () => new Promise<never>(() => {});
    mocks.getRiderDashboardData.mockReturnValue(pending());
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
  it('poll calls getRiderDashboardData, not the 3 separate actions (10s cadence) (RD-1)', async () => {
    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const afterMount = mocks.getRiderDashboardData.mock.calls.length;
      expect(afterMount).toBeGreaterThanOrEqual(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(mocks.getRiderDashboardData.mock.calls.length).toBeGreaterThan(afterMount);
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
    } finally { vi.useRealTimers(); }
  });

  it('History tab click fetches history only (no full refresh)', async () => {
    mocks.refreshRiderSessionToken.mockResolvedValue({ success: false });
    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(mocks.getRiderDashboardData).toHaveBeenCalled());
    const callsBefore = mocks.getRiderDashboardData.mock.calls.length;
    await act(async () => { fireEvent.click(screen.getByText('History')); });
    await waitFor(() => expect(mocks.getRider24HHistory).toHaveBeenCalledTimes(1));
    expect(mocks.getRiderDashboardData.mock.calls.length).toBe(callsBefore);
    expect(screen.getByTestId('history-view')).toBeInTheDocument();
  });

  it('History refetch is guarded within 30s (second click is free)', async () => {
    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(mocks.getRiderDashboardData).toHaveBeenCalled());
    await act(async () => { fireEvent.click(screen.getByText('History')); });
    await act(async () => { fireEvent.click(screen.getByText('Terminal')); });
    await act(async () => { fireEvent.click(screen.getByText('History')); });
    await waitFor(() => expect(mocks.getRider24HHistory).toHaveBeenCalledTimes(1));
  });

  it('RD-3: History refetches after 30s TTL expiry and manual Refresh forces fresh fetch', async () => {
    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { fireEvent.click(screen.getByText('History')); });
      expect(mocks.getRider24HHistory).toHaveBeenCalledTimes(1);

      // After 30s TTL expiry, visiting history again refetches
      await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
      await act(async () => { fireEvent.click(screen.getByText('History')); });
      expect(mocks.getRider24HHistory).toHaveBeenCalledTimes(2);

      // Manual Refresh button while on History forces fresh fetch
      const refreshBtn = screen.getByTitle('Refresh');
      await act(async () => { fireEvent.click(refreshBtn); });
      expect(mocks.getRider24HHistory).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });

  // ─── Cache & Skeleton (RD-7, RD-8, RD-9, RD-10) ───────────────────
  it('seeds the screen from sessionStorage cache instantly (before getRiderSession answers)', async () => {
    sessionStorage.setItem('rider_dash_cache', JSON.stringify({
      rider: { id: 'cached-id', name: 'Cached Rider', phone: '9' },
      stats: null, activeOrders: [], savedAt: Date.now(),
    }));
    mocks.getRiderSession.mockReturnValue(new Promise(() => {})); // never answers
    render(<RiderDashboardPage />);
    expect(await screen.findByText(/Hi, Cached Rider/)).toBeInTheDocument();
    expect(screen.getByTestId('terminal-view')).toBeInTheDocument();
  });

  it('no cache and pending session -> skeleton, not blank (RD-8)', async () => {
    mocks.getRiderSession.mockReturnValue(new Promise(() => {}));
    render(<RiderDashboardPage />);
    expect(screen.getByText(/Loading your dashboard/)).toBeInTheDocument();
  });

  it('successful refresh persists the cache; logout clears it (RD-9, RD-10)', async () => {
    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(sessionStorage.getItem('rider_dash_cache')).not.toBeNull());
    const raw = sessionStorage.getItem('rider_dash_cache');
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed.rider.name).toBe('Test Rider');
    // RD-9: token must never be in cache
    expect(raw).not.toContain(riderSession.token);
    expect(parsed.rider.token).toBeUndefined();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Logout' })); });
    expect(sessionStorage.getItem('rider_dash_cache')).toBeNull();
  });

  it('RD-7: stale-then-fresh convergence (cached values display, then swap to fresh on session resolution/refresh)', async () => {
    sessionStorage.setItem('rider_dash_cache', JSON.stringify({
      rider: { id: 'cached-id', name: 'Cached Rider', phone: '9' },
      stats: { totalDeliveries: 10, totalEarnings: 1000 },
      activeOrders: [],
      savedAt: Date.now(),
    }));

    let resolveSession!: (val: unknown) => void;
    mocks.getRiderSession.mockReturnValue(new Promise((resolve) => { resolveSession = resolve; }));

    render(<RiderDashboardPage />);
    // Initial paint shows cached name
    expect(await screen.findByText(/Hi, Cached Rider/)).toBeInTheDocument();

    // Now session check resolves with fresh rider
    await act(async () => {
      resolveSession({
        success: true,
        rider: { id: riderSession.id, name: riderSession.name, phone: riderSession.phone },
        token: riderSession.token,
      });
    });

    // Converges to fresh server rider
    expect(await screen.findByText(/Hi, Test Rider/)).toBeInTheDocument();
  });

  it('RD-9: while placeholder rider (token empty) is displayed, no authenticated calls are made', async () => {
    sessionStorage.setItem('rider_dash_cache', JSON.stringify({
      rider: { id: 'cached-id', name: 'Cached Rider', phone: '9' },
      stats: null, activeOrders: [], savedAt: Date.now(),
    }));
    mocks.getRiderSession.mockReturnValue(new Promise(() => {})); // pending

    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      // Poll and token refresh effects are gated on real token
      expect(mocks.getRiderDashboardData).not.toHaveBeenCalled();
      expect(mocks.refreshRiderSessionToken).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('RD-10: failed mount session check clears cache and redirects', async () => {
    sessionStorage.setItem('rider_dash_cache', JSON.stringify({
      rider: { id: 'cached-id', name: 'Cached Rider', phone: '9' },
      stats: null, activeOrders: [], savedAt: Date.now(),
    }));
    mocks.getRiderSession.mockResolvedValue({ success: false });

    render(<RiderDashboardPage />);
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/rider/login');
      expect(sessionStorage.getItem('rider_dash_cache')).toBeNull();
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
    sessionStorage.setItem('rider_dash_cache', JSON.stringify({
      rider: { id: 'cached-id', name: 'Cached Rider', phone: '9' },
      stats: null, activeOrders: [staleOrder], savedAt: Date.now(),
    }));
    mocks.getRiderSession.mockReturnValue(new Promise(() => {})); // never answers

    render(<RiderDashboardPage />);
    expect(await screen.findByText(/Hi, Cached Rider/)).toBeInTheDocument();
    expect(terminalViewProps.current?.activeOrders).toEqual([]);
  });

  // ─── Penalty Banner ──────────────────────────────────────────────
  it('shows the penalty banner when the dashboard reports a current-week penalty', async () => {
    mocks.getRiderDashboardData.mockResolvedValue({
      success: true,
      stats: defaultStats,
      activeOrders: [],
      authExpired: false,
      penaltyNotice: { count: 1, total: 410 },
    });

    render(<RiderDashboardPage />);

    const banner = await screen.findByTestId('penalty-banner');
    expect(banner).toHaveTextContent('Penalty this week: ₹410');
    expect(banner).toHaveTextContent(/see the Earnings tab/i);
  });

  it('dismisses the penalty banner', async () => {
    mocks.getRiderDashboardData.mockResolvedValue({
      success: true,
      stats: defaultStats,
      activeOrders: [],
      authExpired: false,
      penaltyNotice: { count: 1, total: 410 },
    });

    render(<RiderDashboardPage />);

    await screen.findByTestId('penalty-banner');
    fireEvent.click(screen.getByLabelText('Dismiss penalty notice'));
    expect(screen.queryByTestId('penalty-banner')).not.toBeInTheDocument();
  });

  it('does not show the penalty banner when there is no penalty', async () => {
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    await waitFor(() => expect(mocks.getRiderDashboardData).toHaveBeenCalled());
    expect(screen.queryByTestId('penalty-banner')).not.toBeInTheDocument();
  });

  it('keeps the penalty banner dismissed across the 10s poll', async () => {
    mocks.getRiderDashboardData.mockResolvedValue({
      success: true,
      stats: defaultStats,
      activeOrders: [],
      authExpired: false,
      penaltyNotice: { count: 1, total: 410 },
    });

    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByTestId('penalty-banner')).toBeInTheDocument();

      fireEvent.click(screen.getByLabelText('Dismiss penalty notice'));
      expect(screen.queryByTestId('penalty-banner')).not.toBeInTheDocument();

      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(screen.queryByTestId('penalty-banner')).not.toBeInTheDocument();
      expect(mocks.getRiderDashboardData.mock.calls.length).toBeGreaterThanOrEqual(2);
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
    mocks.getRiderDashboardData
      .mockResolvedValueOnce({
        success: true, stats: defaultStats, activeOrders: [order],
        pendingReturns: [], penaltyNotice: null, authExpired: false,
      })
      .mockResolvedValueOnce({ success: true, stats: defaultStats, authExpired: false });

    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(terminalViewProps.current?.activeOrders).toEqual([order]);

      await act(async () => { fireEvent.click(screen.getByTitle('Refresh')); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(mocks.getRiderDashboardData).toHaveBeenCalledTimes(2);
      expect(terminalViewProps.current?.activeOrders).toEqual([order]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not overlap poll requests (a hung poll skips the next tick)', async () => {
    mocks.getRiderDashboardData
      .mockResolvedValueOnce({ success: true, stats: defaultStats, activeOrders: [], authExpired: false })
      .mockReturnValueOnce(new Promise(() => {}));

    vi.useFakeTimers();
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const afterMount = mocks.getRiderDashboardData.mock.calls.length;

      // t=10s: first poll starts and hangs forever.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(mocks.getRiderDashboardData.mock.calls.length).toBe(afterMount + 1);

      // t=20s: the interval tick fires BEFORE the hung poll's 10s client
      // timeout (verified: vitest 4.1.11 fake timers order same-deadline
      // timers by scheduling time, and the interval reschedules before the
      // timeout is created inside the previous tick). The tick sees
      // pollInFlightRef true and skips; the timeout then releases the guard.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(mocks.getRiderDashboardData.mock.calls.length).toBe(afterMount + 1);

      // t=30s: guard released at t=20s, polling resumes.
      mocks.getRiderDashboardData.mockResolvedValue({
        success: true, stats: defaultStats, activeOrders: [], authExpired: false,
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(mocks.getRiderDashboardData.mock.calls.length).toBe(afterMount + 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips the 10s poll while the app is backgrounded', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      render(<RiderDashboardPage />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const afterMount = mocks.getRiderDashboardData.mock.calls.length;

      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(mocks.getRiderDashboardData.mock.calls.length).toBe(afterMount);
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps the previous history list visible while revalidating (no skeleton)', async () => {
    const first = [{
      id: 'o1', friendly_id: 'F1', customer_name: 'A', delivery_address: 'Addr',
      distance_km: 2, rider_earning: 41, delivered_at: new Date().toISOString(),
    }];
    mocks.getRider24HHistory.mockResolvedValueOnce({ success: true, data: first });

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    let resolveSecond!: (value: unknown) => void;
    try {
      render(<RiderDashboardPage />);
      await screen.findByTestId('terminal-view');
      await waitFor(() => expect(mocks.getRiderDashboardData).toHaveBeenCalled());

      await act(async () => { fireEvent.click(screen.getByText('History')); });
      await waitFor(() => expect(historyViewProps.current?.orders).toEqual(first));
      expect(historyViewProps.current?.loading).toBe(false);

      // Expire the 30s TTL and leave the refetch hanging.
      nowSpy.mockReturnValue(1_031_000);
      mocks.getRider24HHistory.mockReturnValueOnce(
        new Promise((resolve) => { resolveSecond = resolve; }),
      );
      await act(async () => { fireEvent.click(screen.getByText('Terminal')); });
      await act(async () => { fireEvent.click(screen.getByText('History')); });
      await waitFor(() => expect(mocks.getRider24HHistory).toHaveBeenCalledTimes(2));

      expect(historyViewProps.current?.orders).toEqual(first);
      expect(historyViewProps.current?.loading).toBe(false);

      resolveSecond({ success: true, data: first });
      await act(async () => { await Promise.resolve(); });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('forwards this week\'s earnings to TerminalView', async () => {
    mocks.getRiderDashboardData.mockResolvedValue({
      success: true,
      stats: { ...defaultStats, weekEarnings: 2450, weekDeliveries: 18 },
      activeOrders: [],
      authExpired: false,
    });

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
    await waitFor(() => expect(mocks.getRiderDashboardData).toHaveBeenCalled());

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
});
