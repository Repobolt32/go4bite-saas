import { describe, it, expect, vi, beforeEach } from 'vitest';

const dbMocks = vi.hoisted(() => ({
  select: vi.fn(),
  update: vi.fn(),
}));

const adminMocks = vi.hoisted(() => ({
  from: vi.fn(),
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: vi.fn(() => ({
    select: dbMocks.select,
    update: dbMocks.update,
  })),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: adminMocks.from },
}));

const payoutConfigMocks = vi.hoisted(() => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({ perKmRate: 12 }),
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: payoutConfigMocks.getRiderPayoutConfig,
}));

import { tenantDb } from '@/lib/tenantDb';
import { dissolveBatchOnPreDispatchCancel, readSoloEtaSnapshot } from '@/lib/batchDissolution';

const TENANT = 'tenant-A';
const BATCH = 'batch-1';
const CANCELLED = 'order-cancelled';
const SURVIVOR = 'order-survivor';

function batchAuditChain(snapshot: unknown, error: unknown = null) {
  const node: Record<string, unknown> = {
    maybeSingle: () =>
      Promise.resolve({ data: snapshot === null ? null : { solo_eta_snapshot: snapshot }, error }),
  };
  node.eq = () => node;
  node.select = () => node;
  return node;
}

describe('dissolveBatchOnPreDispatchCancel (S2-10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.select.mockReset();
    dbMocks.update.mockReset();
    adminMocks.from.mockReset();
  });

  it('restores the survivor to its own delivery fee and the stored solo ETA, then deletes the batch', async () => {
    const capturedPatches: Record<string, unknown>[] = [];

    const survivorQuery: Record<string, unknown> = {
      neq: () =>
        Promise.resolve({
          data: [{ id: SURVIVOR, order_status: 'preparing', rider_base_pay: '36', rider_earning: '36', delivery_fee: '99' }],
          error: null,
        }),
    };
    survivorQuery.eq = () => survivorQuery;
    dbMocks.select.mockReturnValue(survivorQuery);

    const updateQuery: Record<string, unknown> = {
      eq: () => updateQuery,
      neq: () => updateQuery,
      then: (resolve: (value: unknown) => void) => resolve({ error: null }),
    };
    dbMocks.update.mockImplementation((_table: string, patch: Record<string, unknown>) => {
      capturedPatches.push(patch);
      return updateQuery;
    });

    adminMocks.from.mockImplementation((table: string) => {
      if (table === 'batches') {
        const node: Record<string, unknown> = {
          select: () =>
            batchAuditChain({
              [SURVIVOR]: { duration_seconds: 480, eta_minutes: 12 },
            }),
          delete: () => ({
            eq: () => ({
              eq: () => Promise.resolve({ error: null }),
            }),
          }),
        };
        return node;
      }
      throw new Error(`unexpected table: ${table}`);
    });

    const result = await dissolveBatchOnPreDispatchCancel({
      batchId: BATCH,
      cancelledOrderId: CANCELLED,
      restaurantId: TENANT,
    });

    expect(result).toEqual({ success: true, survivorId: SURVIVOR });
    expect(tenantDb).toHaveBeenCalledWith(TENANT);
    // The cancelled row releases the batch first (FK ON DELETE RESTRICT), then
    // the survivor is restored.
    expect(capturedPatches[0]).toEqual({ batch_id: null, batch_index: null });
    expect(capturedPatches[1]).toEqual({
      batch_id: null,
      batch_index: null,
      rider_earning: 36,
      duration_seconds: 480,
      eta_minutes: 12,
    });
    // The batch delete is tenant-scoped.
    expect(adminMocks.from).toHaveBeenCalledWith('batches');
  });

  it('does not rewrite the ETA of the first stop (no snapshot entry)', async () => {
    const capturedPatches: Record<string, unknown>[] = [];

    const survivorQuery: Record<string, unknown> = {
      neq: () => Promise.resolve({ data: [{ id: SURVIVOR, order_status: 'ready', rider_base_pay: 24, rider_earning: 24, delivery_fee: 99 }], error: null }),
    };
    survivorQuery.eq = () => survivorQuery;
    dbMocks.select.mockReturnValue(survivorQuery);

    const updateQuery: Record<string, unknown> = {
      eq: () => updateQuery,
      neq: () => updateQuery,
      then: (resolve: (value: unknown) => void) => resolve({ error: null }),
    };
    dbMocks.update.mockImplementation((_table: string, patch: Record<string, unknown>) => {
      capturedPatches.push(patch);
      return updateQuery;
    });

    adminMocks.from.mockImplementation(() => ({
      select: () =>
        batchAuditChain({
          [CANCELLED]: { duration_seconds: 999, eta_minutes: 30 },
        }),
      delete: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }),
    }));

    const result = await dissolveBatchOnPreDispatchCancel({
      batchId: BATCH,
      cancelledOrderId: CANCELLED,
      restaurantId: TENANT,
    });

    expect(result.success).toBe(true);
    expect(capturedPatches[1]).toEqual({
      batch_id: null,
      batch_index: null,
      rider_earning: 24,
    });
  });

  it('falls back to tenant rider config when rider_base_pay and rider_earning are null', async () => {
    const capturedPatches: Record<string, unknown>[] = [];
    payoutConfigMocks.getRiderPayoutConfig.mockResolvedValueOnce({
      perKmRate: 15,
      returnPayEnabled: true,
      returnPayPerKm: 4,
    });

    const survivorQuery: Record<string, unknown> = {
      neq: () =>
        Promise.resolve({
          data: [{ id: SURVIVOR, order_status: 'ready', rider_base_pay: null, rider_earning: null, rider_peak_pay: 10, distance_km: 3, delivery_fee: 99 }],
          error: null,
        }),
    };
    survivorQuery.eq = () => survivorQuery;
    dbMocks.select.mockReturnValue(survivorQuery);

    const updateQuery: Record<string, unknown> = {
      eq: () => updateQuery,
      neq: () => updateQuery,
      then: (resolve: (value: unknown) => void) => resolve({ error: null }),
    };
    dbMocks.update.mockImplementation((_table: string, patch: Record<string, unknown>) => {
      capturedPatches.push(patch);
      return updateQuery;
    });

    adminMocks.from.mockImplementation(() => ({
      select: () => batchAuditChain(null),
      delete: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }),
    }));

    const result = await dissolveBatchOnPreDispatchCancel({
      batchId: BATCH,
      cancelledOrderId: CANCELLED,
      restaurantId: TENANT,
    });

    expect(result.success).toBe(true);
    expect(payoutConfigMocks.getRiderPayoutConfig).toHaveBeenCalledWith(TENANT);
    expect(capturedPatches[1]).toEqual({
      batch_id: null,
      batch_index: null,
      rider_base_pay: 45,
      rider_return_pay: 12,
      rider_earning: 67,
    });
  });

  it('restores return pay on a stop-1 survivor when return pay is enabled, preserving frozen base and peak pay', async () => {
    const capturedPatches: Record<string, unknown>[] = [];
    payoutConfigMocks.getRiderPayoutConfig.mockResolvedValueOnce({
      perKmRate: 12,
      returnPayEnabled: true,
      returnPayPerKm: 3,
    });

    const survivorQuery: Record<string, unknown> = {
      neq: () =>
        Promise.resolve({
          data: [{
            id: SURVIVOR,
            order_status: 'ready',
            rider_base_pay: 36,
            rider_return_pay: 0,
            rider_peak_pay: 15,
            rider_earning: 51,
            distance_km: 3.4,
            delivery_fee: 99,
          }],
          error: null,
        }),
    };
    survivorQuery.eq = () => survivorQuery;
    dbMocks.select.mockReturnValue(survivorQuery);

    const updateQuery: Record<string, unknown> = {
      eq: () => updateQuery,
      neq: () => updateQuery,
      then: (resolve: (value: unknown) => void) => resolve({ error: null }),
    };
    dbMocks.update.mockImplementation((_table: string, patch: Record<string, unknown>) => {
      capturedPatches.push(patch);
      return updateQuery;
    });

    adminMocks.from.mockImplementation(() => ({
      select: () => batchAuditChain(null),
      delete: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }),
    }));

    const result = await dissolveBatchOnPreDispatchCancel({
      batchId: BATCH,
      cancelledOrderId: CANCELLED,
      restaurantId: TENANT,
    });

    expect(result.success).toBe(true);
    expect(payoutConfigMocks.getRiderPayoutConfig).toHaveBeenCalledWith(TENANT);
    expect(capturedPatches[1]).toEqual({
      batch_id: null,
      batch_index: null,
      rider_base_pay: 36,
      rider_return_pay: 10,
      rider_earning: 61,
    });
  });

  it('does not invent peak pay for a null-peak survivor when peak window is currently active', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T14:30:00.000Z')); // 20:00 IST
    try {
      const capturedPatches: Record<string, unknown>[] = [];
      payoutConfigMocks.getRiderPayoutConfig.mockResolvedValueOnce({
        perKmRate: 12,
        returnPayEnabled: true,
        returnPayPerKm: 3,
        peakPayEnabled: true,
        peakPayStart: '19:00',
        peakPayEnd: '22:00',
        peakPayAmount: 30,
      });

      const survivorQuery: Record<string, unknown> = {
        neq: () =>
          Promise.resolve({
            data: [{
              id: SURVIVOR,
              order_status: 'ready',
              rider_base_pay: 36,
              rider_return_pay: 0,
              rider_peak_pay: null,
              rider_earning: 36,
              distance_km: 3.4,
              delivery_fee: 99,
            }],
            error: null,
          }),
      };
      survivorQuery.eq = () => survivorQuery;
      dbMocks.select.mockReturnValue(survivorQuery);

      const updateQuery: Record<string, unknown> = {
        eq: () => updateQuery,
        neq: () => updateQuery,
        then: (resolve: (value: unknown) => void) => resolve({ error: null }),
      };
      dbMocks.update.mockImplementation((_table: string, patch: Record<string, unknown>) => {
        capturedPatches.push(patch);
        return updateQuery;
      });

      adminMocks.from.mockImplementation(() => ({
        select: () => batchAuditChain(null),
        delete: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }),
      }));

      const result = await dissolveBatchOnPreDispatchCancel({
        batchId: BATCH,
        cancelledOrderId: CANCELLED,
        restaurantId: TENANT,
      });

      expect(result.success).toBe(true);
      expect(capturedPatches[1]).toEqual({
        batch_id: null,
        batch_index: null,
        rider_base_pay: 36,
        rider_return_pay: 10,
        rider_earning: 46,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips delivered/cancelled survivors but still clears the cancelled row and removes the batch', async () => {
    const survivorQuery: Record<string, unknown> = {
      neq: () =>
        Promise.resolve({
          data: [{ id: SURVIVOR, order_status: 'delivered', delivery_fee: 36 }],
          error: null,
        }),
    };
    survivorQuery.eq = () => survivorQuery;
    dbMocks.select.mockReturnValue(survivorQuery);

    const updateQuery: Record<string, unknown> = {
      eq: () => updateQuery,
      neq: () => updateQuery,
      then: (resolve: (value: unknown) => void) => resolve({ error: null }),
    };
    dbMocks.update.mockReturnValue(updateQuery);

    const deleteEq = vi.fn(() => ({ eq: () => Promise.resolve({ error: null }) }));
    adminMocks.from.mockImplementation(() => ({
      select: () => batchAuditChain(null),
      delete: () => ({ eq: deleteEq }),
    }));

    const result = await dissolveBatchOnPreDispatchCancel({
      batchId: BATCH,
      cancelledOrderId: CANCELLED,
      restaurantId: TENANT,
    });

    expect(result).toEqual({ success: true, survivorId: null });
    // Only the cancelled row is cleared; no survivor restore is written.
    expect(dbMocks.update).toHaveBeenCalledTimes(1);
    expect(dbMocks.update).toHaveBeenCalledWith('orders', { batch_id: null, batch_index: null });
    expect(deleteEq).toHaveBeenCalledWith('id', BATCH);
  });

  it('returns a failure (never throws) when the survivor update fails', async () => {
    const survivorQuery: Record<string, unknown> = {
      neq: () => Promise.resolve({ data: [{ id: SURVIVOR, order_status: 'ready', delivery_fee: 36 }], error: null }),
    };
    survivorQuery.eq = () => survivorQuery;
    dbMocks.select.mockReturnValue(survivorQuery);

    const okQuery: Record<string, unknown> = {
      eq: () => okQuery,
      then: (resolve: (value: unknown) => void) => resolve({ error: null }),
    };
    const failQuery: Record<string, unknown> = {
      eq: () => failQuery,
      neq: () => failQuery,
      then: (resolve: (value: unknown) => void) => resolve({ error: { message: 'row locked' } }),
    };
    dbMocks.update
      .mockReturnValueOnce(okQuery)
      .mockReturnValueOnce(failQuery);

    adminMocks.from.mockImplementation(() => ({
      select: () => batchAuditChain(null),
      delete: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }),
    }));

    const result = await dissolveBatchOnPreDispatchCancel({
      batchId: BATCH,
      cancelledOrderId: CANCELLED,
      restaurantId: TENANT,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/row locked/);
  });
});

describe('readSoloEtaSnapshot', () => {
  it('reads the later stop snapshot from the batch solo ETA map', () => {
    expect(
      readSoloEtaSnapshot(
        { b: { duration_seconds: 480.4, eta_minutes: 12 } },
        'b',
      ),
    ).toEqual({ duration_seconds: 480, eta_minutes: 12 });
  });

  it('returns null for a legacy/empty snapshot or a missing entry', () => {
    expect(readSoloEtaSnapshot(null, 'b')).toBeNull();
    expect(readSoloEtaSnapshot(['a', 'b'], 'b')).toBeNull();
    expect(readSoloEtaSnapshot({ a: { eta_minutes: 9 } }, 'b')).toBeNull();
  });
});
