import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20260920000001_rider_offer_rejections.sql';

function readMigration(): string {
  return readFileSync(join(MIGRATIONS_DIR, MIGRATION), 'utf8');
}

describe('Gap 2 — rider_offer_rejections migration', () => {
  it('migration file exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);
  });

  it('creates table rider_offer_rejections', () => {
    const sql = readMigration();
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.rider_offer_rejections/i);
  });

  it('has composite primary key (rider_id, order_id)', () => {
    const sql = readMigration();
    expect(sql).toMatch(/PRIMARY KEY\s*\(\s*rider_id\s*,\s*order_id\s*\)/i);
  });

  it('references riders and orders', () => {
    const sql = readMigration();
    expect(sql).toMatch(/REFERENCES public\.riders\(id\)/i);
    expect(sql).toMatch(/REFERENCES public\.orders\(id\)/i);
  });

  it('enables RLS', () => {
    const sql = readMigration();
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
  });

  it('revokes from anon and authenticated (deny-all)', () => {
    const sql = readMigration();
    expect(sql).toMatch(/REVOKE ALL ON public\.rider_offer_rejections FROM anon/i);
    expect(sql).toMatch(/authenticated/i);
  });

  it('creates index on rejected_at', () => {
    const sql = readMigration();
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS idx_rider_offer_rejections_rejected_at/i);
    expect(sql).toMatch(/rejected_at/i);
  });

  it('has ON DELETE CASCADE', () => {
    const sql = readMigration();
    expect(sql).toMatch(/ON DELETE CASCADE/i);
  });
});
