import { render, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import RiderDashboardPage from './page';
import { markOrderAsDeliveredRider, updateLocation } from '@/app/actions/riderActions';

// S2 (issue #7): the Deliver tap's spinner must cover only acquisition +
// upload + the delivery write; the stats refresh runs afterward in the
// background. The background-location hook is mocked so each test controls the
// freshness of the uploader's last fix and can count geolocation acquisitions.

const mocks = vi.hoisted(() => ({
  getRiderDashboardData: vi.fn(),
  setRiderOnline: vi.fn(),
  getRider24HHistory: vi.fn(),
  refreshRiderSessionToken: vi.fn(),
  getRiderSession: vi.fn(),
}));

// Controllable stand-in for the real hook's exposed last-fix state.
const locationMock = vi.hoisted(() => ({
  lastFixAt: null as number | null,
  lastLat: null as number | null,
  lastLng: null as number | null,
  getCurrentPosition: vi.fn(),
}));

const terminalViewProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

const mockPush = vi.fn();
const mockRouter = { push: mockPush };

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/rider/dashboard',
}));

vi.mock('@/hooks/useBackgroundLocation', () => ({
  useBackgroundLocation: () => ({
    geoError: null,
    setGeoError: vi.fn(),
    lastLat: locationMock.lastLat,
    lastLng: locationMock.lastLng,
    lastFixAt: locationMock.lastFixAt,
    getCurrentPosition: locationMock.getCurrentPosition,
  }),
  LocationSync: {
    startTracking: vi.fn(),
    stopTracking: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  },
}));

