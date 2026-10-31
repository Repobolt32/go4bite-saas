import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const REVOKE_MIGRATION = '20260913000000_revoke_anon_rpc_execute.sql';

// HUNT-011/HUNT-018: every privileged RPC created AFTER the 20260913 revoke
// loop must have a LATER re-revoke — otherwise the loop had no target and the
// default PUBLIC EXECUTE grant survives (exactly what happened to
// purge_old_rider_locations, created in 20260917020000).
const PRIVILEGED_RPCS = [
  'create_order_with_items',
  'deliver_order',
  'increment_rider_settlement',
  'join_batch',
  'join_batch_held_pair',
  'auto_reject_expired_orders',
  'purge_old_rider_locations',
];

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
}

function creationMigration(rpc: string): string | null {
  for (const file of migrationFiles()) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    if (new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${rpc}\\b`, 'i').test(sql)) {
      return file;
    }
  }
  return null;
}

function revokeMigrations(rpc: string): string[] {
  return migrationFiles().filter((file) => {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    return /REVOKE/i.test(sql) && new RegExp(`\\b${rpc}\\b`).test(sql);
  });
}

describe('HUNT-018 — privileged RPCs created after the revoke loop are re-revoked later', () => {
  it.each(PRIVILEGED_RPCS)('%s has a re-revoke dated after its creation', (rpc) => {
    const created = creationMigration(rpc);
    expect(created, `no creation migration found for ${rpc}`).not.toBeNull();
    const revokes = revokeMigrations(rpc);
    expect(revokes.length, `no revoke migration mentions ${rpc}`).toBeGreaterThan(0);
    if (created !== null && created > REVOKE_MIGRATION) {
      const later = revokes.filter((f) => f > created);
      expect(
        later,
        `${rpc} created in ${created} (after ${REVOKE_MIGRATION}) but no later re-revoke exists`
      ).not.toHaveLength(0);
    }
  });

  it('purge_old_rider_locations is revoked from PUBLIC/anon/authenticated and granted to service_role', () => {
    const latest = revokeMigrations('purge_old_rider_locations').sort().at(-1);
    expect(latest).toBeDefined();
    const sql = readFileSync(join(MIGRATIONS_DIR, latest as string), 'utf8');
    expect(sql).toMatch(/REVOKE\s+.*purge_old_rider_locations\(\)\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*authenticated/i);
    expect(sql).toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.purge_old_rider_locations\(\)\s+TO\s+service_role/i);
  });
});
