import { describe, it, expect } from 'vitest';
import { computeSettlementEarnings } from '@/app/actions/settlementActions';

describe('computeSettlementEarnings', () => {
  it('pays delivered and stage-3 cancellations only', async () => {
    const total = await computeSettlementEarnings(
      [{ rider_earning: 100, distance_km: 3 }],
      [
        { rider_earning: 80, cancellation_stage: 3 },
        { rider_earning: 50, cancellation_stage: 2, utf_at: null },
      ],
      [],
    );
    // The customer stage-2 cancel (50) is not payable; only delivered + stage 3.
    expect(total).toBe(180);
  });

  it('pays the frozen earning for an audited stage-2 owner cancellation', async () => {
    const total = await computeSettlementEarnings(
      [],
      [{ rider_earning: 65, cancellation_stage: 2, utf_at: '2026-12-12T03:00:00.000Z' }],
      [],
    );
    expect(total).toBe(65);
  });

  it('never pays a customer stage-0/1/2 cancellation', async () => {
    const total = await computeSettlementEarnings(
      [],
      [
        { rider_earning: 10, cancellation_stage: 0 },
        { rider_earning: 20, cancellation_stage: 1 },
        { rider_earning: 30, cancellation_stage: 2, utf_at: null },
      ],
      [],
    );
    expect(total).toBe(0);
  });

  it('recomputes a delivered earning from distance when rider_earning is missing', async () => {
    const withDistance = await computeSettlementEarnings([{ rider_earning: null, distance_km: 3 }], [], []);
    expect(withDistance).toBeGreaterThan(0);
  });

  it('never pays a return leg, in any status', async () => {
    const total = await computeSettlementEarnings(
      [],
      [],
      [
        { status: 'returned', penalty_amount: 0 },
        { status: 'force_closed', penalty_amount: 0 },
      ],
    );
    expect(total).toBe(0);
  });

  it('deducts penalties from a payable week', async () => {
    const total = await computeSettlementEarnings(
      [{ rider_earning: 100, distance_km: 2 }],
      [],
      [{ status: 'returned', penalty_amount: 30 }],
    );
    expect(total).toBe(70);
  });

  it('deducts force-closed penalties too', async () => {
    const total = await computeSettlementEarnings(
      [],
      [{ rider_earning: 80, cancellation_stage: 3 }],
      [{ status: 'force_closed', penalty_amount: 10 }],
    );
    expect(total).toBe(70);
  });

  it('allows a negative total when penalties exceed earnings', async () => {
    const total = await computeSettlementEarnings(
      [{ rider_earning: 10, distance_km: 1 }],
      [],
      [{ status: 'force_closed', penalty_amount: 100 }],
    );
    expect(total).toBe(-90);
  });

  it('treats null earnings as zero', async () => {
    const total = await computeSettlementEarnings(
      [{ rider_earning: null, distance_km: null }],
      [{ rider_earning: null, cancellation_stage: 3 }],
      [],
    );
    expect(total).toBe(0);
  });
});
