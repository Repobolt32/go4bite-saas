import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ verifyRiderToken: vi.fn() }));

vi.mock('@/lib/auth', () => ({
  verifyRiderToken: mocks.verifyRiderToken,
  verifyRiderSession: vi.fn(),
  signRiderSession: vi.fn(),
  refreshRiderToken: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

function chainable(result: unknown) {
  const p = Promise.resolve(result) as unknown as Record<string, unknown> & Promise<unknown>;
  const proxy: unknown = new Proxy(() => proxy, {
    get: (_t, prop) => {
      if (prop === 'then' || prop === 'catch') return p[prop].bind(p);
      return proxy;
    },
  });
  return proxy;
}

const fromMock = vi.fn();
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: fromMock } }));
vi.mock('@/lib/logger', () => ({ logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const RIDER = '00000000-0000-0000-0000-000000000001';
const RIDER_TENANT = '11111111-1111-4111-8111-111111111111';
const statsRow = {
  data: {
    total_deliveries: 50,
    total_earnings: 30000,
    rider_memberships: [{ id: 'm1', restaurant_id: RIDER_TENANT, status: 'active' }],
  },
};

function installDb() {
  fromMock.mockReset();
  fromMock.mockImplementation((table: string) => {
    if (table === 'riders') return chainable(statsRow);
    return chainable({ data: [], count: 0 }); // orders tables: agg/count/active
  });
}

describe('getRiderDashboardData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installDb();
    mocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER, name: 'A', phone: '9' } });
  });

  it('verifies once and returns stats + activeOrders in one call', async () => {
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);
    expect(res.success).toBe(true);
    expect(res.authExpired).toBe(false);
    expect(res.stats?.totalDeliveries).toBe(50);
    expect(res.activeOrders).toEqual([]);
    expect(mocks.verifyRiderToken).toHaveBeenCalledTimes(1);
    expect(res.stats?.weekEarnings).toBe(0);
    expect(res.stats?.weekDeliveries).toBe(0);
    expect(fromMock).toHaveBeenCalledTimes(9); // active-membership tenant + riders totals + membership + orders week + active orders + pending-return membership + pending returns + week returns + S3 tenant leave-at-door flag
  });

  it('auth failure → definitive authExpired, no data queries', async () => {
    mocks.verifyRiderToken.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);
    expect(res).toEqual({ success: false, authExpired: true });
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('DB unavailable during token verify → transient response, not authExpired', async () => {
    mocks.verifyRiderToken.mockResolvedValue({
      success: false,
      error: 'Service Unavailable',
      unavailable: true,
    });
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);
    expect(res).toEqual({
      success: false,
      authExpired: false,
      error: 'Dashboard refresh temporarily unavailable',
    });
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('token/other-rider mismatch or bad uuid → authExpired', async () => {
    mocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: 'other', name: '', phone: '' } });
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    expect(await getRiderDashboardData('tok', RIDER)).toEqual({ success: false, authExpired: true });
    expect(await getRiderDashboardData('tok', 'not-a-uuid')).toEqual({ success: false, authExpired: true });
  });

  it('active orders read error → activeOrders omitted (not cleared to [])', async () => {
    let ordersCall = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === 'riders') return chainable(statsRow);
      if (table === 'orders') {
        ordersCall += 1;
        return ordersCall === 1
          ? chainable({ data: null, error: { message: 'db down' } })
          : chainable({ data: [], count: 0 });
      }
      return chainable({ data: [], count: 0 });
    });

    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);

    expect(res.success).toBe(true);
    expect(res.authExpired).toBe(false);
    expect(res.activeOrders).toBeUndefined();
    expect(res.stats).toBeDefined();
  });

  it('stats read error → stats omitted, active orders still applied', async () => {
    const activeOrder = { id: 'o1', order_status: 'preparing' };
    let ordersCall = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === 'riders') return chainable(statsRow);
      if (table === 'orders') {
        ordersCall += 1;
        return ordersCall === 1
          ? chainable({ data: [activeOrder], error: null })
          : chainable({ data: null, error: { message: 'db down' } });
      }
      return chainable({ data: [], count: 0 });
    });

    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);

    expect(res.stats).toBeUndefined();
    expect(res.activeOrders).toMatchObject([activeOrder]);
  });

  it('pending returns read error → pendingReturns omitted, penaltyNotice still derived', async () => {
    const returnsRow = { id: 'r1', order_id: 'o1', created_at: null, penalty_amount: 410 };
    let returnsCall = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === 'riders') return chainable(statsRow);
      if (table === 'order_returns') {
        returnsCall += 1;
        // Pending returns resolves its membership first, so it is call 1; the
        // week-returns banner is call 2.
        return returnsCall === 1
          ? chainable({ data: null, error: { message: 'db down' } })
          : chainable({ data: [returnsRow], error: null });
      }
      return chainable({ data: [], count: 0 });
    });

    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);

    expect(res.pendingReturns).toBeUndefined();
    expect(res.penaltyNotice).toEqual({ count: 1, total: 410 });
  });

  it('week returns read error → penaltyNotice omitted (banner keeps its last value)', async () => {
    let returnsCall = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === 'riders') return chainable(statsRow);
      if (table === 'order_returns') {
        returnsCall += 1;
        // Pending returns (call 1) is empty; the week-returns banner (call 2) errors.
        return returnsCall === 1
          ? chainable({ data: [], error: null })
          : chainable({ data: null, error: { message: 'db down' } });
      }
      return chainable({ data: [], count: 0 });
    });

    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);

    expect(res.pendingReturns).toEqual([]);
    expect(res.penaltyNotice).toBeUndefined();
  });

  it('derives penaltyNotice from the week returns rows', async () => {
    const returnsRow = { id: 'r1', order_id: 'o1', created_at: null, penalty_amount: 410 };
    fromMock.mockImplementation((table: string) => {
      if (table === 'riders') return chainable(statsRow);
      if (table === 'order_returns') return chainable({ data: [returnsRow], error: null });
      return chainable({ data: [], count: 0 });
    });
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);
    expect(res.success).toBe(true);
    expect(res.penaltyNotice).toEqual({ count: 1, total: 410 });
  });

  it('RD-4 & RD-5: exactly 1 auth verification and 9 data DB queries (riders 4 + orders 2 + returns 2 + S3 leave-at-door flag)', async () => {
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    await getRiderDashboardData('tok', RIDER);
    expect(mocks.verifyRiderToken).toHaveBeenCalledTimes(1);
    const tableCalls = fromMock.mock.calls.map((c) => c[0]);
    expect(tableCalls.filter((t) => t === 'riders')).toHaveLength(4);
    expect(tableCalls.filter((t) => t === 'orders')).toHaveLength(2);
    expect(tableCalls.filter((t) => t === 'order_returns')).toHaveLength(2);
    expect(tableCalls.filter((t) => t === 'restaurant_settings_v2')).toHaveLength(1);
    expect(fromMock).toHaveBeenCalledTimes(9);
  });

  it('a hung data read times out and returns partial data without claiming auth expiry', async () => {
    vi.useFakeTimers();
    try {
      fromMock.mockImplementation((table: string) => {
        if (table === 'riders') {
          return chainable({
            data: {
              total_deliveries: 5,
              total_earnings: 1000,
              rider_memberships: [{ id: 'm1', restaurant_id: RIDER_TENANT, status: 'active' }],
            },
            error: null,
          });
        }
        return chainable(new Promise<never>(() => {}));
      });

      const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
      const pending = getRiderDashboardData('tok', RIDER);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(6_000);
      const res = await pending;

      expect(res.success).toBe(true);
      expect(res.authExpired).toBe(false);
      expect(res.stats).toBeUndefined();
      expect(res.activeOrders).toBeUndefined();
      expect(res.pendingReturns).toBeUndefined();
      expect(res.penaltyNotice).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a hung token verification times out without triggering the logout streak', async () => {
    vi.useFakeTimers();
    try {
      mocks.verifyRiderToken.mockReturnValue(new Promise(() => {}));

      const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
      const pending = getRiderDashboardData('tok', RIDER);
      await vi.advanceTimersByTimeAsync(6_000);
      const res = await pending;

      expect(res).toEqual({
        success: false,
        authExpired: false,
        error: 'Dashboard refresh timed out',
      });
      expect(fromMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
