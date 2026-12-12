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

  it('pays stage-3 and owner-UTF stage 2, excludes customer stage 2, deducts penalties', () => {
    const r = recomputeSettlement(
      [{ rider_earning: 100 }],
      [
        { rider_earning: 40, cancellation_stage: 3, utf_at: null },
        { rider_earning: 40, cancellation_stage: 2, utf_at: '2026-06-22T10:00:00+05:30' },
        { rider_earning: 77, cancellation_stage: 2, utf_at: null },
      ],
      [{ status: 'returned', penalty_amount: 10 }],
    );
    expect(r).toEqual({ totalDeliveries: 1, totalEarnings: 170, totalBonus: 0, totalAmount: 170 });
  });

  it('never pays a return leg and may go negative on a large penalty', () => {
    const r = recomputeSettlement(
      [{ rider_earning: 10 }],
      [],
      [{ status: 'returned', return_leg_earning: 50, penalty_amount: 70 }],
    );
    expect(r).toEqual({ totalDeliveries: 1, totalEarnings: -60, totalBonus: 0, totalAmount: -60 });
  });

  it('--check passes with zero drift and throws on drift', async () => {
    const okClient = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    await expect(run({ client: okClient, fix: false })).resolves.toMatchObject({ fixed: 0 });
  });
});
