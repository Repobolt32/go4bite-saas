import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockVerifyAdminSession: vi.fn(),
  mockGetRequestTenant: vi.fn(),
  mockGetDeploymentTenantId: vi.fn(),
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: mocks.mockGetRequestTenant,
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  getDeploymentTenantId: mocks.mockGetDeploymentTenantId,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

import { getDailyReport } from '@/app/actions/reportActions';

type QueryResult = { data?: unknown; error?: { message: string } | null };
type QueryCall = [method: string, ...args: unknown[]];
interface QueryContext {
  calls: QueryCall[];
  from: number;
  to: number;
}

const FIXED_NOW = new Date('2026-12-18T12:00:00+05:30'); // 06:30 UTC
const TODAY_IST = '2026-12-18';

const PATH_TENANT_A = {
  kind: 'path' as const,
  tenant: {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'tenant-a',
    name: 'Tenant A',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  },
};

const PATH_TENANT_B = {
  kind: 'path' as const,
  tenant: {
    id: '22222222-2222-4222-8222-222222222222',
    slug: 'tenant-b',
    name: 'Tenant B',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  },
};

interface RecordedDb {
  queries: QueryCall[][];
  rangeCalls: number;
}

/**
 * Wires the real tenantDb (which calls supabaseAdmin.from(table).select(...)
 * .eq('restaurant_id', tenantId)) to a chainable recorder, mirroring the
 * PostgREST builder shape used by reportActions.
 */
function installOrdersDb(
  resolveRange?: (ctx: QueryContext, index: number) => QueryResult,
): RecordedDb {
  const state: RecordedDb = { queries: [], rangeCalls: 0 };
  mocks.mockFrom.mockImplementation((table: string) => {
    if (table !== 'orders') throw new Error(`unexpected table ${table}`);
    const calls: QueryCall[] = [];
    state.queries.push(calls);
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'gte', 'lt', 'is', 'order']) {
      builder[method] = (...args: unknown[]) => {
        calls.push([method, ...args]);
        return builder;
      };
    }
    builder.range = (from: number, to: number) => {
      calls.push(['range', from, to]);
      const index = state.rangeCalls;
      state.rangeCalls += 1;
      const result = resolveRange
        ? resolveRange({ calls, from, to }, index)
        : { data: [], error: null };
      return Promise.resolve(result);
    };
    return builder;
  });
  return state;
}

function restaurantIdFilters(queries: QueryCall[][]): unknown[] {
  return queries
    .flat()
    .filter((call) => call[0] === 'eq' && call[1] === 'restaurant_id')
    .map((call) => call[2]);
}

