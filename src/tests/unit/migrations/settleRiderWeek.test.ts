import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SQL = readFileSync(
  join(process.cwd(), 'supabase', 'migrations', '20260919000009_settle_rider_week.sql'),
  'utf8',
);

describe('HUNT-008 — settle_rider_week atomic settlement migration', () => {
  it('serializes concurrent settles with an advisory lock', () => {
    expect(SQL).toMatch(/pg_advisory_xact_lock/i);
  });

  it('reads the previous total FOR UPDATE and applies only the delta', () => {
    expect(SQL).toMatch(/FOR UPDATE/i);
    expect(SQL).toMatch(/v_delta/i);
  });

  it('upserts the settlement row and credits the ledger in one transaction', () => {
    expect(SQL).toMatch(/ON CONFLICT\s*\(rider_id,\s*week_start\)/i);
    expect(SQL).toMatch(/total_settled\s*=\s*COALESCE\(total_settled,\s*0\)\s*\+\s*v_delta/i);
  });

  it('keeps the search_path pin and service-role-only grants', () => {
    expect(SQL).toMatch(/SET\s+search_path\s*=\s*public/i);
    expect(SQL).toMatch(/REVOKE ALL ON FUNCTION public\.settle_rider_week/i);
    expect(SQL).toMatch(/GRANT EXECUTE ON FUNCTION public\.settle_rider_week/i);
  });
});
