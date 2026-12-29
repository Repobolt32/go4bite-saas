import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockGte: vi.fn(),
  mockIs: vi.fn(),
  mockOrder: vi.fn(),
  mockFrom: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
  mockResolveReadTenant: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/requestTenant', () => ({
  resolveReadTenant: mocks.mockResolveReadTenant,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

import { getDailyReport } from '@/app/actions/reportActions';

type QueryResult = { data?: unknown; error?: { message: string } | null };
type QueryCall = [method: string, ...args: unknown[]];

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createQueryRecorder(result: QueryResult | Promise<QueryResult>) {
  const calls: QueryCall[] = [];
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'gte', 'is', 'order']) {
    builder[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return builder;
    };
  }
  builder.then = (
    onFulfilled: (value: QueryResult) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ) => {
    calls.push(['then']);
    return Promise.resolve(result).then(onFulfilled, onRejected);
  };
  return { builder, calls };
}

async function flushMicrotasks(ticks = 10) {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

async function flushUntil(predicate: () => boolean, maxTicks = 50) {
  for (let i = 0; i < maxTicks; i += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
}

const PATH_TENANT = {
  ok: true as const,
  tenantId: 'tenant-1',
  source: 'path' as const,
};

describe('reportActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockReset();
    mocks.mockResolveReadTenant.mockReset();
    mocks.mockFrom.mockReset();
    mocks.mockSelect.mockReset();
    mocks.mockEq.mockReset();
    mocks.mockGte.mockReset();
    mocks.mockIs.mockReset();
    mocks.mockOrder.mockReset();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    mocks.mockResolveReadTenant.mockResolvedValue(PATH_TENANT);

    const chain = {
      select: mocks.mockSelect,
      eq: mocks.mockEq,
      gte: mocks.mockGte,
      is: mocks.mockIs,
      order: mocks.mockOrder,
    };

    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockGte.mockReturnValue(chain);
    mocks.mockIs.mockReturnValue(chain);
  });

  it('should reject unauthorized user', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

    const result = await getDailyReport();
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('should count revenue only for paid orders (today)', async () => {
    const mockTodayOrders = [
      { id: 'o-1', order_status: 'confirmed', payment_status: 'paid', total_amount: 500, delivery_fee: 50, created_at: new Date().toISOString() },
      { id: 'o-2', order_status: 'delivered', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: new Date().toISOString() },
      { id: 'o-3', order_status: 'cancelled', payment_status: 'paid', total_amount: 400, delivery_fee: 40, created_at: new Date().toISOString() },
    ];

    const mockWeeklyOrders = mockTodayOrders.map(o => ({ ...o, rider_id: null, rider_earning: null, distance_km: null }));

    mocks.mockOrder
      .mockResolvedValueOnce({ data: mockTodayOrders, error: null })
      .mockResolvedValueOnce({ data: mockWeeklyOrders, error: null });

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    // o-3 is cancelled+paid — revenue must exclude it even though payment is 'paid'
    // (500-50) + (300-30) = 450 + 270 = 720 (o-3 excluded)
    expect(result.data?.today.totalRevenue).toBe(720);
    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
    const weeklyToday = result.data?.weekly.find(w => w.date === todayStr);
    // weekly view also excludes cancelled+paid
    expect(weeklyToday?.revenue).toBe(720);
  });

  it('unpaid/abandoned order contributes zero to totalRevenue (today)', async () => {
    const mockTodayOrders = [
      { id: 'o-1', order_status: 'created', payment_status: 'pending', total_amount: 500, delivery_fee: 50, created_at: new Date().toISOString() },
      { id: 'o-2', order_status: 'confirmed', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: new Date().toISOString() },
    ];

    const mockWeeklyOrders = mockTodayOrders.map(o => ({ ...o, rider_id: null, rider_earning: null, distance_km: null }));

    mocks.mockOrder
      .mockResolvedValueOnce({ data: mockTodayOrders, error: null })
      .mockResolvedValueOnce({ data: mockWeeklyOrders, error: null });

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    // Only o-2 (paid) contributes: 300 - 30 = 270
    // o-1 is pending (abandoned), contributes zero
    expect(result.data?.today.totalRevenue).toBe(270);
  });

  it('unpaid/abandoned order contributes zero to revenue in weekly view', async () => {
    const mockTodayOrders = [
      { id: 'o-1', order_status: 'created', payment_status: 'pending', total_amount: 500, delivery_fee: 50, created_at: new Date().toISOString() },
      { id: 'o-2', order_status: 'delivered', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: new Date().toISOString() },
    ];

    const mockWeeklyOrders = [
      { id: 'o-1', order_status: 'created', payment_status: 'pending', total_amount: 500, delivery_fee: 50, created_at: new Date().toISOString(), rider_id: null, rider_earning: null, distance_km: null },
      { id: 'o-2', order_status: 'delivered', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: new Date().toISOString(), rider_id: 'rider-1', rider_earning: 80, distance_km: 3 },
    ];

    mocks.mockOrder
      .mockResolvedValueOnce({ data: mockTodayOrders, error: null })
      .mockResolvedValueOnce({ data: mockWeeklyOrders, error: null });

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
    const weeklyToday = result.data?.weekly.find(w => w.date === todayStr);

    expect(weeklyToday).toBeDefined();
    // Only the paid order contributes revenue: 300 - 30 = 270
    expect(weeklyToday?.revenue).toBe(270);
  });

  it('cancelled order contributes zero to revenue (no regression)', async () => {
    const mockTodayOrders = [
      { id: 'o-1', order_status: 'cancelled', payment_status: 'pending', total_amount: 500, delivery_fee: 50, created_at: new Date().toISOString() },
      { id: 'o-2', order_status: 'cancelled', payment_status: 'requires_refund', total_amount: 300, delivery_fee: 30, created_at: new Date().toISOString() },
      { id: 'o-3', order_status: 'cancelled', payment_status: 'refunded', total_amount: 400, delivery_fee: 40, created_at: new Date().toISOString() },
    ];

    const mockWeeklyOrders = mockTodayOrders.map(o => ({ ...o, rider_id: null, rider_earning: null, distance_km: null }));

    mocks.mockOrder
      .mockResolvedValueOnce({ data: mockTodayOrders, error: null })
      .mockResolvedValueOnce({ data: mockWeeklyOrders, error: null });

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    // None are 'paid', so zero revenue
    expect(result.data?.today.totalRevenue).toBe(0);

    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
    const weeklyToday = result.data?.weekly.find(w => w.date === todayStr);
    expect(weeklyToday?.revenue).toBe(0);
  });

  it('ordersByStatus counts are unaffected by payment_status (counts every order)', async () => {
    const mockTodayOrders = [
      { id: 'o-1', order_status: 'created', payment_status: 'pending', total_amount: 500, delivery_fee: 50, created_at: new Date().toISOString() },
      { id: 'o-2', order_status: 'confirmed', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: new Date().toISOString() },
      { id: 'o-3', order_status: 'cancelled', payment_status: 'refunded', total_amount: 400, delivery_fee: 40, created_at: new Date().toISOString() },
      { id: 'o-4', order_status: 'delivered', payment_status: 'paid', total_amount: 200, delivery_fee: 20, created_at: new Date().toISOString() },
      { id: 'o-5', order_status: 'confirmed', payment_status: 'pending', total_amount: 150, delivery_fee: 15, created_at: new Date().toISOString() },
    ];

    const mockWeeklyOrders = mockTodayOrders.map(o => ({ ...o, rider_id: null, rider_earning: null, distance_km: null }));

    mocks.mockOrder
      .mockResolvedValueOnce({ data: mockTodayOrders, error: null })
      .mockResolvedValueOnce({ data: mockWeeklyOrders, error: null });

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    expect(result.data?.today.totalOrders).toBe(5);
    expect(result.data?.today.ordersByStatus).toEqual({
      created: 1,
      confirmed: 2,
      cancelled: 1,
      delivered: 1,
    });
  });

  it('paid order contributes its net amount (total_amount - delivery_fee)', async () => {
    const mockTodayOrders = [
      { id: 'o-1', order_status: 'delivered', payment_status: 'paid', total_amount: 1000, delivery_fee: 100, created_at: new Date().toISOString() },
    ];

    const mockWeeklyOrders = [
      { id: 'o-1', order_status: 'delivered', payment_status: 'paid', total_amount: 1000, delivery_fee: 100, created_at: new Date().toISOString(), rider_id: 'rider-1', rider_earning: 80, distance_km: 3 },
    ];

    mocks.mockOrder
      .mockResolvedValueOnce({ data: mockTodayOrders, error: null })
      .mockResolvedValueOnce({ data: mockWeeklyOrders, error: null });

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    // 1000 - 100 = 900
    expect(result.data?.today.totalRevenue).toBe(900);

    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
    const weeklyToday = result.data?.weekly.find(w => w.date === todayStr);
    expect(weeklyToday?.revenue).toBe(900);
  });

  it('BUG-043: netMargin uses gross revenue minus rider payout (delivery fee not subtracted twice)', async () => {
    const mockTodayOrders = [
      { id: 'o-1', order_status: 'delivered', payment_status: 'paid', total_amount: 230, delivery_fee: 30, created_at: new Date().toISOString() },
    ];
    const mockWeeklyOrders = [
      { id: 'o-1', order_status: 'delivered', payment_status: 'paid', total_amount: 230, delivery_fee: 30, created_at: new Date().toISOString(), rider_id: 'rider-1', rider_earning: 32, distance_km: 3 },
    ];

    mocks.mockOrder
      .mockResolvedValueOnce({ data: mockTodayOrders, error: null })
      .mockResolvedValueOnce({ data: mockWeeklyOrders, error: null });

    const result = await getDailyReport();

    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
    const weeklyToday = result.data?.weekly.find(w => w.date === todayStr);

    expect(weeklyToday?.revenue).toBe(200);
    expect(weeklyToday?.riderPayout).toBe(32);
    // 230 (gross) - 32 (rider) = 198; NOT 200 - 32 = 168.
    expect(weeklyToday?.netMargin).toBe(198);
  });

  it('refund_processing and requires_refund do not count as revenue', async () => {
    const mockTodayOrders = [
      { id: 'o-1', order_status: 'cancelled', payment_status: 'requires_refund', total_amount: 500, delivery_fee: 50, created_at: new Date().toISOString() },
      { id: 'o-2', order_status: 'cancelled', payment_status: 'refund_processing', total_amount: 300, delivery_fee: 30, created_at: new Date().toISOString() },
    ];

    const mockWeeklyOrders = mockTodayOrders.map(o => ({ ...o, rider_id: null, rider_earning: null, distance_km: null }));

    mocks.mockOrder
      .mockResolvedValueOnce({ data: mockTodayOrders, error: null })
      .mockResolvedValueOnce({ data: mockWeeklyOrders, error: null });

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    expect(result.data?.today.totalRevenue).toBe(0);
  });

  it('rider payout logic is unaffected (still uses order_status === delivered)', async () => {
    const mockTodayOrders = [
      { id: 'o-1', order_status: 'delivered', payment_status: 'paid', total_amount: 500, delivery_fee: 50, created_at: new Date().toISOString() },
    ];

    const mockWeeklyOrders = [
      { id: 'o-1', order_status: 'delivered', payment_status: 'paid', total_amount: 500, delivery_fee: 50, created_at: new Date().toISOString(), rider_id: 'rider-1', rider_earning: 120, distance_km: 5 },
      // This order is paid but NOT delivered — rider payout should not be counted
      { id: 'o-2', order_status: 'confirmed', payment_status: 'paid', total_amount: 300, delivery_fee: 30, created_at: new Date().toISOString(), rider_id: 'rider-1', rider_earning: 80, distance_km: 3 },
    ];

    mocks.mockOrder
      .mockResolvedValueOnce({ data: mockTodayOrders, error: null })
      .mockResolvedValueOnce({ data: mockWeeklyOrders, error: null });

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
    const weeklyToday = result.data?.weekly.find(w => w.date === todayStr);

    // Revenue: both paid orders contribute: (500-50) + (300-30) = 450 + 270 = 720
    expect(weeklyToday?.revenue).toBe(720);
    // Rider payout: only delivered order counts: 120 (no bonus, < 5 deliveries)
    expect(weeklyToday?.riderPayout).toBe(120);
  });

  it('both report queries exclude soft-deleted orders (deleted_at IS NULL filter)', async () => {
    mocks.mockOrder
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: [], error: null });

    const result = await getDailyReport();
    expect(result.success).toBe(true);

    // Each query: select -> gte -> is(deleted_at, null) -> order
    expect(mocks.mockIs).toHaveBeenCalledTimes(2);
    expect(mocks.mockIs).toHaveBeenCalledWith('deleted_at', null);
    // Filter is applied on both the today and the weekly queries
    expect(mocks.mockGte).toHaveBeenCalledTimes(2);
  });

  it('pays both stops of a delivered batch (no dedup, no bonus)', async () => {
    const nowIso = new Date().toISOString();
    const weekOrders = [
      { id: 'x1', order_status: 'delivered', payment_status: 'paid', total_amount: 200, delivery_fee: 30, created_at: nowIso, rider_id: 'r1', rider_earning: 50, distance_km: 2, batch_id: 'b1' },
      { id: 'x2', order_status: 'delivered', payment_status: 'paid', total_amount: 200, delivery_fee: 30, created_at: nowIso, rider_id: 'r1', rider_earning: 50, distance_km: 2, batch_id: 'b1' },
    ];
    mocks.mockOrder
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: weekOrders, error: null });

    const result = await getDailyReport();
    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
    const weeklyToday = result.data!.weekly.find(w => w.date === todayStr)!;
    expect(weeklyToday.riderPayout).toBe(100);
  });

  it('sums every delivered order with no nightly bonus', async () => {
    const nowIso = new Date().toISOString();
    const weekOrders = Array.from({ length: 6 }, (_, i) => ({
      id: `s${i}`,
      order_status: 'delivered',
      payment_status: 'paid',
      total_amount: 200,
      delivery_fee: 20,
      created_at: nowIso,
      rider_id: 'r1',
      rider_earning: 10,
      distance_km: 2,
      batch_id: i < 2 ? 'b1' : null,
    }));
    mocks.mockOrder
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: weekOrders, error: null });

    const result = await getDailyReport();
    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
    const weeklyToday = result.data!.weekly.find(w => w.date === todayStr)!;
    expect(weeklyToday.riderPayout).toBe(60);
  });

  it('rejects unauthorized callers before tenant lookup or any query', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.mockResolveReadTenant).not.toHaveBeenCalled();
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('fails closed when the request tenant slug is invalid before any query', async () => {
    mocks.mockResolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'invalid-slug',
      error: 'Unknown restaurant',
    });

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('fails closed on apex without a bridge tenant before any query', async () => {
    mocks.mockResolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'no-bridge-tenant',
      error: 'Unknown restaurant',
    });

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('fails closed when the bridge tenant resolution throws', async () => {
    mocks.mockResolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'bridge-error',
      error: 'Unknown restaurant',
    });

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('scopes both report queries to the path tenant and still pays for the day', async () => {
    mocks.mockResolveReadTenant.mockResolvedValue(PATH_TENANT);
    const todayRows = [
      {
        id: 't1',
        order_status: 'delivered',
        payment_status: 'paid',
        total_amount: 100,
        delivery_fee: 10,
        created_at: new Date().toISOString(),
      },
    ];
    const weekRows = [
      {
        ...todayRows[0],
        rider_id: 'r1',
        rider_earning: 30,
        batch_id: null,
        distance_km: 2,
      },
    ];
    const responses: QueryResult[] = [
      { data: todayRows, error: null },
      { data: weekRows, error: null },
    ];
    let index = 0;
    const queries: ReturnType<typeof createQueryRecorder>[] = [];
    mocks.mockFrom.mockImplementation(() => {
      const query = createQueryRecorder(responses[index]);
      index += 1;
      queries.push(query);
      return query.builder;
    });

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    expect(result.data?.today.totalRevenue).toBe(90);
    expect(queries).toHaveLength(2);
    for (const query of queries) {
      expect(query.calls).toContainEqual(['eq', 'restaurant_id', 'tenant-1']);
    }
  });

  it('scopes apex report queries to the configured deployment bridge tenant', async () => {
    mocks.mockResolveReadTenant.mockResolvedValue({
      ok: true,
      tenantId: 'bridge-tenant',
      source: 'bridge',
    });
    const queries: ReturnType<typeof createQueryRecorder>[] = [];
    mocks.mockFrom.mockImplementation(() => {
      const query = createQueryRecorder({ data: [], error: null });
      queries.push(query);
      return query.builder;
    });

    const result = await getDailyReport();

    expect(result.success).toBe(true);
    expect(queries).toHaveLength(2);
    for (const query of queries) {
      expect(query.calls).toContainEqual(['eq', 'restaurant_id', 'bridge-tenant']);
    }
  });

  it('checks auth first and starts both order queries concurrently after auth', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T10:00:00.000Z'));
    try {
      const auth = createDeferred<{ success: boolean; session?: { role: 'admin' } }>();
      mocks.mockVerifyAdminSession.mockReturnValue(auth.promise);

      const results = [createDeferred<QueryResult>(), createDeferred<QueryResult>()];
      const queries: ReturnType<typeof createQueryRecorder>[] = [];
      mocks.mockFrom.mockImplementation(() => {
        const query = createQueryRecorder(results[queries.length].promise);
        queries.push(query);
        return query.builder;
      });

      const todayRows = [
        { id: 't1', order_status: 'delivered', payment_status: 'paid', total_amount: 100, delivery_fee: 10, created_at: '2026-12-17T09:00:00.000Z' },
      ];
      const weekRows = [
        { id: 'w1', order_status: 'delivered', payment_status: 'paid', total_amount: 200, delivery_fee: 20, created_at: '2026-12-17T09:00:00.000Z', rider_id: 'r1', rider_earning: 30, batch_id: null, distance_km: 2 },
      ];

      const reportPromise = getDailyReport();
      await flushMicrotasks();
      expect(mocks.mockFrom).not.toHaveBeenCalled();

      auth.resolve({ success: true, session: { role: 'admin' } });
      await flushUntil(
        () =>
          queries.length === 2 &&
          queries.every((query) => query.calls.some((call) => call[0] === 'then')),
      );

      // Both queries are in flight before either result resolves.
      expect(queries).toHaveLength(2);
      expect(
        queries.every((query) => query.calls.some((call) => call[0] === 'then')),
      ).toBe(true);

      results[0].resolve({ data: todayRows, error: null });
      results[1].resolve({ data: weekRows, error: null });
      const result = await reportPromise;

      expect(result.success).toBe(true);
      expect(result.data?.today).toEqual({
        totalOrders: 1,
        totalRevenue: 90,
        ordersByStatus: { delivered: 1 },
      });
      expect(result.data?.weekly.find((week) => week.date === '2026-12-17')).toEqual({
        date: '2026-12-17',
        orderCount: 1,
        revenue: 180,
        riderPayout: 30,
        netMargin: 170,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns the today error without waiting for a slow or failing week query', async () => {
    const week = createDeferred<QueryResult>();
    const queries: ReturnType<typeof createQueryRecorder>[] = [];
    mocks.mockFrom.mockImplementation(() => {
      const query = createQueryRecorder(
        queries.length === 0 ? { data: null, error: { message: 'today failed' } } : week.promise,
      );
      queries.push(query);
      return query.builder;
    });

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'today failed' });
    expect(queries).toHaveLength(2);
    week.reject(new Error('week boom'));
    await flushMicrotasks();
  });

  it('returns today query error before week query error when both fail', async () => {
    const responses: QueryResult[] = [
      { data: null, error: { message: 'today failed' } },
      { data: null, error: { message: 'week failed' } },
    ];
    let index = 0;
    const queries: ReturnType<typeof createQueryRecorder>[] = [];
    mocks.mockFrom.mockImplementation(() => {
      const query = createQueryRecorder(responses[index]);
      index += 1;
      queries.push(query);
      return query.builder;
    });

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'today failed' });
    expect(queries).toHaveLength(2);
  });

  it('returns the week query error when the today query succeeds', async () => {
    const responses: QueryResult[] = [
      { data: [], error: null },
      { data: null, error: { message: 'week failed' } },
    ];
    let index = 0;
    mocks.mockFrom.mockImplementation(() => {
      const query = createQueryRecorder(responses[index]);
      index += 1;
      return query.builder;
    });

    const result = await getDailyReport();

    expect(result).toEqual({ success: false, error: 'week failed' });
  });

  it('queries the exact today/week windows and returns the same report payload', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T10:00:00.000Z'));
    try {
      const todayRows = [
        { id: 't-delivered', order_status: 'delivered', payment_status: 'paid', total_amount: 500, delivery_fee: 50, created_at: '2026-12-17T09:00:00.000Z' },
        { id: 't-cancelled', order_status: 'cancelled', payment_status: 'paid', total_amount: 400, delivery_fee: 40, created_at: '2026-12-17T08:00:00.000Z' },
      ];
      const weekRows = [
        { id: 't-delivered', order_status: 'delivered', payment_status: 'paid', total_amount: 500, delivery_fee: 50, created_at: '2026-12-17T09:00:00.000Z', rider_id: null, rider_earning: null, batch_id: null, distance_km: null },
        { id: 't-cancelled', order_status: 'cancelled', payment_status: 'paid', total_amount: 400, delivery_fee: 40, created_at: '2026-12-17T08:00:00.000Z', rider_id: null, rider_earning: null, batch_id: null, distance_km: null },
        { id: 'w-15', order_status: 'delivered', payment_status: 'paid', total_amount: 230, delivery_fee: 30, created_at: '2026-12-15T10:00:00.000Z', rider_id: 'r1', rider_earning: 32, batch_id: null, distance_km: 3 },
        { id: 'w-outside', order_status: 'delivered', payment_status: 'paid', total_amount: 999, delivery_fee: 0, created_at: '2026-12-10T10:00:00.000Z', rider_id: 'r1', rider_earning: 50, batch_id: null, distance_km: 2 },
      ];
      const responses: QueryResult[] = [
        { data: todayRows, error: null },
        { data: weekRows, error: null },
      ];
      let index = 0;
      const queries: ReturnType<typeof createQueryRecorder>[] = [];
      mocks.mockFrom.mockImplementation(() => {
        const query = createQueryRecorder(responses[index]);
        index += 1;
        queries.push(query);
        return query.builder;
      });

      const result = await getDailyReport();

      expect(queries).toHaveLength(2);
      expect(queries[0].calls).toEqual([
        ['select', 'id, order_status, payment_status, total_amount, delivery_fee, created_at'],
        ['eq', 'restaurant_id', 'tenant-1'],
        ['gte', 'created_at', '2026-12-16T18:30:00.000Z'],
        ['is', 'deleted_at', null],
        ['order', 'created_at', { ascending: false }],
        ['then'],
      ]);
      expect(queries[1].calls).toEqual([
        ['select', 'id, order_status, payment_status, total_amount, delivery_fee, created_at, rider_id, rider_earning, batch_id, distance_km'],
        ['eq', 'restaurant_id', 'tenant-1'],
        ['gte', 'created_at', '2026-12-10T18:30:00.000Z'],
        ['is', 'deleted_at', null],
        ['order', 'created_at', { ascending: false }],
        ['then'],
      ]);

      expect(result).toEqual({
        success: true,
        data: {
          today: {
            totalOrders: 2,
            totalRevenue: 450,
            ordersByStatus: { delivered: 1, cancelled: 1 },
          },
          weekly: [
            { date: '2026-12-11', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
            { date: '2026-12-12', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
            { date: '2026-12-13', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
            { date: '2026-12-14', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
            { date: '2026-12-15', orderCount: 1, revenue: 200, riderPayout: 32, netMargin: 198 },
            { date: '2026-12-16', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
            { date: '2026-12-17', orderCount: 2, revenue: 450, riderPayout: 0, netMargin: 500 },
          ],
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
