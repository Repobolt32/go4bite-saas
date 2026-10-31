import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const CAP_MIGRATION = '20260916000000_rider_active_cap.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('BUG-013 — atomic rider max-2-active cap', () => {
  it('cap migration exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(CAP_MIGRATION);
  });

  it('enforces the cap in a BEFORE trigger on orders (DB is the final enforcer)', () => {
    const sql = readMigration(CAP_MIGRATION);
    expect(sql).toMatch(/CREATE TRIGGER/i);
    expect(sql).toMatch(/BEFORE\s+(INSERT\s+OR\s+)?UPDATE/i);
    expect(sql).toMatch(/ON\s+public\.orders/i);
  });

  it('serializes concurrent accepts for the same rider before counting', () => {
    const sql = readMigration(CAP_MIGRATION);
    expect(sql).toMatch(/pg_advisory_xact_lock/i);
  });

  it('caps at 2 non-terminal orders with the same terminal set as the JS check', () => {
    const sql = readMigration(CAP_MIGRATION);
    expect(sql).toMatch(/>= 2/);
    expect(sql).toMatch(/delivered/);
    expect(sql).toMatch(/cancelled/);
  });
});
