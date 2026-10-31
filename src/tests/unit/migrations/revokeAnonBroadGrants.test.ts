import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20260919000004_revoke_anon_broad_grants.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('BUG-039 follow-up — revoke residual anon read paths', () => {
  it('migration file exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);
  });

  it('revokes anon SELECT on orders_broadcast and riders_tracking', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/REVOKE\s+SELECT\s+ON\s+public\.orders_broadcast\s+FROM\s+anon/i);
    expect(sql).toMatch(/REVOKE\s+SELECT\s+ON\s+public\.riders_tracking\s+FROM\s+anon/i);
  });

  it('revokes anon and authenticated grants on the PII/operational base tables', () => {
    const sql = readMigration(MIGRATION);
    for (const table of ['orders', 'riders', 'rider_locations', 'batches']) {
      expect(sql).toMatch(
        new RegExp(`REVOKE\\s+ALL\\s+ON\\s+public\\.${table}\\s+FROM\\s+anon\\s*,\\s*authenticated`, 'i'),
      );
    }
  });

  it('never revokes from service_role', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).not.toMatch(/REVOKE[^;]*FROM[^;]*service_role/i);
  });

  it('re-asserts service_role grants on the base tables', () => {
    const sql = readMigration(MIGRATION);
    for (const table of ['orders', 'riders', 'rider_locations', 'batches']) {
      expect(sql).toMatch(new RegExp(`GRANT\\s+ALL\\s+ON\\s+public\\.${table}\\s+TO\\s+service_role`, 'i'));
    }
  });
});
