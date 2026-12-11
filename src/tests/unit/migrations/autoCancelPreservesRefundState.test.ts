import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20261211000002_auto_cancel_preserve_refund_state.sql';

function readMigration(): string {
  return readFileSync(join(MIGRATIONS_DIR, MIGRATION), 'utf8');
}

describe('S1 review #3 — auto-cancel never overwrites refund state', () => {
  it('migration file exists in supabase/migrations', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);
  });

  it('replaces auto_reject_expired_orders() with SECURITY DEFINER and search_path = public', () => {
    const sql = readMigration();
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.auto_reject_expired_orders\(\)/i);
    expect(sql).toMatch(/SECURITY\s+DEFINER/i);
    expect(sql).toMatch(/SET\s+search_path\s*=\s*public/i);
  });

  it('preserves an in-flight or completed refund instead of resetting it to failed', () => {
    const sql = readMigration();
    expect(sql).toMatch(
      /WHEN\s+o\.payment_status\s+IN\s*\(\s*'requires_refund'\s*,\s*'refund_processing'\s*\)\s+THEN\s+o\.payment_status/i,
    );
    expect(sql).toMatch(/WHEN\s+o\.payment_status\s*=\s*'refunded'\s+THEN\s+'refunded'/i);
  });

  it('only flags paid orders as requiring a refund, and keeps the stored entitlement otherwise', () => {
    const sql = readMigration();
    expect(sql).toMatch(/WHEN\s+o\.payment_status\s*=\s*'paid'\s+THEN\s+'requires_refund'/i);
    expect(sql).toMatch(
      /cancellation_refund_amount\s*=\s*CASE[\s\S]*?WHEN\s+o\.payment_status\s*=\s*'paid'\s+THEN\s+ROUND\s*\(\s*COALESCE\s*\(\s*o\.total_amount\s*,\s*0\s*\)::NUMERIC\s*,\s*2\s*\)[\s\S]*?ELSE\s+o\.cancellation_refund_amount/i,
    );
  });

  it('keeps the S1-08 bell anchor and the fixed cleanup window', () => {
    const sql = readMigration();
    expect(sql).toMatch(/COALESCE\s*\(\s*o\.paid_at\s*,\s*o\.created_at\s*\)/i);
    expect(sql).toMatch(/INTERVAL\s+'5 minutes 30 seconds'/i);
    expect(sql).toMatch(/created_at\s*<\s*\(now\(\)\s*-\s*INTERVAL\s+'5 minutes'\)/i);
  });
});