describe('reportActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    mocks.mockGetRequestTenant.mockResolvedValue(PATH_TENANT_A);
    mocks.mockGetDeploymentTenantId.mockResolvedValue('deployment-tenant-id');
    installOrdersDb();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects unauthorized callers before tenant lookup or any query', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.mockGetRequestTenant).not.toHaveBeenCalled();
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('fails closed when the request tenant slug is invalid before any query', async () => {
    mocks.mockGetRequestTenant.mockResolvedValue({ kind: 'invalid', error: 'Unknown restaurant' });

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('scopes reads to the path tenant via tenantDb (A vs B isolation)', async () => {
    const dbA = installOrdersDb(() => ({ data: [], error: null }));
    mocks.mockGetRequestTenant.mockResolvedValueOnce(PATH_TENANT_A);
    const resultA = await getDailyReport();
    expect(resultA.success).toBe(true);
    expect(dbA.queries.length).toBeGreaterThan(0);
    expect(restaurantIdFilters(dbA.queries)).toEqual(
      dbA.queries.map(() => PATH_TENANT_A.tenant.id),
    );

    const dbB = installOrdersDb(() => ({ data: [], error: null }));
    mocks.mockGetRequestTenant.mockResolvedValueOnce(PATH_TENANT_B);
    const resultB = await getDailyReport();
    expect(resultB.success).toBe(true);
    expect(restaurantIdFilters(dbB.queries)).toEqual(
      dbB.queries.map(() => PATH_TENANT_B.tenant.id),
    );
    expect(restaurantIdFilters(dbB.queries)).not.toContain(PATH_TENANT_A.tenant.id);
    expect(mocks.mockGetDeploymentTenantId).not.toHaveBeenCalled();
  });

  it('treats an apex request as the deployment tenant bridge, never an unfiltered global scan', async () => {
    mocks.mockGetRequestTenant.mockResolvedValue({ kind: 'apex' });
    mocks.mockGetDeploymentTenantId.mockResolvedValue('deployment-tenant-id');
    const db = installOrdersDb(() => ({ data: [], error: null }));

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    expect(mocks.mockGetDeploymentTenantId).toHaveBeenCalledTimes(1);
    expect(restaurantIdFilters(db.queries)).toEqual(
      db.queries.map(() => 'deployment-tenant-id'),
    );
  });

  it('fails closed on apex when no deployment tenant is configured', async () => {
    mocks.mockGetRequestTenant.mockResolvedValue({ kind: 'apex' });
    mocks.mockGetDeploymentTenantId.mockResolvedValue(null);
    const db = installOrdersDb();

    const result = await getDailyReport();

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/NEXT_PUBLIC_RESTO_ID|not configured/i);
    expect(db.queries).toHaveLength(0);
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('returns the deployment tenant resolution error on apex', async () => {
    mocks.mockGetRequestTenant.mockResolvedValue({ kind: 'apex' });
    mocks.mockGetDeploymentTenantId.mockRejectedValue(
      new Error('NEXT_PUBLIC_RESTO_ID missing - run clone-config.sql'),
    );
    installOrdersDb();

    const result = await getDailyReport();

    expect(result).toEqual({
      success: false,
      error: 'NEXT_PUBLIC_RESTO_ID missing - run clone-config.sql',
    });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('defaults to last 7 days (today - 6 through today IST) with zero-filled ascending days', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    expect(result.data?.range).toEqual({ start: '2026-12-12', end: '2026-12-18' });
    expect(result.data?.totals).toEqual({
      totalOrders: 0,
      totalRevenue: 0,
      ordersByStatus: {},
    });
    expect(result.data?.days).toEqual([
      { date: '2026-12-12', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
      { date: '2026-12-13', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
      { date: '2026-12-14', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
      { date: '2026-12-15', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
      { date: '2026-12-16', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
      { date: '2026-12-17', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
      { date: '2026-12-18', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
    ]);
  });

  it('validates and clamps requested ranges (single-day, inverted swap, malformed, future-ended, >90 days, partial input)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);

    const single = await getDailyReport({ start: '2026-12-15', end: '2026-12-15' });
    expect(single.data?.range).toEqual({ start: '2026-12-15', end: '2026-12-15' });
    expect(single.data?.days).toHaveLength(1);
    expect(single.data?.days[0].date).toBe('2026-12-15');

    const inverted = await getDailyReport({ start: '2026-12-16', end: '2026-12-14' });
    expect(inverted.data?.range).toEqual({ start: '2026-12-14', end: '2026-12-16' });
    expect(inverted.data?.days.map((d) => d.date)).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
    ]);

    const malformed = await getDailyReport({ start: '2026-02-30', end: '2026-12-18' });
    expect(malformed.data?.range).toEqual({ start: '2026-12-12', end: '2026-12-18' });

    const future = await getDailyReport({ start: '2026-12-15', end: '2026-12-19' });
    expect(future.data?.range).toEqual({ start: '2026-12-12', end: '2026-12-18' });

    const over90 = await getDailyReport({ start: '2026-09-19', end: '2026-12-18' });
    expect(over90.data?.range).toEqual({ start: '2026-12-12', end: '2026-12-18' });

    const startOnly = await getDailyReport({ start: '2026-12-15' });
    expect(startOnly.data?.range).toEqual({ start: '2026-12-12', end: '2026-12-18' });
    const endOnly = await getDailyReport({ end: '2026-12-15' });
    expect(endOnly.data?.range).toEqual({ start: '2026-12-12', end: '2026-12-18' });
  });

  it('uses inclusive IST start midnight and exclusive end+1 midnight bounds and attributes orders by IST day', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);

    // Range: 2026-12-10 through 2026-12-11
    // startIso = 2026-12-09T18:30:00.000Z (inclusive)
    // endExclusiveIso = 2026-12-11T18:30:00.000Z (exclusive)
    const seededOrders = [
      // Just before start: 2026-12-09T23:59:59+05:30 = 2026-12-09T18:29:59.000Z -> outside range
      { id: 'out-before', order_status: 'delivered', payment_status: 'paid', total_amount: 999, delivery_fee: 0, created_at: '2026-12-09T18:29:59.000Z', rider_id: null, rider_earning: null },
      // Exactly at start: 2026-12-10T00:00:00+05:30 = 2026-12-09T18:30:00.000Z -> 2026-12-10
      { id: 'in-start', order_status: 'delivered', payment_status: 'paid', total_amount: 200, delivery_fee: 20, created_at: '2026-12-09T18:30:00.000Z', rider_id: 'r1', rider_earning: 30 },
      // Late night 2026-12-10 IST: 2026-12-10T23:55:00+05:30 = 2026-12-10T18:25:00.000Z -> 2026-12-10
      { id: 'in-d1-late', order_status: 'delivered', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: '2026-12-10T18:25:00.000Z', rider_id: 'r1', rider_earning: 40 },
      // Just after midnight IST on 2026-12-11: 2026-12-10T18:35:00.000Z (00:05 IST on 11th) -> 2026-12-11
      { id: 'in-d2-early', order_status: 'confirmed', payment_status: 'paid', total_amount: 150, delivery_fee: 15, created_at: '2026-12-10T18:35:00.000Z', rider_id: null, rider_earning: null },
      // Exactly at endExclusiveIso: 2026-12-12T00:00:00+05:30 = 2026-12-11T18:30:00.000Z -> outside range
      { id: 'out-after', order_status: 'delivered', payment_status: 'paid', total_amount: 888, delivery_fee: 0, created_at: '2026-12-11T18:30:00.000Z', rider_id: null, rider_earning: null },
    ];

    let capturedGte = '';
    let capturedLt = '';
    const db = installOrdersDb(({ calls }) => {
      const gte = calls.find((c) => c[0] === 'gte');
      const lt = calls.find((c) => c[0] === 'lt');
      capturedGte = String(gte?.[2] ?? '');
      capturedLt = String(lt?.[2] ?? '');
      const filtered = seededOrders.filter(
        (o) => o.created_at >= capturedGte && o.created_at < capturedLt,
      );
      return { data: filtered, error: null };
    });

    const result = await getDailyReport({ start: '2026-12-10', end: '2026-12-11' });

    expect(result.success).toBe(true);
    const calls = db.queries[0];
    expect(calls).toContainEqual(['gte', 'created_at', '2026-12-09T18:30:00.000Z']);
    expect(calls).toContainEqual(['lt', 'created_at', '2026-12-11T18:30:00.000Z']);
    expect(calls).toContainEqual(['is', 'deleted_at', null]);
    expect(restaurantIdFilters(db.queries)).toEqual([PATH_TENANT_A.tenant.id]);

    expect(result.data?.totals).toEqual({
      totalOrders: 3,
      totalRevenue: 180 + 270 + 135,
      ordersByStatus: {
        delivered: 2,
        confirmed: 1,
      },
    });
    expect(result.data?.days).toEqual([
      {
        date: '2026-12-10',
        orderCount: 2,
        revenue: 450,
        riderPayout: 70,
        netMargin: 500 - 70,
      },
      {
        date: '2026-12-11',
        orderCount: 1,
        revenue: 135,
        riderPayout: 0,
        netMargin: 150,
      },
    ]);
  });

  it('paginates beyond 1,000 rows with stable ordering until a short page is returned', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({
      id: `o-${String(i).padStart(4, '0')}`,
      order_status: 'delivered',
      payment_status: 'paid',
      total_amount: 110,
      delivery_fee: 10,
      created_at: '2026-12-17T06:00:00.000Z',
      rider_id: 'r1',
      rider_earning: 10,
    }));
    const page2 = Array.from({ length: 250 }, (_, i) => ({
      id: `o-${String(1000 + i).padStart(4, '0')}`,
      order_status: 'delivered',
      payment_status: 'paid',
      total_amount: 220,
      delivery_fee: 20,
      created_at: '2026-12-18T06:00:00.000Z',
      rider_id: 'r1',
      rider_earning: 20,
    }));

    const db = installOrdersDb((_ctx, index) => {
      if (index === 0) return { data: page1, error: null };
      if (index === 1) return { data: page2, error: null };
      return { data: [], error: null };
    });

    const result = await getDailyReport({ start: '2026-12-17', end: '2026-12-18' });

    expect(result.success).toBe(true);
    expect(db.queries).toHaveLength(2);
    expect(db.queries[0]).toContainEqual(['range', 0, 999]);
    expect(db.queries[1]).toContainEqual(['range', 1000, 1999]);
    expect(db.queries[0]).toContainEqual(['order', 'created_at', { ascending: true }]);
    expect(db.queries[0]).toContainEqual(['order', 'id', { ascending: true }]);

    expect(result.data?.totals).toEqual({
      totalOrders: 1250,
      totalRevenue: 1000 * 100 + 250 * 200,
      ordersByStatus: { delivered: 1250 },
    });
    expect(result.data?.days).toEqual([
      {
        date: '2026-12-17',
        orderCount: 1000,
        revenue: 100_000,
        riderPayout: 10_000,
        netMargin: 110_000 - 10_000,
      },
      {
        date: '2026-12-18',
        orderCount: 250,
        revenue: 50_000,
        riderPayout: 5_000,
        netMargin: 55_000 - 5_000,
      },
    ]);
  });

  it('counts revenue only for paid non-cancelled orders across the range', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    const nowIso = FIXED_NOW.toISOString();
    installOrdersDb(() => ({
      data: [
        { id: 'o-1', order_status: 'confirmed', payment_status: 'paid', total_amount: 500, delivery_fee: 50, created_at: nowIso, rider_id: null, rider_earning: null },
        { id: 'o-2', order_status: 'delivered', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: nowIso, rider_id: null, rider_earning: null },
        { id: 'o-3', order_status: 'cancelled', payment_status: 'paid', total_amount: 400, delivery_fee: 40, created_at: nowIso, rider_id: null, rider_earning: null },
      ],
      error: null,
    }));

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    expect(result.data?.totals.totalRevenue).toBe(720);
    const todayRow = result.data?.days.find((d) => d.date === TODAY_IST);
    expect(todayRow?.revenue).toBe(720);
  });

  it('unpaid/abandoned orders contribute zero to revenue', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    const nowIso = FIXED_NOW.toISOString();
    installOrdersDb(() => ({
      data: [
        { id: 'o-1', order_status: 'created', payment_status: 'pending', total_amount: 500, delivery_fee: 50, created_at: nowIso, rider_id: null, rider_earning: null },
        { id: 'o-2', order_status: 'delivered', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: nowIso, rider_id: 'rider-1', rider_earning: 80 },
      ],
      error: null,
    }));

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    expect(result.data?.totals.totalRevenue).toBe(270);
    expect(result.data?.days.find((d) => d.date === TODAY_IST)?.revenue).toBe(270);
  });

  it('cancelled, requires_refund, and refund_processing orders contribute zero to revenue', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    const nowIso = FIXED_NOW.toISOString();
    installOrdersDb(() => ({
      data: [
        { id: 'o-1', order_status: 'cancelled', payment_status: 'pending', total_amount: 500, delivery_fee: 50, created_at: nowIso, rider_id: null, rider_earning: null },
        { id: 'o-2', order_status: 'cancelled', payment_status: 'requires_refund', total_amount: 300, delivery_fee: 30, created_at: nowIso, rider_id: null, rider_earning: null },
        { id: 'o-3', order_status: 'cancelled', payment_status: 'refund_processing', total_amount: 300, delivery_fee: 30, created_at: nowIso, rider_id: null, rider_earning: null },
        { id: 'o-4', order_status: 'cancelled', payment_status: 'refunded', total_amount: 400, delivery_fee: 40, created_at: nowIso, rider_id: null, rider_earning: null },
      ],
      error: null,
    }));

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    expect(result.data?.totals.totalRevenue).toBe(0);
    expect(result.data?.totals.totalOrders).toBe(4);
    expect(result.data?.totals.ordersByStatus).toEqual({ cancelled: 4 });
  });

  it('ordersByStatus counts span the entire range and are unaffected by payment_status', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    installOrdersDb(() => ({
      data: [
        { id: 'o-1', order_status: 'created', payment_status: 'pending', total_amount: 500, delivery_fee: 50, created_at: '2026-12-12T10:00:00+05:30', rider_id: null, rider_earning: null },
        { id: 'o-2', order_status: 'confirmed', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: '2026-12-14T10:00:00+05:30', rider_id: null, rider_earning: null },
        { id: 'o-3', order_status: 'cancelled', payment_status: 'refunded', total_amount: 400, delivery_fee: 40, created_at: '2026-12-15T10:00:00+05:30', rider_id: null, rider_earning: null },
        { id: 'o-4', order_status: 'delivered', payment_status: 'paid', total_amount: 200, delivery_fee: 20, created_at: '2026-12-17T10:00:00+05:30', rider_id: 'r1', rider_earning: 25 },
        { id: 'o-5', order_status: 'confirmed', payment_status: 'pending', total_amount: 150, delivery_fee: 15, created_at: '2026-12-18T10:00:00+05:30', rider_id: null, rider_earning: null },
      ],
      error: null,
    }));

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    expect(result.data?.totals.totalOrders).toBe(5);
    expect(result.data?.totals.ordersByStatus).toEqual({
      created: 1,
      confirmed: 2,
      cancelled: 1,
      delivered: 1,
    });
  });

  it('BUG-043: netMargin uses gross revenue minus rider payout (delivery fee not subtracted twice)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    installOrdersDb(() => ({
      data: [
        { id: 'o-1', order_status: 'delivered', payment_status: 'paid', total_amount: 230, delivery_fee: 30, created_at: FIXED_NOW.toISOString(), rider_id: 'rider-1', rider_earning: 32 },
      ],
      error: null,
    }));

    const result = await getDailyReport();
    const todayRow = result.data?.days.find((d) => d.date === TODAY_IST);

    expect(todayRow?.revenue).toBe(200);
    expect(todayRow?.riderPayout).toBe(32);
    expect(todayRow?.netMargin).toBe(198);
  });

  it('rider payout sums only delivered orders with an assigned rider', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    const nowIso = FIXED_NOW.toISOString();
    installOrdersDb(() => ({
      data: [
        { id: 'o-1', order_status: 'delivered', payment_status: 'paid', total_amount: 500, delivery_fee: 50, created_at: nowIso, rider_id: 'rider-1', rider_earning: 120 },
        { id: 'o-2', order_status: 'confirmed', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: nowIso, rider_id: 'rider-1', rider_earning: 80 },
        { id: 'o-3', order_status: 'delivered', payment_status: 'paid', total_amount: 200, delivery_fee: 20, created_at: nowIso, rider_id: null, rider_earning: 40 },
      ],
      error: null,
    }));

    const result = await getDailyReport();
    const todayRow = result.data?.days.find((d) => d.date === TODAY_IST);

    expect(todayRow?.revenue).toBe(900);
    expect(todayRow?.riderPayout).toBe(120);
  });

  it('pays both stops of a delivered batch (no dedup, no bonus) and sums every delivered order', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    const nowIso = FIXED_NOW.toISOString();
    const orders = Array.from({ length: 6 }, (_, i) => ({
      id: `s${i}`,
      order_status: 'delivered',
      payment_status: 'paid',
      total_amount: 200,
      delivery_fee: 20,
      created_at: nowIso,
      rider_id: 'r1',
      rider_earning: i < 2 ? 50 : 10,
    }));
    installOrdersDb(() => ({ data: orders, error: null }));

    const result = await getDailyReport();
    const todayRow = result.data?.days.find((d) => d.date === TODAY_IST);
    expect(todayRow?.riderPayout).toBe(140);
  });

  it('returns the database error when the orders query fails', async () => {
    installOrdersDb(() => ({ data: null, error: { message: 'DB failure' } }));

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'DB failure' });
  });

  it('returns an error when the database query throws', async () => {
    mocks.mockFrom.mockImplementation(() => {
      throw new Error('boom');
    });

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'boom' });
  });
});
