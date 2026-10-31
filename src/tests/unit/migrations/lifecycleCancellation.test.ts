import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sql = readFileSync(resolve('supabase/migrations/20261018000100_lifecycle_cancellation.sql'), 'utf8');

describe('lifecycle_cancellation migration', () => {
  it('adds audit columns', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS cancellation_stage SMALLINT/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS cancellation_refund_amount NUMERIC\(10,2\)/);
  });
  it('blocks cancelled -> delivered with a trigger', () => {
    expect(sql).toMatch(/trg_block_deliver_cancelled/);
    expect(sql).toMatch(/BEFORE UPDATE/);
    expect(sql).toMatch(/RAISE EXCEPTION/);
  });
});
