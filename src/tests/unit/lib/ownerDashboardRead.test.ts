// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  readOwnerOrders: vi.fn(),
  readBatchRecommendations: vi.fn(),
  readLostBatchAlerts: vi.fn(),
  readPendingReturnOrderIds: vi.fn(),
  readReturnPenaltyCandidates: vi.fn(),
  computeMonthlyUsage: vi.fn(),
}));

vi.mock('@/lib/ownerOrdersRead', () => ({
  readOwnerOrders: mocks.readOwnerOrders,
}));

vi.mock('@/lib/ownerAdvisoriesRead', () => ({
  readBatchRecommendations: mocks.readBatchRecommendations,
  readLostBatchAlerts: mocks.readLostBatchAlerts,
  readPendingReturnOrderIds: mocks.readPendingReturnOrderIds,
  readReturnPenaltyCandidates: mocks.readReturnPenaltyCandidates,
}));

vi.mock('@/lib/monthlyUsage', () => ({
  computeMonthlyUsage: mocks.computeMonthlyUsage,
}));

import { readOwnerDashboardSnapshot } from '@/lib/ownerDashboardRead';

const USAGE = {
  ordersUsed: 12,
  planId: 'starter',
  planName: 'Starter',
  priceINR: 999,
  includedOrders: 250,
  unlimited: false,
  overageOrders: 0,
  overageChargeINR: 0,
  priceLocked: false,
  planExpiry: '2027-03-31',
  licenseState: 'active',
  daysUntilExpiry: 20,
  istDay: 18,
  istDaysInMonth: 31,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('readOwnerDashboardSnapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readOwnerOrders.mockResolvedValue({ success: true, data: [{ id: 'ord-1' }] });
    mocks.readBatchRecommendations.mockResolvedValue({ success: true, data: [] });
    mocks.readLostBatchAlerts.mockResolvedValue({ success: true, data: [] });
    mocks.readPendingReturnOrderIds.mockResolvedValue({ success: true, data: ['ret-1'] });
    mocks.readReturnPenaltyCandidates.mockResolvedValue({ success: true, data: [] });
    mocks.computeMonthlyUsage.mockResolvedValue({ success: true, data: USAGE });
  });

  it('starts all six reads synchronously in parallel with the tenant id', async () => {
    const ordersDef = deferred<{ success: boolean; data: unknown[] }>();
    const recsDef = deferred<{ success: boolean; data: unknown[] }>();
    const alertsDef = deferred<{ success: boolean; data: unknown[] }>();
    const pendingDef = deferred<{ success: boolean; data: string[] }>();
    const penaltyDef = deferred<{ success: boolean; data: unknown[] }>();
    const usageDef = deferred<{ success: boolean; data: unknown }>();

    mocks.readOwnerOrders.mockReturnValue(ordersDef.promise);
    mocks.readBatchRecommendations.mockReturnValue(recsDef.promise);
    mocks.readLostBatchAlerts.mockReturnValue(alertsDef.promise);
    mocks.readPendingReturnOrderIds.mockReturnValue(pendingDef.promise);
    mocks.readReturnPenaltyCandidates.mockReturnValue(penaltyDef.promise);
    mocks.computeMonthlyUsage.mockReturnValue(usageDef.promise);

    const pending = readOwnerDashboardSnapshot('tenant-1', {
      query: 'Riya',
      updatedSince: '2026-12-18T10:00:00.000Z',
    });

    // All readers are invoked before any resolves.
    expect(mocks.readOwnerOrders).toHaveBeenCalledWith('tenant-1', {
      query: 'Riya',
      updatedSince: '2026-12-18T10:00:00.000Z',
    });
    expect(mocks.readBatchRecommendations).toHaveBeenCalledWith('tenant-1');
    expect(mocks.readLostBatchAlerts).toHaveBeenCalledWith('tenant-1');
    expect(mocks.readPendingReturnOrderIds).toHaveBeenCalledWith('tenant-1');
    expect(mocks.readReturnPenaltyCandidates).toHaveBeenCalledWith('tenant-1');
    expect(mocks.computeMonthlyUsage).toHaveBeenCalledWith('tenant-1');

    ordersDef.resolve({ success: true, data: [{ id: 'ord-1' }] });
    recsDef.resolve({ success: true, data: [{ orderBId: 'ord-2' }] });
    alertsDef.resolve({ success: true, data: [{ orderAId: 'ord-3' }] });
    pendingDef.resolve({ success: true, data: ['ret-4'] });
    penaltyDef.resolve({ success: true, data: [{ orderId: 'ord-5' }] });
    usageDef.resolve({ success: true, data: USAGE });

    const res = await pending;
    expect(res).toEqual({
      success: true,
      data: {
        orders: [{ id: 'ord-1' }],
        recommendations: [{ orderBId: 'ord-2' }],
        lostBatchAlerts: [{ orderAId: 'ord-3' }],
        pendingReturnIds: ['ret-4'],
        penaltyCandidates: [{ orderId: 'ord-5' }],
        usage: USAGE,
      },
    });
  });

  it('skips disabled sections and leaves their values empty', async () => {
    const res = await readOwnerDashboardSnapshot(null, {
      includeOrders: false,
      includeRecommendations: false,
      includeLostBatchAlerts: false,
      includePendingReturns: false,
      includePenaltyCandidates: false,
      includeUsage: false,
    });

    expect(mocks.readOwnerOrders).not.toHaveBeenCalled();
    expect(mocks.readBatchRecommendations).not.toHaveBeenCalled();
    expect(mocks.readLostBatchAlerts).not.toHaveBeenCalled();
    expect(mocks.readPendingReturnOrderIds).not.toHaveBeenCalled();
    expect(mocks.readReturnPenaltyCandidates).not.toHaveBeenCalled();
    expect(mocks.computeMonthlyUsage).not.toHaveBeenCalled();
    expect(res).toEqual({
      success: true,
      data: {
        orders: [],
        recommendations: [],
        lostBatchAlerts: [],
        pendingReturnIds: [],
        penaltyCandidates: [],
        usage: null,
      },
    });
  });

  it('isolates rejected and failed section results without failing healthy sections', async () => {
    mocks.readOwnerOrders.mockResolvedValue({ success: true, data: [{ id: 'ord-1' }] });
    mocks.readBatchRecommendations.mockRejectedValue(new Error('matrix down'));
    mocks.readLostBatchAlerts.mockResolvedValue({
      success: false,
      error: 'alerts table unavailable',
    });
    mocks.readPendingReturnOrderIds.mockResolvedValue({ success: true, data: ['ret-1'] });
    mocks.readReturnPenaltyCandidates.mockRejectedValue(new Error('penalty timeout'));
    mocks.computeMonthlyUsage.mockResolvedValue({ success: false, error: 'Usage unavailable' });

    const res = await readOwnerDashboardSnapshot('tenant-1');

    expect(res.success).toBe(true);
    expect(res.data?.orders).toEqual([{ id: 'ord-1' }]);
    expect(res.data?.recommendations).toEqual([]);
    expect(res.data?.lostBatchAlerts).toEqual([]);
    expect(res.data?.pendingReturnIds).toEqual(['ret-1']);
    expect(res.data?.penaltyCandidates).toEqual([]);
    expect(res.data?.usage).toBeNull();
    expect(res.data?.failed).toEqual({
      recommendations: 'Recommendations unavailable',
      lostBatchAlerts: 'alerts table unavailable',
      penaltyCandidates: 'Penalty candidates unavailable',
      usage: 'Usage unavailable',
    });
  });

  it('fails usage when the usage section is silently missing', async () => {
    mocks.readPendingReturnOrderIds.mockResolvedValue({ success: true, data: [] });
    mocks.computeMonthlyUsage.mockResolvedValue({ success: true, data: undefined });

    const res = await readOwnerDashboardSnapshot('tenant-1', {
      includeOrders: false,
      includeRecommendations: false,
      includeLostBatchAlerts: false,
      includePendingReturns: false,
      includePenaltyCandidates: false,
    });

    expect(res.success).toBe(true);
    expect(res.data?.usage).toBeNull();
    expect(res.data?.failed).toBeUndefined();
  });
});
