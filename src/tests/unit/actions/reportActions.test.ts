import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockGte: vi.fn(),
  mockIs: vi.fn(),
  mockOrder: vi.fn(),
  mockFrom: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

import { getDailyReport } from '@/app/actions/reportActions';describe('reportActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

    const chain = {
      select: mocks.mockSelect,
      gte: mocks.mockGte,
      is: mocks.mockIs,
      order: mocks.mockOrder,
    };

    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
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
});
