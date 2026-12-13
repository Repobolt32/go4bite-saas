import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20261213000003_m7_rpc_tenantization.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('S4-09 — remaining M7 RPC tenantization', () => {
  it('ships an additive, restaurant-neutral migration', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);
    const sql = readMigration(MIGRATION);
    expect(sql).not.toMatch(/DROP\s+TABLE/i);
    expect(sql).not.toMatch(/TRUNCATE/i);
    expect(sql).not.toMatch(/DROP\s+COLUMN/i);
  });

  it('scopes the rider active cap to the order restaurant', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.enforce_rider_active_cap\(\)/i);
    expect(sql).toMatch(/restaurant_id IS NOT DISTINCT FROM NEW\.restaurant_id/i);
    expect(sql).toMatch(/SET search_path = public/i);
  });

  it('auto-complete takes an explicit tenant and drops the zero-arity overload', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.auto_complete_stuck_orders\(p_restaurant_id UUID\)/i,
    );
    expect(sql).toMatch(/p_restaurant_id IS NULL/i);
    expect(sql).toMatch(/WHERE restaurant_id = p_restaurant_id/i);
    expect(sql).toMatch(/DROP FUNCTION IF EXISTS public\.auto_complete_stuck_orders\(\)/i);
  });

  it('stale-return force-close takes an explicit tenant and drops the tenant-less overload', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.force_close_stale_returns\(\s*p_restaurant_id UUID,\s*p_timeout_minutes INTEGER DEFAULT 20\s*\)/i,
    );
    expect(sql).toMatch(/WHERE restaurant_id = p_restaurant_id/i);
    expect(sql).toMatch(
      /DROP FUNCTION IF EXISTS public\.force_close_stale_returns\(INTEGER\)/i,
    );
  });

  it('classifies increment_rider_settlement as legacy-only until M10', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(
      /COMMENT ON FUNCTION public\.increment_rider_settlement\(UUID, NUMERIC\)/i,
    );
    expect(sql).toMatch(/LEGACY-ONLY/i);
  });

  it('re-registers the pg_cron sweep to loop active tenants', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/cron\.unschedule\('complete-stuck-orders'\)/i);
    expect(sql).toMatch(/cron\.schedule\(\s*'complete-stuck-orders'/i);
    expect(sql).toMatch(
      /FOR r IN SELECT id FROM public\.restaurants WHERE status = 'active' LOOP\s+PERFORM public\.auto_complete_stuck_orders\(r\.id\)/i,
    );
  });
});
