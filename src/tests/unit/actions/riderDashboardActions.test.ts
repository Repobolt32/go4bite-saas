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
vi.mock('@/lib/tenant', () => ({
  getTenantSlugFromHeaders: vi.fn(async () => 'test-resto'),
  resolveTenantBySlug: vi.fn(async () => ({ id: 'tenant-1' })),
  resolveRiderTenantId: vi.fn(async () => 'tenant-1'),
  requireTenantId: vi.fn(async () => 'tenant-1'),
}));

const RIDER = '00000000-0000-0000-0000-000000000001';
const statsRow = { data: { total_deliveries: 50, total_earnings: 30000 } };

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
    expect(fromMock).toHaveBeenCalledTimes(5); // riders totals + count + agg + active orders + pending returns
  });

  it('auth failure → definitive authExpired, no data queries', async () => {
    mocks.verifyRiderToken.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);
    expect(res).toEqual({ success: false, authExpired: true });
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('token/other-rider mismatch or bad uuid → authExpired', async () => {
    mocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: 'other', name: '', phone: '' } });
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    expect(await getRiderDashboardData('tok', RIDER)).toEqual({ success: false, authExpired: true });
    expect(await getRiderDashboardData('tok', 'not-a-uuid')).toEqual({ success: false, authExpired: true });
  });

  it('orders query error → success with empty activeOrders (not a crash)', async () => {
    fromMock.mockImplementation((table: string) => chainable(table === 'riders' ? statsRow : { data: null, count: 0 }));
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);
    expect(res.success).toBe(true);
    expect(res.activeOrders).toEqual([]);
  });

  it('RD-4 & RD-5: exactly 1 auth verification and 5 data DB queries (riders 1 + orders 3 + returns 1)', async () => {
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    await getRiderDashboardData('tok', RIDER);
    expect(mocks.verifyRiderToken).toHaveBeenCalledTimes(1);
    const tableCalls = fromMock.mock.calls.map((c) => c[0]);
    expect(tableCalls.filter((t) => t === 'riders')).toHaveLength(1);
    expect(tableCalls.filter((t) => t === 'orders')).toHaveLength(3);
    expect(tableCalls.filter((t) => t === 'order_returns')).toHaveLength(1);
    expect(fromMock).toHaveBeenCalledTimes(5);
  });
});
