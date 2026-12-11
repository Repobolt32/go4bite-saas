import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const FILE = '20261210000002_cancellation_policy.sql';

const sql = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');

describe('S1-05 cancellation policy migration', () => {
  it('exists and is registered in the manual apply allowlist', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(FILE);
    expect(readFileSync(join(process.cwd(), 'scripts', 'apply_migrations.mjs'), 'utf8')).toContain(
      `supabase/migrations/${FILE}`,
    );
  });

  it('stamps existing rows flat and only future rows percentage (two-subcommand default)', () => {
    // Postgres fills existing rows with the ADD-time default ('flat') and
    // applies the later SET DEFAULT ('percentage') to inserts that follow.
    expect(sql).toMatch(
      /ADD COLUMN IF NOT EXISTS cancellation_fee_type TEXT NOT NULL DEFAULT 'flat'/,
    );
    expect(sql).toMatch(/ALTER COLUMN cancellation_fee_type SET DEFAULT 'percentage'/);
    expect(sql).toMatch(/cancellation_fee_type IN \('flat', 'percentage'\)/);
  });

  it('makes the fresh-tenant fee value default to 40', () => {
    expect(sql).toMatch(/ALTER COLUMN cancellation_fee SET DEFAULT 40/);
  });

  it('adds the applied-fee audit column on orders, non-negative', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS cancellation_fee_amount NUMERIC\(10,2\)/);
    expect(sql).toMatch(/cancellation_fee_amount IS NULL OR cancellation_fee_amount >= 0/);
  });

  it('replaces auto_reject_expired_orders so auto-cancel is a full refund with no fee', () => {
    const body =
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.auto_reject_expired_orders\(\)([\s\S]*?)\$\$;/i.exec(
        sql,
      )?.[1] ?? '';
    expect(body).not.toBe('');
    expect(body).toMatch(/SECURITY\s+DEFINER/i);
    expect(body).toMatch(/SET\s+search_path\s*=\s*public/i);
    // Every auto-cancel branch records a zero fee.
    expect((body.match(/cancellation_fee_amount\s*=\s*0/gi) ?? []).length).toBe(3);
    // The stale preparing/ready branch refunds the full total — never subtract
    // the owner's flat/percentage fee (ticket 08 owns fee tiers).
    expect(body).not.toMatch(/\(SELECT\s+s\.cancellation_fee\s/i);
    expect(body).toMatch(
      /cancellation_refund_amount\s*=\s*CASE\s+WHEN\s+o\.payment_status\s*=\s*'paid'\s+THEN\s+ROUND\(\s*COALESCE\(o\.total_amount,\s*0\)::NUMERIC,\s*2\s*\)/i,
    );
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
