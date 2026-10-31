import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SQL = readFileSync(
  join(process.cwd(), 'supabase', 'migrations', '20260919000010_reject_offline_batch_assign.sql'),
  'utf8',
);

describe('HUNT-007 — offline-rider batch backstop migration', () => {
  it('covers both join RPC paths with a batch-assignment trigger', () => {
    expect(SQL).toMatch(/join_batch_held_pair/i);
    expect(SQL).toMatch(/CREATE TRIGGER trg_reject_offline_batch_assign/i);
    expect(SQL).toMatch(/BEFORE UPDATE OF batch_id ON public\.orders/i);
  });

  it('rejects offline (or missing) riders and leaves batch clears alone', () => {
    expect(SQL).toMatch(/is_online/i);
    expect(SQL).toMatch(/RAISE EXCEPTION.*offline/i);
    expect(SQL).toMatch(/NEW\.batch_id IS NOT NULL/);
  });

  it('pins search_path on the trigger function', () => {
    expect(SQL).toMatch(/SET\s+search_path\s*=\s*public/i);
  });
});
