import { describe, it, expect, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { RECONCILIATION_SQL, BACKFILL_SQL, run } = require('../../../../scripts/reconcile-rider-ledgers.js') as {
  RECONCILIATION_SQL: string;
  BACKFILL_SQL: string;
  run: (args: { client: { query: (sql: string) => Promise<{ rows?: unknown[]; rowCount?: number }> }; fix: boolean }) => Promise<{ mismatches: unknown[]; fixed: number }>;
};

describe('HUNT-002 — rider ledger reconciliation', () => {
  it('reconciliation query compares total_settled against ledger row sums', () => {
    expect(RECONCILIATION_SQL).toMatch(/HAVING\s+r\.total_settled\s*<>\s*COALESCE\(SUM\(s\.total_amount\),\s*0\)/i);
    expect(RECONCILIATION_SQL).toMatch(/LEFT JOIN rider_settlements/i);
  });

  it('backfill sets total_settled to ledger sums, scoped to mismatched rows only', () => {
    expect(BACKFILL_SQL).toMatch(/UPDATE\s+riders/i);
    expect(BACKFILL_SQL).toMatch(/SET\s+total_settled\s*=\s*t\.ledger_sum/i);
    expect(BACKFILL_SQL).toMatch(/HAVING\s+r2\.total_settled\s*<>/i);
  });

  it('--check passes with zero drift', async () => {
    const client = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const result = await run({ client, fix: false });
    expect(result.mismatches).toHaveLength(0);
  });

  it('--check throws on drift; --fix backfills then converges', async () => {
    const drift = [{ id: 'r1', name: 'R', total_settled: '0.00', ledger_sum: '149.00' }];
    const checkClient = { query: vi.fn().mockResolvedValue({ rows: drift }) };
    await expect(run({ client: checkClient, fix: false })).rejects.toThrow(/drift detected/);

    const fixClient = {
      query: vi
        .fn()
        .mockResolvedValueOnce({ rows: drift })
        .mockResolvedValueOnce({ rowCount: 1 })
        .mockResolvedValueOnce({ rows: [] }),
    };
    const result = await run({ client: fixClient, fix: true });
    expect(result.fixed).toBe(1);
    expect(fixClient.query).toHaveBeenCalledTimes(3);
  });
});
