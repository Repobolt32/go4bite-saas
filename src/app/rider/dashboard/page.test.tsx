import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import RiderDashboardPage from './page';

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
  default: () => <div data-testid="earnings-view">EarningsView Mock</div>,
}));

vi.mock('@/components/rider/HistoryView', () => ({
  default: () => <div data-testid="history-view">HistoryView Mock</div>,
}));

const riderSession = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Test Rider',
  phone: '9876543210',
  token: 'test-jwt-token',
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
      rider: { id: riderSession.id, name: riderSession.name, phone: riderSession.phone },
      token: riderSession.token,
    });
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
  it('restores online=true from localStorage at mount without a DB write (F13)', async () => {
    localStorage.setItem('rider_isOnline', 'true');
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    expect(screen.getByText(/Online & Ready/)).toBeInTheDocument();
    expect(mocks.setRiderOnline).not.toHaveBeenCalled();
  });

  it('mount with nothing saved stays offline without a DB write; resume sync writes false (kills stale-true) (F13)', async () => {
    render(<RiderDashboardPage />);

    await screen.findByTestId('terminal-view');
    expect(mocks.setRiderOnline).not.toHaveBeenCalled();

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    // The resume listener attaches in an effect that depends on the hydrated
    // rider+token, which can commit a tick after `terminal-view` first appears.
    // Retry the dispatch until it is observed rather than sleeping.
    await waitFor(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      expect(mocks.setRiderOnline).toHaveBeenCalledWith(
        expect.any(String),
        riderSession.id,
        false,
      );
    });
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
    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    const callsBefore = mocks.getRiderDashboardData.mock.calls.length;
    await act(async () => { fireEvent.click(screen.getByText('History')); });
    expect(mocks.getRider24HHistory).toHaveBeenCalledTimes(1);
    expect(mocks.getRiderDashboardData.mock.calls.length).toBe(callsBefore);
    expect(screen.getByTestId('history-view')).toBeInTheDocument();
  });

  it('History refetch is guarded within 30s (second click is free)', async () => {
    render(<RiderDashboardPage />);
    await screen.findByTestId('terminal-view');
    await act(async () => { fireEvent.click(screen.getByText('History')); });
    await act(async () => { fireEvent.click(screen.getByText('Terminal')); });
    await act(async () => { fireEvent.click(screen.getByText('History')); });
    expect(mocks.getRider24HHistory).toHaveBeenCalledTimes(1);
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
});
