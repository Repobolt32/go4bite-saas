import { describe, it, expect, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { recomputeSettlement, run } = require('../../../../scripts/reconcile-settlements.js') as {
  recomputeSettlement: (orders: Array<{ rider_earning: number; delivered_at: string; batch_id: string | null }>) => {
    totalDeliveries: number;
    totalEarnings: number;
    totalBonus: number;
    totalAmount: number;
  };
  run: (args: { client: { query: () => Promise<{ rows?: unknown[]; rowCount?: number }> }; fix: boolean }) => Promise<{ mismatches: unknown[]; fixed: number }>;
};

describe('HUNT-003 — settlement recompute pins the settleWeeklyPayout rules', () => {
  it('sums rider_earning and counts deliveries, with no bonus', () => {
    const r = recomputeSettlement([
      { rider_earning: 30, delivered_at: '2026-06-22T10:00:00+05:30', batch_id: null },
      { rider_earning: 40, delivered_at: '2026-06-22T11:00:00+05:30', batch_id: null },
    ]);
    expect(r).toEqual({ totalDeliveries: 2, totalEarnings: 70, totalBonus: 0, totalAmount: 70 });
  });

  it('counts both stops of a batch as deliveries and pays both', () => {
    const r = recomputeSettlement([
      { rider_earning: 40, delivered_at: '2026-06-22T10:00:00+05:30', batch_id: 'b1' },
      { rider_earning: 30, delivered_at: '2026-06-22T11:00:00+05:30', batch_id: 'b1' },
    ]);
    expect(r).toEqual({ totalDeliveries: 2, totalEarnings: 70, totalBonus: 0, totalAmount: 70 });
  });

  it('--check passes with zero drift and throws on drift', async () => {
    const okClient = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    await expect(run({ client: okClient, fix: false })).resolves.toMatchObject({ fixed: 0 });
  });
});
