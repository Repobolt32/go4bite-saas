import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const INTEGRITY_MIGRATION = '20260917010000_wave_g_db_integrity.sql';
const DISTANCE_MIGRATION = '20260917040000_wave_g_distance_check.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('BUG-020 — wave G db integrity migration', () => {
  it('integrity migration exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(INTEGRITY_MIGRATION);
  });

  it('nulls orphan orders.batch_id rows before adding the FK', () => {
    const sql = readMigration(INTEGRITY_MIGRATION);
    expect(sql).toMatch(/UPDATE\s+public\.orders/i);
    expect(sql).toMatch(/batch_id\s*=\s*NULL/i);
    expect(sql).toMatch(/NOT\s+EXISTS/i);
    expect(sql).toMatch(/public\.batches/i);
  });

  it('adds orders.batch_id FK as ON DELETE RESTRICT', () => {
    const sql = readMigration(INTEGRITY_MIGRATION);
    const fkMatch = sql.match(
      /ADD\s+CONSTRAINT\s+orders_batch_id_fkey[\s\S]*?REFERENCES[\s\S]*?ON\s+DELETE\s+RESTRICT/i,
    );
    expect(fkMatch).not.toBeNull();
  });

  it('recreates orders_rider_id_fkey with explicit ON DELETE RESTRICT', () => {
    const sql = readMigration(INTEGRITY_MIGRATION);
    expect(sql).toMatch(
      /DROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?orders_rider_id_fkey/i,
    );
    const fkMatch = sql.match(
      /ADD\s+CONSTRAINT\s+orders_rider_id_fkey[\s\S]*?REFERENCES[\s\S]*?ON\s+DELETE\s+RESTRICT/i,
    );
    expect(fkMatch).not.toBeNull();
  });
});

const MONEY_CHECKS: Array<[string, string]> = [
  ['orders', 'total_amount'],
  ['orders', 'delivery_fee'],
  ['orders', 'rider_earning'],
  ['orders', 'discount_amount'],
  ['orders', 'distance_km'],
  ['riders', 'total_deliveries'],
  ['riders', 'total_earnings'],
  ['riders', 'total_settled'],
  ['rider_settlements', 'total_deliveries'],
  ['rider_settlements', 'total_earnings'],
  ['rider_settlements', 'total_bonus'],
  ['rider_settlements', 'total_amount'],
];

describe('BUG-020 — CHECK constraints on all money/quantity columns', () => {
  it.each(MONEY_CHECKS)('%s.%s rejects negative values', (table, column) => {
    const sql = [
      readMigration(INTEGRITY_MIGRATION),
      readMigration(DISTANCE_MIGRATION),
    ].join('\n');
    expect(sql).toMatch(new RegExp(`ALTER\\s+TABLE\\s+public\\.${table}`, 'i'));
    expect(sql).toMatch(
      new RegExp(`CHECK\\s*\\(\\s*${column}\\s*>=\\s*0`, 'i'),
    );
  });
});
