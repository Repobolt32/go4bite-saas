import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const FILE = '20261210000001_cancellation_policy.sql';

const sql = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');

describe('S1-05 cancellation policy migration', () => {
  it('exists and is registered in the manual apply allowlist', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(FILE);
    expect(readFileSync(join(process.cwd(), 'scripts', 'apply_migrations.mjs'), 'utf8')).toContain(
      `supabase/migrations/${FILE}`,
    );
  });

  it('adds the fee type with a percentage default and a validity constraint', () => {
    expect(sql).toMatch(
      /ADD COLUMN IF NOT EXISTS cancellation_fee_type TEXT NOT NULL DEFAULT 'percentage'/,
    );
    expect(sql).toMatch(/cancellation_fee_type IN \('flat', 'percentage'\)/);
  });

  it('makes the fresh-tenant fee value default to 40', () => {
    expect(sql).toMatch(/ALTER COLUMN cancellation_fee SET DEFAULT 40/);
  });

  it('adds the applied-fee audit column on orders, non-negative', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS cancellation_fee_amount NUMERIC\(10,2\)/);
    expect(sql).toMatch(/cancellation_fee_amount IS NULL OR cancellation_fee_amount >= 0/);
  });

  it('is additive: no drops, truncates, or destructive rewrites', () => {
    const withoutComments = sql
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    expect(withoutComments).not.toMatch(/\bDROP\s+(TABLE|COLUMN|CONSTRAINT)\b/i);
    expect(withoutComments).not.toMatch(/\bTRUNCATE\b/i);
    expect(withoutComments).not.toMatch(/\bDELETE\s+FROM\b/i);
  });
});
