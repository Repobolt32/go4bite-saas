import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const STALE_ORDERS_MIGRATION = '20260919000005_auto_cancel_stale_orders.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('GAP-7 [C7.4] — Stale orders auto-cancel sweep migration', () => {
  it('migration file exists in supabase/migrations', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(STALE_ORDERS_MIGRATION);
  });

  it('defines auto_reject_expired_orders() with SECURITY DEFINER and search_path = public', () => {
    const sql = readMigration(STALE_ORDERS_MIGRATION);
    expect(sql).toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.auto_reject_expired_orders\(\)/i);
    expect(sql).toMatch(/SECURITY\s+DEFINER/i);
    expect(sql).toMatch(/SET\s+search_path\s*=\s*public/i);
  });

  it('cancels stale preparing and ready orders when unassigned (rider_id IS NULL)', () => {
    const sql = readMigration(STALE_ORDERS_MIGRATION);
    expect(sql).toMatch(/UPDATE\s+public\.orders/i);
    expect(sql).toMatch(/order_status\s+IN\s*\(\s*'preparing'\s*,\s*'ready'\s*\)/i);
    expect(sql).toMatch(/rider_id\s+IS\s+NULL/i);
    expect(sql).toMatch(/order_status\s*=\s*'cancelled'/i);
    expect(sql).toMatch(/cancelled_by\s*=\s*'auto'/i);
  });

  it('checks prep_deadline + 15 minutes grace and created_at fallback', () => {
    const sql = readMigration(STALE_ORDERS_MIGRATION);
    expect(sql).toMatch(/prep_deadline\s+IS\s+NOT\s+NULL/i);
    expect(sql).toMatch(/INTERVAL\s+'15 minutes'/i);
    expect(sql).toMatch(/INTERVAL\s+'45 minutes'/i);
  });

  it('protects payments with requires_refund for paid orders', () => {
    const sql = readMigration(STALE_ORDERS_MIGRATION);
    expect(sql).toMatch(/WHEN\s+payment_status\s*=\s*'paid'\s+THEN\s*'requires_refund'/i);
  });
});
