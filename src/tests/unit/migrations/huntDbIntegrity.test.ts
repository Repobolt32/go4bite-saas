import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const HUNT_MIGRATION = '20260917050000_hunt_integrity_and_concurrency.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('HUNT-M03, M04, M11, M12 — DB integrity and concurrency migration', () => {
  it('hunt migration exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(HUNT_MIGRATION);
  });

  it('HUNT-M03: pins search_path on enforce_rider_active_cap', () => {
    const sql = readMigration(HUNT_MIGRATION);
    expect(sql).toMatch(/ALTER\s+FUNCTION\s+public\.enforce_rider_active_cap[\s\S]*?SET\s+search_path\s*=\s*public/i);
  });

  it('HUNT-M04: locks orders in canonical ordered sequence to prevent deadlocks', () => {
    const sql = readMigration(HUNT_MIGRATION);
    expect(sql).toMatch(/p_order_a_id\s*<\s*p_order_b_id/i);
  });

  it('HUNT-M11: sets batches.rider_id FK to ON DELETE RESTRICT', () => {
    const sql = readMigration(HUNT_MIGRATION);
    expect(sql).toMatch(/ADD\s+CONSTRAINT\s+batches_rider_id_fkey[\s\S]*?REFERENCES\s+public\.riders\(id\)[\s\S]*?ON\s+DELETE\s+RESTRICT/i);
  });

  it('HUNT-M12: changes rider_settlements.rider_id FK to ON DELETE RESTRICT', () => {
    const sql = readMigration(HUNT_MIGRATION);
    expect(sql).toMatch(/DROP\s+CONSTRAINT\s+IF\s+EXISTS\s+rider_settlements_rider_id_fkey/i);
    expect(sql).toMatch(/ADD\s+CONSTRAINT\s+rider_settlements_rider_id_fkey[\s\S]*?REFERENCES\s+public\.riders\(id\)[\s\S]*?ON\s+DELETE\s+RESTRICT/i);
  });
});
