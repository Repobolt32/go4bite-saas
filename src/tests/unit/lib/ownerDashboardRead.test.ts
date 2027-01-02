// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  readOwnerOrders: vi.fn(),
  readBatchRecommendations: vi.fn(),
  readLostBatchAlerts: vi.fn(),
  readPendingReturnOrderIds: vi.fn(),
  readReturnPenaltyCandidates: vi.fn(),
  readCancelledFingerprintState: vi.fn(),
}));

vi.mock('@/lib/ownerOrdersRead', () => ({
  readOwnerOrders: mocks.readOwnerOrders,
}));

vi.mock('@/lib/cancelledOrdersRead', () => ({
  readCancelledFingerprintState: mocks.readCancelledFingerprintState,
}));

vi.mock('@/lib/ownerAdvisoriesRead', () => ({
  readBatchRecommendations: mocks.readBatchRecommendations,
  readLostBatchAlerts: mocks.readLostBatchAlerts,
  readPendingReturnOrderIds: mocks.readPendingReturnOrderIds,
  readReturnPenaltyCandidates: mocks.readReturnPenaltyCandidates,
}));

import { readOwnerDashboardSnapshot } from '@/lib/ownerDashboardRead';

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
    mocks.readCancelledFingerprintState.mockResolvedValue({
      success: true,
      data: { orders: [], returns: {} },
    });
  });

  const sha = (payload: unknown) =>
    createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  it('starts all six reads synchronously in parallel with the tenant id', async () => {
    const ordersDef = deferred<{ success: boolean; data: unknown[] }>();
    const recsDef = deferred<{ success: boolean; data: unknown[] }>();
    const alertsDef = deferred<{ success: boolean; data: unknown[] }>();
    const pendingDef = deferred<{ success: boolean; data: string[] }>();
    const penaltyDef = deferred<{ success: boolean; data: unknown[] }>();
    const cancelledDef = deferred<{ success: boolean; data: unknown }>();

    mocks.readOwnerOrders.mockReturnValue(ordersDef.promise);
    mocks.readBatchRecommendations.mockReturnValue(recsDef.promise);
    mocks.readLostBatchAlerts.mockReturnValue(alertsDef.promise);
    mocks.readPendingReturnOrderIds.mockReturnValue(pendingDef.promise);
    mocks.readReturnPenaltyCandidates.mockReturnValue(penaltyDef.promise);
    mocks.readCancelledFingerprintState.mockReturnValue(cancelledDef.promise);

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
    expect(mocks.readCancelledFingerprintState).toHaveBeenCalledWith('tenant-1');

    ordersDef.resolve({ success: true, data: [{ id: 'ord-1' }] });
    recsDef.resolve({ success: true, data: [{ orderBId: 'ord-2' }] });
    alertsDef.resolve({ success: true, data: [{ orderAId: 'ord-3' }] });
    pendingDef.resolve({ success: true, data: ['ret-4'] });
    penaltyDef.resolve({ success: true, data: [{ orderId: 'ord-5' }] });
    cancelledDef.resolve({
      success: true,
      data: {
        orders: [
          {
            id: 'ord-c1',
            updated_at: '2026-12-18T09:00:00.000Z',
            payment_status: 'requires_refund',
            refund_status: 'pending',
            refunded_amount: 0,
            cancellation_refund_amount: 100,
          },
        ],
        returns: {},
      },
    });

    const res = await pending;
    expect(res).toEqual({
      success: true,
      data: {
        orders: [{ id: 'ord-1' }],
        recommendations: [{ orderBId: 'ord-2' }],
        lostBatchAlerts: [{ orderAId: 'ord-3' }],
        pendingReturnIds: ['ret-4'],
        penaltyCandidates: [{ orderId: 'ord-5' }],
        cancelledFingerprint: sha([
          [
            'ord-c1',
            '2026-12-18T09:00:00.000Z',
            'requires_refund',
            'pending',
            0,
            100,
            null,
            null,
            null,
            null,
            null,
          ],
        ]),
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
      includeCancelled: false,
    });

    expect(mocks.readOwnerOrders).not.toHaveBeenCalled();
    expect(mocks.readBatchRecommendations).not.toHaveBeenCalled();
    expect(mocks.readLostBatchAlerts).not.toHaveBeenCalled();
    expect(mocks.readPendingReturnOrderIds).not.toHaveBeenCalled();
    expect(mocks.readReturnPenaltyCandidates).not.toHaveBeenCalled();
    expect(mocks.readCancelledFingerprintState).not.toHaveBeenCalled();
    expect(res).toEqual({
      success: true,
      data: {
        orders: [],
        recommendations: [],
        lostBatchAlerts: [],
        pendingReturnIds: [],
        penaltyCandidates: [],
        cancelledFingerprint: sha([]),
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
    mocks.readCancelledFingerprintState.mockRejectedValue(new Error('cancelled down'));

    const res = await readOwnerDashboardSnapshot('tenant-1');

    expect(res.success).toBe(true);
    expect(res.data?.orders).toEqual([{ id: 'ord-1' }]);
    expect(res.data?.recommendations).toEqual([]);
    expect(res.data?.lostBatchAlerts).toEqual([]);
    expect(res.data?.pendingReturnIds).toEqual(['ret-1']);
    expect(res.data?.penaltyCandidates).toEqual([]);
    expect(res.data?.cancelledFingerprint).toBe('');
    expect(res.data?.failed).toEqual({
      recommendations: 'Recommendations unavailable',
      lostBatchAlerts: 'alerts table unavailable',
      penaltyCandidates: 'Penalty candidates unavailable',
      cancelled: 'Cancelled unavailable',
    });
  });
});