vi.mock('lucide-react', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    Bike: () => null,
    BarChart3: () => null,
    LogOut: () => null,
    RefreshCw: () => null,
    Clock: () => null,
    AlertCircle: () => null,
    X: () => null,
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
  getRiderStats: vi.fn(),
  getRiderActiveOrder: vi.fn(),
  getRiderActiveOrders: vi.fn(),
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

const defaultStats = {
  totalDeliveries: 50,
  totalEarnings: 30000,
  todayDeliveries: 5,
  todayEarnings: 500,
  todayDistanceKm: 12.5,
};

type DeliverHandler = (
  orderId: string,
  deliveryCode?: string,
) => Promise<{ success: boolean; error?: string }>;

function makeFetchResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

const fetchMock = vi.fn<typeof fetch>();

describe('RiderDashboardPage — Deliver tap (S2 / issue #7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    locationMock.lastFixAt = null;
    locationMock.lastLat = null;
    locationMock.lastLng = null;
    locationMock.getCurrentPosition.mockReset();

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
    // Keep the mount-time token refresh from replacing the session token so
    // action-call assertions are deterministic.
    mocks.refreshRiderSessionToken.mockResolvedValue({ success: false });
    mocks.getRiderDashboardData.mockResolvedValue({
      success: true,
      stats: defaultStats,
      activeOrders: [],
      pendingReturns: [],
      penaltyNotice: null,
      authExpired: false,
    });
    mocks.setRiderOnline.mockResolvedValue({ success: true });
    mocks.getRider24HHistory.mockResolvedValue({ success: true, data: [] });
    vi.mocked(updateLocation).mockResolvedValue({ success: true });
    vi.mocked(markOrderAsDeliveredRider).mockResolvedValue({ success: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });

  const mountDashboard = async (): Promise<DeliverHandler> => {
    render(<RiderDashboardPage />);
    // Flush hydration (getRiderSession -> setRider -> mount refreshData).
    for (let i = 0; i < 5 && fetchMock.mock.calls.length === 0; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    }
    // The mount refresh implies the session hydrated with a real token.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.getRiderDashboardData).not.toHaveBeenCalled();
    const onDelivered = terminalViewProps.current?.onDelivered as DeliverHandler;
    expect(onDelivered).toBeTypeOf('function');
    return onDelivered;
  };

  it('clears the spinner the moment the deliver action returns; stats refresh afterward in the background', async () => {
    vi.useFakeTimers();
    try {
      // Fresh uploader fix: the slimmest deliver path — no acquisition, no upload.
      locationMock.lastFixAt = Date.now() - 2_000;
      locationMock.getCurrentPosition.mockResolvedValue({ latitude: 24.8, longitude: 85.0 });

      let resolveDeliver!: (v: { success: boolean; error?: string }) => void;
      vi.mocked(markOrderAsDeliveredRider).mockImplementationOnce(
        () => new Promise((resolve) => { resolveDeliver = resolve; }),
      );
      // The post-delivery stats refresh hangs until we release it.
      let resolveRefresh!: (v: Response) => void;
      fetchMock
        .mockResolvedValueOnce(
          makeFetchResponse({
            success: true, stats: defaultStats, activeOrders: [], authExpired: false,
          }),
        )
        .mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));

      const onDelivered = await mountDashboard();

      let deliverPromise!: Promise<{ success: boolean; error?: string }>;
      await act(async () => {
        deliverPromise = onDelivered('11111111-1111-4111-8111-111111111111', '246810');
      });

      // Delivery write still in flight: the spinner covers it.
      expect(terminalViewProps.current?.actionLoading).toBe(true);
      expect(vi.mocked(markOrderAsDeliveredRider)).toHaveBeenCalledWith(
        'test-jwt-token',
        '11111111-1111-4111-8111-111111111111',
        riderSession.id,
        '246810',
      );
      // Fresh fix — no geolocation acquisition, no redundant GPS upload.
      expect(locationMock.getCurrentPosition).not.toHaveBeenCalled();
      expect(updateLocation).not.toHaveBeenCalled();

      let res!: { success: boolean; error?: string };
      await act(async () => {
        resolveDeliver({ success: true });
        res = await deliverPromise;
      });

      // S2: the spinner cleared as soon as the deliver action returned — the
      // background stats refresh is still in flight and is NOT holding it up.
      expect(res).toEqual({ success: true });
      expect(terminalViewProps.current?.actionLoading).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(mocks.getRiderDashboardData).not.toHaveBeenCalled();
      // The delivery write happened before the stats refresh.
      expect(
        vi.mocked(markOrderAsDeliveredRider).mock.invocationCallOrder[0] <
        fetchMock.mock.invocationCallOrder[1],
      ).toBe(true);

      // The background refresh lands afterwards without blocking anything.
      await act(async () => {
        resolveRefresh(
          makeFetchResponse({
            success: true,
            stats: { ...defaultStats, todayDeliveries: 6 },
            activeOrders: [],
            authExpired: false,
          }),
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(terminalViewProps.current?.stats).toMatchObject({ todayDeliveries: 6 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips geolocation acquisition and upload when the uploader fix is fresh', async () => {
    vi.useFakeTimers();
    try {
      locationMock.lastFixAt = Date.now() - 2_000;
      locationMock.getCurrentPosition.mockResolvedValue({ latitude: 24.8, longitude: 85.0 });

      const onDelivered = await mountDashboard();
      let res!: { success: boolean; error?: string };
      await act(async () => {
        res = await onDelivered('11111111-1111-4111-8111-111111111111', '246810');
      });

      expect(res).toEqual({ success: true });
      expect(locationMock.getCurrentPosition).not.toHaveBeenCalled();
      expect(updateLocation).not.toHaveBeenCalled();
      expect(vi.mocked(markOrderAsDeliveredRider)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(markOrderAsDeliveredRider)).toHaveBeenCalledWith(
        'test-jwt-token',
        '11111111-1111-4111-8111-111111111111',
        riderSession.id,
        '246810',
      );
      // Stats still refresh in the background after a successful delivery.
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(mocks.getRiderDashboardData).not.toHaveBeenCalled();
      expect(terminalViewProps.current?.actionLoading).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still acquires and uploads a fresh fix when the uploader fix is stale', async () => {
    vi.useFakeTimers();
    try {
      locationMock.lastFixAt = Date.now() - 60_000;
      locationMock.getCurrentPosition.mockResolvedValue({ latitude: 24.79, longitude: 85.01 });

      const onDelivered = await mountDashboard();
      let res!: { success: boolean; error?: string };
      await act(async () => {
        res = await onDelivered('11111111-1111-4111-8111-111111111111', '246810');
      });

      expect(res).toEqual({ success: true });
      expect(locationMock.getCurrentPosition).toHaveBeenCalledTimes(1);
      expect(updateLocation).toHaveBeenCalledTimes(1);
      expect(updateLocation).toHaveBeenCalledWith('test-jwt-token', riderSession.id, 24.79, 85.01);
      // Sequential order preserved: acquire -> upload -> delivery write.
      expect(
        locationMock.getCurrentPosition.mock.invocationCallOrder[0] <
        vi.mocked(updateLocation).mock.invocationCallOrder[0] &&
        vi.mocked(updateLocation).mock.invocationCallOrder[0] <
        vi.mocked(markOrderAsDeliveredRider).mock.invocationCallOrder[0],
      ).toBe(true);
      expect(vi.mocked(markOrderAsDeliveredRider)).toHaveBeenCalledWith(
        'test-jwt-token',
        '11111111-1111-4111-8111-111111111111',
        riderSession.id,
        '246810',
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(mocks.getRiderDashboardData).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('still acquires a fix when no uploader fix exists yet (lastFixAt null)', async () => {
    vi.useFakeTimers();
    try {
      locationMock.lastFixAt = null;
      locationMock.getCurrentPosition.mockResolvedValue({ latitude: 24.79, longitude: 85.01 });

      const onDelivered = await mountDashboard();
      let res!: { success: boolean; error?: string };
      await act(async () => {
        res = await onDelivered('11111111-1111-4111-8111-111111111111', '246810');
      });

      expect(res).toEqual({ success: true });
      expect(locationMock.getCurrentPosition).toHaveBeenCalledTimes(1);
      expect(updateLocation).toHaveBeenCalledWith('test-jwt-token', riderSession.id, 24.79, 85.01);
    } finally {
      vi.useRealTimers();
    }
  });

  it('proceeds with the delivery (server fail-closed) when acquisition fails on a stale fix', async () => {
    vi.useFakeTimers();
    try {
      locationMock.lastFixAt = Date.now() - 60_000;
      locationMock.getCurrentPosition.mockRejectedValue(new Error('GPS unavailable'));

      const onDelivered = await mountDashboard();
      let res!: { success: boolean; error?: string };
      await act(async () => {
        res = await onDelivered('11111111-1111-4111-8111-111111111111', '246810');
      });

      // Client-side GPS stays best-effort: the delivery write still happens and
      // the server's distance gate judges the last uploaded position.
      expect(res).toEqual({ success: true });
      expect(locationMock.getCurrentPosition).toHaveBeenCalledTimes(1);
      expect(updateLocation).not.toHaveBeenCalled();
      expect(vi.mocked(markOrderAsDeliveredRider)).toHaveBeenCalledWith(
        'test-jwt-token',
        '11111111-1111-4111-8111-111111111111',
        riderSession.id,
        '246810',
      );
      expect(terminalViewProps.current?.actionLoading).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the spinner up through a failed delivery and surfaces the error', async () => {
    vi.useFakeTimers();
    try {
      locationMock.lastFixAt = Date.now() - 2_000;
      vi.mocked(markOrderAsDeliveredRider).mockResolvedValueOnce({
        success: false,
        error: 'Too far from the delivery address.',
      });

      const onDelivered = await mountDashboard();
      let res!: { success: boolean; error?: string };
      await act(async () => {
        res = await onDelivered('11111111-1111-4111-8111-111111111111', '246810');
      });

      expect(res).toEqual({ success: false, error: 'Too far from the delivery address.' });
      expect(terminalViewProps.current?.actionLoading).toBe(false);
      // No stats refresh on failure — the order is still active.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(mocks.getRiderDashboardData).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
