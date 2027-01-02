import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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


function chainableSelect(pick: (select: string) => unknown) {
  let select = '';
  let promise: Promise<unknown> | null = null;
  const proxy: unknown = new Proxy(() => proxy, {
    get: (_t, prop) => {
      if (prop === 'then' || prop === 'catch') {
        if (!promise) promise = Promise.resolve(pick(select));
        const fn = (promise as Record<string, unknown>)[prop as string];
        return typeof fn === 'function' ? fn.bind(promise) : fn;
      }
      if (prop === 'select') {
        return (cols: string) => {
          select = cols;
          return proxy;
        };
      }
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
    expect(fromMock).toHaveBeenCalledTimes(10); // active-membership tenant + riders totals + week delivered orders + week cancelled orders + active orders + pending-return membership + pending returns + week returns + S3 tenant leave-at-door flag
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
    fromMock.mockImplementation((table: string) => {
      if (table === 'riders') return chainable(statsRow);
      if (table === 'orders') {
        return chainableSelect((cols) =>
          cols.includes('friendly_id')
            ? { data: null, error: { message: 'db down' } }
            : { data: [], count: 0 },
        );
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
    fromMock.mockImplementation((table: string) => {
      if (table === 'riders') return chainable(statsRow);
      if (table === 'orders') {
        return chainableSelect((cols) => {
          if (cols.includes('friendly_id')) return { data: [activeOrder], error: null };
          if (cols.includes('delivered_at')) return { data: null, error: { message: 'db down' } };
          return { data: [], count: 0 };
        });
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

  it('RD-4 & RD-5: exactly 1 auth verification and 10 data DB queries (riders 4 + orders 3 + returns 2 + S3 leave-at-door flag)', async () => {
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    await getRiderDashboardData('tok', RIDER);
    expect(mocks.verifyRiderToken).toHaveBeenCalledTimes(1);
    const tableCalls = fromMock.mock.calls.map((c) => c[0]);
    expect(tableCalls.filter((t) => t === 'riders')).toHaveLength(4);
    expect(tableCalls.filter((t) => t === 'orders')).toHaveLength(3);
    expect(tableCalls.filter((t) => t === 'order_returns')).toHaveLength(2);
    expect(tableCalls.filter((t) => t === 'restaurant_settings_v2')).toHaveLength(1);
    expect(fromMock).toHaveBeenCalledTimes(10);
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

describe('getRiderDashboardData earnings breakdown (issue #155)', () => {
  interface QueryProbe {
    table: string;
    selects: string[];
    eqs: Record<string, unknown>;
    nots: Array<[string, string, unknown]>;
    ins: Record<string, unknown[]>;
    isNulls: Record<string, unknown>;
    gtes: Record<string, string>;
    lts: Record<string, string>;
  }

  function applyTimeWindow(rows: Array<Record<string, unknown>>, probe: QueryProbe) {
    return rows.filter((row) => {
      for (const [col, bound] of Object.entries(probe.gtes)) {
        const val = row[col];
        if (typeof val !== 'string' || Date.parse(val) < Date.parse(bound)) return false;
      }
      for (const [col, bound] of Object.entries(probe.lts)) {
        const val = row[col];
        if (typeof val !== 'string' || Date.parse(val) >= Date.parse(bound)) return false;
      }
      return true;
    });
  }

  function installScenarioDb(params: {
    rider?: Record<string, unknown>;
    delivered?: Array<Record<string, unknown>>;
    cancelled?: Array<Record<string, unknown>>;
    failCancelled?: boolean;
  }) {
    const probes: QueryProbe[] = [];
    fromMock.mockReset();
    fromMock.mockImplementation((table: string) => {
      const probe: QueryProbe = {
        table,
        selects: [],
        eqs: {},
        nots: [],
        ins: {},
        isNulls: {},
        gtes: {},
        lts: {},
      };
      probes.push(probe);

      const resolveData = () => {
        if (table === 'riders') {
          return {
            data: {
              total_deliveries: 10,
              total_earnings: 5000,
              rider_memberships: [
                { id: 'm1', restaurant_id: RIDER_TENANT, status: 'active' },
              ],
              ...(params.rider ?? {}),
            },
            error: null,
          };
        }
        if (table === 'orders') {
          if (probe.eqs.order_status === 'delivered') {
            return { data: applyTimeWindow(params.delivered ?? [], probe), error: null };
          }
          if (probe.eqs.order_status === 'cancelled') {
            if (params.failCancelled) {
              return { data: null, error: { message: 'cancelled read failed' } };
            }
            return { data: applyTimeWindow(params.cancelled ?? [], probe), error: null };
          }
          return { data: [], error: null };
        }
        if (table === 'restaurant_settings_v2') return { data: null, error: null };
        return { data: [], error: null };
      };

      const chain: Record<string, unknown> = {};
      const proxy: unknown = new Proxy(chain, {
        get: (_t, prop) => {
          if (prop === 'then' || prop === 'catch') {
            const p = Promise.resolve(resolveData());
            return p[prop].bind(p);
          }
          if (prop === 'select') {
            return (cols: string) => {
              probe.selects.push(cols);
              return proxy;
            };
          }
          if (prop === 'eq') {
            return (col: string, val: unknown) => {
              probe.eqs[col] = val;
              return proxy;
            };
          }
          if (prop === 'not') {
            return (col: string, op: string, val: unknown) => {
              probe.nots.push([col, op, val]);
              return proxy;
            };
          }
          if (prop === 'in') {
            return (col: string, vals: unknown[]) => {
              probe.ins[col] = vals;
              return proxy;
            };
          }
          if (prop === 'is') {
            return (col: string, val: unknown) => {
              probe.isNulls[col] = val;
              return proxy;
            };
          }
          if (prop === 'gte') {
            return (col: string, val: string) => {
              probe.gtes[col] = val;
              return proxy;
            };
          }
          if (prop === 'lt') {
            return (col: string, val: string) => {
              probe.lts[col] = val;
              return proxy;
            };
          }
          return () => proxy;
        },
      });
      return proxy;
    });
    return probes;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    // Wednesday 2026-12-16 14:00 IST (week starts Monday 2026-12-14 00:00 IST)
    vi.setSystemTime(new Date('2026-12-16T14:00:00+05:30'));
    mocks.verifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: RIDER, name: 'A', phone: '9' },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('includes payable cancelled-after-pickup legs in today and week earnings without inflating deliveries or distance', async () => {
    const probes = installScenarioDb({
      rider: { total_deliveries: 50, total_earnings: 30000 },
      delivered: [
        { rider_earning: 60, distance_km: 4.5, delivered_at: '2026-12-16T10:00:00+05:30' },
        { rider_earning: 40, distance_km: 2.0, delivered_at: '2026-12-15T18:00:00+05:30' },
      ],
      cancelled: [
        {
          rider_earning: 48,
          cancellation_stage: 3,
          utf_at: null,
          updated_at: '2026-12-16T11:00:00+05:30',
        },
        {
          rider_earning: 35,
          cancellation_stage: 2,
          utf_at: '2026-12-15T19:00:00+05:30',
          updated_at: '2026-12-15T19:00:00+05:30',
        },
        {
          rider_earning: 55,
          cancellation_stage: 2,
          utf_at: null,
          updated_at: '2026-12-16T11:30:00+05:30',
        },
      ],
    });

    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);

    expect(res.success).toBe(true);
    expect(res.stats).toEqual({
      totalDeliveries: 50,
      totalEarnings: 30000,
      todayDeliveries: 1,
      todayEarnings: 60 + 48,
      todayDistanceKm: 4.5,
      weekDeliveries: 2,
      weekEarnings: 60 + 40 + 48 + 35,
    });

    const deliveredProbe = probes.find(
      (p) => p.table === 'orders' && p.eqs.order_status === 'delivered',
    );
    const cancelledProbe = probes.find(
      (p) => p.table === 'orders' && p.eqs.order_status === 'cancelled',
    );
    expect(deliveredProbe?.eqs.restaurant_id).toBe(RIDER_TENANT);
    expect(deliveredProbe?.isNulls.deleted_at).toBeNull();
    expect(deliveredProbe?.gtes.delivered_at).toBeDefined();
    expect(deliveredProbe?.lts.delivered_at).toBeDefined();
    expect(cancelledProbe?.eqs.restaurant_id).toBe(RIDER_TENANT);
    expect(cancelledProbe?.isNulls.deleted_at).toBeNull();
    expect(cancelledProbe?.nots).toContainEqual(['cancellation_stage', 'is', null]);
    expect(cancelledProbe?.selects).toContain(
      'rider_earning, updated_at, cancellation_stage, utf_at',
    );
    expect(cancelledProbe?.gtes.updated_at).toBeDefined();
    expect(cancelledProbe?.lts.updated_at).toBeDefined();
  });

  it('excludes unpaid cancellations, zero/null earnings, and out-of-window rows at IST boundaries', async () => {
    installScenarioDb({
      delivered: [
        // Exact IST today start: 2026-12-16 00:00:00 IST = 2026-12-15T18:30:00.000Z
        { rider_earning: 30, distance_km: 2, delivered_at: '2026-12-15T18:30:00.000Z' },
        // Yesterday 23:59:59.999 IST: week-only, not today
        { rider_earning: 40, distance_km: 3, delivered_at: '2026-12-15T18:29:59.999Z' },
        // Exact Monday 00:00:00 IST: 2026-12-14 00:00:00 IST = 2026-12-13T18:30:00.000Z
        { rider_earning: 20, distance_km: 1, delivered_at: '2026-12-13T18:30:00.000Z' },
        // Prior Sunday 23:59:59.999 IST: out of week
        { rider_earning: 99, distance_km: 5, delivered_at: '2026-12-13T18:29:59.999Z' },
        // Next Monday 00:00:00 IST: out of week
        { rider_earning: 77, distance_km: 5, delivered_at: '2026-12-20T18:30:00.000Z' },
      ],
      cancelled: [
        // Owner Unable-to-Fulfil without utf_at: not payable
        { rider_earning: 50, cancellation_stage: 2, utf_at: null, updated_at: '2026-12-16T09:00:00+05:30' },
        // Owner UTF stage 2 at exact IST today start: payable
        {
          rider_earning: 45,
          cancellation_stage: 2,
          utf_at: '2026-12-16T08:00:00+05:30',
          updated_at: '2026-12-15T18:30:00.000Z',
        },
        // Zero and null earning stage 3: excluded
        { rider_earning: 0, cancellation_stage: 3, utf_at: null, updated_at: '2026-12-16T09:30:00+05:30' },
        { rider_earning: null, cancellation_stage: 3, utf_at: null, updated_at: '2026-12-16T09:40:00+05:30' },
        // Customer pre-pickup stages: not payable even with utf_at present
        { rider_earning: 60, cancellation_stage: 1, utf_at: '2026-12-16T08:00:00+05:30', updated_at: '2026-12-16T08:00:00+05:30' },
        { rider_earning: 65, cancellation_stage: 0, utf_at: null, updated_at: '2026-12-16T08:00:00+05:30' },
        // Yesterday 23:59:59.999 IST: week-only
        { rider_earning: 55, cancellation_stage: 3, utf_at: null, updated_at: '2026-12-15T18:29:59.999Z' },
        // Prior Sunday and next Monday: out of week
        { rider_earning: 70, cancellation_stage: 3, utf_at: null, updated_at: '2026-12-13T18:29:59.999Z' },
        { rider_earning: 88, cancellation_stage: 3, utf_at: null, updated_at: '2026-12-20T18:30:00.000Z' },
      ],
    });

    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);

    expect(res.success).toBe(true);
    expect(res.stats).toEqual({
      totalDeliveries: 10,
      totalEarnings: 5000,
      todayDeliveries: 1,
      todayEarnings: 30 + 45,
      todayDistanceKm: 2,
      weekDeliveries: 3,
      weekEarnings: 30 + 40 + 20 + 45 + 55,
    });
  });

  it('omits stats when the cancelled orders read fails while still returning active orders', async () => {
    installScenarioDb({
      delivered: [
        { rider_earning: 60, distance_km: 4.5, delivered_at: '2026-12-16T10:00:00+05:30' },
      ],
      failCancelled: true,
    });

    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);

    expect(res.success).toBe(true);
    expect(res.authExpired).toBe(false);
    expect(res.stats).toBeUndefined();
    expect(res.activeOrders).toEqual([]);
  });
});
