import { describe, it, expect } from 'vitest';
import { computeSettlementEarnings } from '@/app/actions/settlementActions';

describe('computeSettlementEarnings', () => {
  it('sums delivered earnings, cancelled-after-assignment earnings and return legs', async () => {
    const total = await computeSettlementEarnings(
      [{ rider_earning: 100, distance_km: 3 }],
      [{ rider_earning: 80 }],
      [{ return_leg_earning: 20 }, { return_leg_earning: 15 }],
    );
    expect(total).toBe(215);
  });

  it('recomputes a delivered earning from distance when rider_earning is missing', async () => {
    const withDistance = await computeSettlementEarnings([{ rider_earning: null, distance_km: 3 }], [], []);
    expect(withDistance).toBeGreaterThan(0);
  });

  it('treats null earnings as zero', async () => {
    const total = await computeSettlementEarnings(
      [{ rider_earning: null, distance_km: null }],
      [{ rider_earning: null }],
      [{ return_leg_earning: null }],
    );
    expect(total).toBe(0);
  });
});
