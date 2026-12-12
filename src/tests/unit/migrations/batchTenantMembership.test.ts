import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20261212000001_batch_tenant_membership.sql';

function readMigration(): string {
  return readFileSync(join(MIGRATIONS_DIR, MIGRATION), 'utf8');
}

describe('S2-10 batch combine tenant/membership migration', () => {
  it('exists and replaces both combine RPCs in place (no DROP)', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);
    const sql = readMigration();
    expect((sql.match(/CREATE OR REPLACE FUNCTION/gi) || []).length).toBe(2);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.join_batch\s*\(/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.join_batch_held_pair\s*\(/i);
    expect(sql).not.toMatch(/\bDROP\s+(FUNCTION|TABLE|COLUMN)\b/i);
  });

  it('both RPCs require a restaurant and assert an ACTIVE rider membership there', () => {
    const sql = readMigration();
    expect((sql.match(/both orders must belong to a restaurant/g) || []).length).toBe(2);
    expect((sql.match(/FROM public\.rider_memberships AS m/g) || []).length).toBe(2);
    expect((sql.match(/m\.status = 'active'/g) || []).length).toBe(2);
    expect((sql.match(/is not an active member of restaurant/g) || []).length).toBe(2);
  });

  it('adds the nullable solo-ETA snapshot additively (no destructive SQL)', () => {
    const sql = readMigration();
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS solo_eta_snapshot JSONB/i);
    expect(sql).not.toMatch(/\bDROP\s+(FUNCTION|TABLE|COLUMN)\b/i);
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
  });

  it('keeps the eligible statuses, two-order cap, and delay gate as the RPC backstops', () => {
    const sql = readMigration();
    expect((sql.match(/order_status IN \('preparing', 'ready'\)/g) || []).length).toBeGreaterThanOrEqual(3);
    expect((sql.match(/batch cap/g) || []).length).toBeGreaterThanOrEqual(1);
    expect((sql.match(/exactly 2 active orders/g) || []).length).toBeGreaterThanOrEqual(1);
    expect((sql.match(/batch_delay_rule_failed/g) || []).length).toBeGreaterThanOrEqual(6);
    expect(sql).toMatch(/FOR UPDATE/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.join_batch\(/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.join_batch_held_pair\(/i);
  });
});
