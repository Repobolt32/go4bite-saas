import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20260926000000_lock_client_privileges.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('CS-01/CS-02 - lock client privileges on RPC + tracking views', () => {
  it('migration exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);
  });

  it('revokes auto_complete_stuck_orders from PUBLIC, anon, authenticated', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(
      /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.auto_complete_stuck_orders\(\)\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*authenticated/i
    );
  });

  it('re-grants execute to service_role only', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.auto_complete_stuck_orders\(\)\s+TO\s+service_role/i
    );
  });

  it('revokes both tracking views from PUBLIC, anon, authenticated', () => {
    const sql = readMigration(MIGRATION);
    for (const view of ['orders_broadcast', 'riders_tracking']) {
      expect(sql, `missing revoke for ${view}`).toMatch(
        new RegExp(
          `REVOKE\\s+ALL\\s+ON\\s+public\\.${view}\\s+FROM\\s+PUBLIC\\s*,\\s*anon\\s*,\\s*authenticated`,
          'i'
        )
      );
    }
  });

  it('does not revoke service_role anywhere', () => {
    const sql = readMigration(MIGRATION)
      .split('\n')
      .filter((l) => !l.trim().startsWith('--'))
      .join('\n');
    expect(sql).not.toMatch(/REVOKE[^;]*service_role/i);
  });

  it('contains only REVOKE/GRANT statements (no DDL/DML)', () => {
    const sql = readMigration(MIGRATION)
      .split('\n')
      .filter((l) => l.trim() && !l.trim().startsWith('--'))
      .join('\n');
    for (const stmt of sql.split(';')) {
      const s = stmt.trim();
      if (!s) continue;
      expect(s).toMatch(/^\s*(REVOKE|GRANT)\s+/i);
    }
  });
});
