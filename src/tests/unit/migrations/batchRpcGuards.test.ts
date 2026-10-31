import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const GUARD_MIGRATION = '20260914000000_batch_rpc_guards.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('BUG-016/018/001.3 — batch RPC guards migration', () => {
  it('guard migration exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(GUARD_MIGRATION);
  });

  it('BUG-018: no coordinate literals in RPC bodies; reads app_settings', () => {
    const sql = readMigration(GUARD_MIGRATION);
    expect(sql).toMatch(/FROM\s+public\.app_settings/i);
    expect(sql).toMatch(/resto_lat/i);
    expect(sql).toMatch(/resto_lng/i);
    // Function bodies must not bake coordinates — strip everything before the
    // first CREATE OR REPLACE FUNCTION (the seed INSERT legitimately contains them).
    const rpcBodies = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION'));
    expect(rpcBodies).not.toMatch(/24\.797471691999753/);
    expect(rpcBodies).not.toMatch(/85\.0100327655486/);
  });

  it('BUG-016: both RPCs lock order rows with FOR UPDATE', () => {
    const sql = readMigration(GUARD_MIGRATION);
    const forUpdateCount = (sql.match(/FOR UPDATE/gi) || []).length;
    expect(forUpdateCount).toBeGreaterThanOrEqual(2);
  });

  it('BUG-001.3: join_batch gains geometry + detour guards (angular diff, near-store, detour ratio)', () => {
    const sql = readMigration(GUARD_MIGRATION);
    expect(sql).toMatch(/join_batch/);
    expect(sql).toMatch(/direction mismatch/);
    expect(sql).toMatch(/detour guard/);
    expect(sql).toMatch(/0\.3/);
    expect(sql).toMatch(/1\.4/);
  });
});
