import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const RETENTION_MIGRATION = '20260917020000_wave_g_retention.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('BUG-022 — wave G rider_locations retention migration', () => {
  it('retention migration exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(RETENTION_MIGRATION);
  });

  it('defines purge_old_rider_locations() deleting rows older than 30 days', () => {
    const sql = readMigration(RETENTION_MIGRATION);
    expect(sql).toMatch(
      /CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.purge_old_rider_locations/i,
    );
    expect(sql).toMatch(/DELETE\s+FROM\s+public\.rider_locations/i);
    expect(sql).toMatch(/interval\s+'30 days'/i);
  });

  it('schedules the purge daily via pg_cron', () => {
    const sql = readMigration(RETENTION_MIGRATION);
    expect(sql).toMatch(/cron\.schedule/i);
    expect(sql).toMatch(/purge-old-rider-locations/i);
    expect(sql).toMatch(/SELECT\s+public\.purge_old_rider_locations\(\)/i);
    // daily cadence: cron fields must include a day-of-month / month / dow of '*'
    expect(sql).toMatch(/\d{1,2}\s+\d{1,2}\s+\*\s+\*\s+\*/);
  });
});
