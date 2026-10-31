import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  getLicensePlanInfo: vi.fn(),
  countSelect: vi.fn(),
  countIs: vi.fn(),
  countEq: vi.fn(),
  countNeq: vi.fn(),
  countGte: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: mocks.verifyAdminSession }));
vi.mock('@/lib/license', () => ({ getLicensePlanInfo: mocks.getLicensePlanInfo }));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn(() => ({ select: mocks.countSelect })) },
}));
vi.mock('@/lib/logger', () => ({
  logger: { warn: mocks.loggerWarn, error: mocks.loggerError, info: vi.fn() },
}));

import { getMonthlyUsage } from '@/app/actions/usageActions';

const starterInfo = {
  state: 'active' as const,
  planId: 'starter',
  includedOrders: 250,
  overageRateINR: 2.5,
  priceLocked: false,
  planExpiry: '2027-03-31',
};

describe('getMonthlyUsage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyAdminSession.mockResolvedValue({ success: true });
    mocks.getLicensePlanInfo.mockResolvedValue(starterInfo);
    mocks.countSelect.mockReturnValue({ is: mocks.countIs });
    mocks.countIs.mockReturnValue({ eq: mocks.countEq });
    mocks.countEq.mockReturnValue({ neq: mocks.countNeq });
    mocks.countNeq.mockReturnValue({ neq: mocks.countNeq, gte: mocks.countGte });
    mocks.countGte.mockResolvedValue({ count: 42, error: null });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-15T10:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects when admin session missing', async () => {
    mocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    await expect(getMonthlyUsage()).resolves.toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.countGte).not.toHaveBeenCalled();
  });

  it('returns success:false when license unconfigured (UI shows nothing)', async () => {
    mocks.getLicensePlanInfo.mockResolvedValue(null);
    const res = await getMonthlyUsage();
    expect(res.success).toBe(false);
  });

  it('returns success:false when count query errors (UI shows nothing)', async () => {
    mocks.countGte.mockResolvedValue({ count: null, error: { message: 'boom' } });
    const res = await getMonthlyUsage();
    expect(res.success).toBe(false);
  });

  it('counts orders from IST billing-month start', async () => {
    const res = await getMonthlyUsage();
    expect(res.success).toBe(true);
    expect(mocks.countGte).toHaveBeenCalledWith('created_at', '2026-08-31T18:30:00.000Z');
    expect(mocks.countIs).toHaveBeenCalledWith('deleted_at', null);
    expect(mocks.countEq).toHaveBeenCalledWith('order_status', 'delivered');
    expect(mocks.countNeq).toHaveBeenCalledWith('payment_status', 'refunded');
    expect(mocks.countNeq).toHaveBeenCalledWith('payment_status', 'requires_refund');
  });

  it('under plan → no overage', async () => {
    const res = await getMonthlyUsage();
    expect(res.data).toMatchObject({
      ordersUsed: 42,
      planName: 'Starter',
      includedOrders: 250,
      unlimited: false,
      overageOrders: 0,
      overageChargeINR: 0,
      priceINR: 999,
      istDay: 15,
      istDaysInMonth: 30,
    });
  });

  it('over plan → 62 over → ₹155', async () => {
    mocks.countGte.mockResolvedValue({ count: 312, error: null });
    const res = await getMonthlyUsage();
    expect(res.data).toMatchObject({ ordersUsed: 312, overageOrders: 62, overageChargeINR: 155 });
  });

  it('statement honors the stored locked price when present (S12)', async () => {
    mocks.getLicensePlanInfo.mockResolvedValue({
      ...starterInfo,
      priceLocked: true,
      priceINR: 1499,
    });
    const res = await getMonthlyUsage();
    expect(res.success).toBe(true);
    expect(res.data?.priceINR).toBe(1499);
    expect(res.data?.priceLocked).toBe(true);
  });

  it('statement falls back to the code plan price when locked with no stored price (S12)', async () => {
    mocks.getLicensePlanInfo.mockResolvedValue({
      ...starterInfo,
      priceLocked: true,
      priceINR: null,
    });
    const res = await getMonthlyUsage();
    expect(res.data?.priceINR).toBe(999);
  });

  it('warns when the license row has no plan columns (S16 legacy)', async () => {
    mocks.getLicensePlanInfo.mockResolvedValue({
      state: 'active',
      planId: null,
      includedOrders: null,
      overageRateINR: 2.5,
      priceLocked: false,
      priceINR: null,
      planExpiry: null,
    });
    await getMonthlyUsage();
    expect(mocks.loggerWarn).toHaveBeenCalledWith(expect.stringContaining('legacy'));
  });

  it('legacy license (no plan fields) = unlimited', async () => {
    mocks.getLicensePlanInfo.mockResolvedValue({
      state: 'active',
      planId: null,
      includedOrders: null,
      overageRateINR: 2.5,
      priceLocked: false,
      planExpiry: null,
    });
    const res = await getMonthlyUsage();
    expect(res.data).toMatchObject({
      planName: 'Legacy',
      unlimited: true,
      includedOrders: null,
      overageOrders: 0,
      daysUntilExpiry: null,
    });
  });

  it('thrown errors resolve success:false instead of throwing', async () => {
    mocks.countGte.mockRejectedValue(new Error('network'));
    const res = await getMonthlyUsage();
    expect(res.success).toBe(false);
  });
});
