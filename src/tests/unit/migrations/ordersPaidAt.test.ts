import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const FILE = '20261210000001_orders_paid_at.sql';
const sql = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
const executableSql = sql
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');

describe('S1-02 — server-written paid_at migration', () => {
  it('is applied directly after S1-01 and is restaurant-neutral', () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    const index = files.indexOf(FILE);
    expect(index).toBeGreaterThan(0);
    // S1-01 owns the migration immediately before this one; later S1
    // tickets append their own migrations after it.
    expect(files[index - 1]).toBe('20261210000000_order_graph_tenancy.sql');
    expect(executableSql).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    );
    expect(executableSql).not.toMatch(/\d{1,3}\.\d{3,}\s*,\s*\d{1,3}\.\d{3,}/);
  });

  it('adds a nullable paid_at column without destructive changes', () => {
    expect(executableSql).toMatch(
      /ALTER TABLE public\.orders\s+ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ/i
    );
    expect(executableSql).not.toMatch(/DROP TABLE/i);
    expect(executableSql).not.toMatch(/DROP COLUMN/i);
    expect(executableSql).not.toMatch(/TRUNCATE/i);
    expect(executableSql).not.toMatch(/DELETE FROM/i);
    // NOT NULL enforcement stays S6.
    expect(executableSql).not.toMatch(/SET NOT NULL/i);
  });

  it('stamps paid_at from the database clock when payment transitions to paid', () => {
    expect(executableSql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.set_order_paid_at\(\)/i
    );
    expect(executableSql).toMatch(/NEW\.payment_status = 'paid'/i);
    expect(executableSql).toMatch(/OLD\.payment_status IS DISTINCT FROM 'paid'/i);
    expect(executableSql).toMatch(/NEW\.paid_at := now\(\)/i);
    expect(executableSql).toMatch(
      /CREATE TRIGGER trg_orders_set_paid_at\s+BEFORE INSERT OR UPDATE ON public\.orders/i
    );
    expect(executableSql).toMatch(/SET search_path = public/i);
  });

  it('revokes the trigger function from client roles', () => {
    expect(executableSql).toMatch(
      /REVOKE ALL ON FUNCTION public\.set_order_paid_at\(\) FROM PUBLIC, anon, authenticated/i
    );
  });

  it('is in the migration runner allowlist', () => {
    const runner = readFileSync(join(process.cwd(), 'scripts', 'apply_migrations.mjs'), 'utf8');
    expect(runner).toContain(`supabase/migrations/${FILE}`);
  });
});
