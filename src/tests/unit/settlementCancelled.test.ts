import { describe, it, expect } from 'vitest';
import { computeSettlementEarnings } from '@/app/actions/settlementActions';

describe('computeSettlementEarnings', () => {
  it('sums delivered earnings, cancelled-after-assignment earnings and return legs', async () => {
    const total = await computeSettlementEarnings(
      [{ rider_earning: 100, distance_km: 3 }],
      [{ rider_earning: 80 }],
      [
        { status: 'returned', return_leg_earning: 20 },
        { status: 'returned', return_leg_earning: 15 },
      ],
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

  it('A: returns with status returned pay their leg', async () => {
    const total = await computeSettlementEarnings([], [], [{ status: 'returned', return_leg_earning: 25 }]);
    expect(total).toBe(25);
  });

  it('B: returns with status force_closed pay NOTHING', async () => {
    const total = await computeSettlementEarnings([], [], [{ status: 'force_closed', return_leg_earning: 25 }]);
    expect(total).toBe(0);
  });

  it('C: penalty_amount on a returned row is subtracted', async () => {
    const total = await computeSettlementEarnings([], [], [{ status: 'returned', return_leg_earning: 30, penalty_amount: 10 }]);
    expect(total).toBe(20);
  });

  it('D: penalty_amount on a force_closed row is subtracted', async () => {
    const total = await computeSettlementEarnings([], [], [{ status: 'force_closed', return_leg_earning: 30, penalty_amount: 10 }]);
    expect(total).toBe(-10);
  });

  it('E: outbound cancelledAfterPickup rider_earning STILL pays with force_closed returns (penalty does not zero outbound)', async () => {
    const total = await computeSettlementEarnings(
      [],
      [{ rider_earning: 80 }],
      [{ status: 'force_closed', return_leg_earning: 50, penalty_amount: 10 }],
    );
    expect(total).toBe(70);
  });

  it('F: total may go NEGATIVE when penalty exceeds earnings', async () => {
    const total = await computeSettlementEarnings(
      [{ rider_earning: 10, distance_km: 1 }],
      [],
      [{ status: 'force_closed', penalty_amount: 100 }],
    );
    expect(total).toBe(-90);
  });
});
