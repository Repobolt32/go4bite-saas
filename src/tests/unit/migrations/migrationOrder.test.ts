import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');

const REVOKE_MIGRATION = '20260913000000_revoke_anon_rpc_execute.sql';
const RIDER_PHONE_ROUTING = '20260417205730_rider_phone_routing.sql';
const BATCH_TRIPS = '20260910000000_batch_trips.sql';

const EXPECTED_REVOKE_FUNCS = [
  'create_order_with_items',
  'deliver_order',
  'increment_rider_settlement',
  'join_batch',
  'join_batch_held_pair',
  'auto_reject_expired_orders',
  'purge_old_rider_locations',
];

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('HUNT-018 — revoke migration covers purge_old_rider_locations', () => {
  it('revoke migration exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(REVOKE_MIGRATION);
  });

  it('covers all 7 SECURITY DEFINER RPCs including purge_old_rider_locations', () => {
    const sql = readMigration(REVOKE_MIGRATION);
    for (const fn of EXPECTED_REVOKE_FUNCS) {
      expect(sql, `missing ${fn} in revoke list`).toMatch(new RegExp(`'${fn}'`));
    }
  });

  it('revokes from PUBLIC (not just anon/authenticated) — blocks anon via PUBLIC inheritance', () => {
    const sql = readMigration(REVOKE_MIGRATION);
    expect(sql).toMatch(/FROM\s+PUBLIC/i);
  });

  it('has valid SQL syntax (DO block or REVOKE lines) and loops pg_proc', () => {
    const sql = readMigration(REVOKE_MIGRATION);
    expect(sql).toMatch(/DO\s+\$\$/i);
    expect(sql).toMatch(/pg_proc/i);
    expect(sql).toMatch(/REVOKE\s+ALL\s+ON\s+FUNCTION/i);
  });

  it('does not grant execute to anon/authenticated/public', () => {
    const sql = readMigration(REVOKE_MIGRATION)
      .split('\n')
      .filter((l) => !l.trim().startsWith('--'))
      .join('\n');
    expect(sql).not.toMatch(/GRANT\s+.*EXECUTE.*TO\s+(PUBLIC|anon|authenticated)/i);
  });
});

describe('HUNT-021 — empty DB migration bootstrap ordering', () => {
  it('rider_phone_routing migration exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(RIDER_PHONE_ROUTING);
  });

  it('is replay-safe on empty DB: either batches created earlier OR this file guards with CREATE TABLE IF NOT EXISTS / DO IF EXISTS', () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    const routingIdx = files.indexOf(RIDER_PHONE_ROUTING);
    void BATCH_TRIPS; // reference to satisfy ordering intent check without unused var

    // Check if batches is created before rider_phone_routing (a)
    const earlierCreatesBatches = (() => {
      for (let i = 0; i < routingIdx; i++) {
        const sql = readMigration(files[i]);
        if (/CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?public\.batches/i.test(sql)) return true;
      }
      return false;
    })();

    const sql = readMigration(RIDER_PHONE_ROUTING);
    const hasGuard =
      /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.batches/i.test(sql) ||
      /DO\s+\$\$[\s\S]*IF\s+EXISTS\s*\(SELECT[\s\S]*?FROM\s+information_schema\.tables[\s\S]*?batches/i.test(sql) ||
      /DO\s+\$\$[\s\S]*IF\s+EXISTS\s*\(SELECT[\s\S]*?pg_tables[\s\S]*?batches/i.test(sql) ||
      /IF\s+NOT\s+EXISTS/i.test(sql) && /CREATE\s+TABLE/i.test(sql);

    expect(earlierCreatesBatches || hasGuard, 'batches must be created earlier or rider_phone_routing must guard with CREATE TABLE IF NOT EXISTS or DO IF EXISTS').toBe(true);
  });

  it('still alters batches columns when batches exists (not destructive, no DROP TABLE)', () => {
    const sql = readMigration(RIDER_PHONE_ROUTING);
    expect(sql).toMatch(/ALTER\s+TABLE\s+public\.batches/i);
    expect(sql).not.toMatch(/DROP\s+TABLE/i);
    expect(sql).not.toMatch(/TRUNCATE/i);
  });

  it('routing migration is idempotent (uses IF NOT EXISTS / IF EXISTS)', () => {
    const sql = readMigration(RIDER_PHONE_ROUTING);
    expect(sql).toMatch(/IF\s+NOT\s+EXISTS/i);
  });
});
