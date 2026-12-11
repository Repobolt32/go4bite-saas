import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20261211000001_auto_cancel_bell_anchor.sql';

function readMigration(): string {
  return readFileSync(join(MIGRATIONS_DIR, MIGRATION), 'utf8');
}

describe('S1-08 — auto-cancel anchors on the owner bell', () => {
  it('migration file exists in supabase/migrations', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);
  });

  it('defines auto_reject_expired_orders() with SECURITY DEFINER and search_path = public', () => {
    const sql = readMigration();
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.auto_reject_expired_orders\(\)/i);
    expect(sql).toMatch(/SECURITY\s+DEFINER/i);
    expect(sql).toMatch(/SET\s+search_path\s*=\s*public/i);
  });

  it('anchors unaccepted confirmed orders on COALESCE(paid_at, created_at) + 30s + 5m', () => {
    const sql = readMigration();
    expect(sql).toMatch(/COALESCE\s*\(\s*o\.paid_at\s*,\s*o\.created_at\s*\)/i);
    expect(sql).toMatch(/INTERVAL\s+'5 minutes 30 seconds'/i);
    expect(sql).toMatch(/order_status\s*=\s*'confirmed'/i);
  });

  it('never cancels an accepted order through the bell path', () => {
    const sql = readMigration();
    const confirmedBranch = /-- 1\. Unaccepted confirmed orders[\s\S]*?UPDATE[\s\S]*?;/i.exec(sql)?.[0] ?? '';
    expect(confirmedBranch).toMatch(/accepted_at\s+IS\s+NULL/i);
  });

  it('records stage 0, a zero fee, and the full total as the refund', () => {
    const sql = readMigration();
    expect(sql).toMatch(/cancellation_stage\s*=\s*0/i);
    expect(sql).toMatch(/cancellation_fee_amount\s*=\s*0/i);
    expect(sql).toMatch(
      /WHEN\s+o\.payment_status\s*=\s*'paid'\s+THEN\s+ROUND\s*\(\s*COALESCE\s*\(\s*o\.total_amount\s*,\s*0\s*\)::NUMERIC\s*,\s*2\s*\)/i,
    );
    expect(sql).toMatch(/requires_refund/i);
  });

  it('cleans abandoned unpaid online created orders at a fixed five minutes', () => {
    const sql = readMigration();
    expect(sql).toMatch(/payment_method\s*=\s*'online'/i);
    expect(sql).toMatch(/created_at\s*<\s*\(now\(\)\s*-\s*INTERVAL\s+'5 minutes'\)/i);
  });

  it('stops reading auto_reject_minutes at runtime', () => {
    const executableSql = readMigration()
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    expect(executableSql).not.toMatch(/auto_reject_minutes/i);
  });

  it('keeps the prep-deadline rule for stale accepted unassigned orders, with no fee', () => {
    const sql = readMigration();
    expect(sql).toMatch(/order_status\s+IN\s*\(\s*'preparing'\s*,\s*'ready'\s*\)/i);
    expect(sql).toMatch(/rider_id\s+IS\s+NULL/i);
    expect(sql).toMatch(/INTERVAL\s+'15 minutes'/i);
    expect(sql).toMatch(/INTERVAL\s+'45 minutes'/i);
    expect(sql).toMatch(/cancellation_fee_amount\s*=\s*0/i);
  });
});
