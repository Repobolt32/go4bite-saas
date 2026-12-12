import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SQL = readFileSync(
  join(process.cwd(), 'supabase', 'migrations', '20261212000000_tenant_settlement.sql'),
  'utf8',
);

describe('S2-09 — tenant-scoped settlement migration', () => {
  it('adds the tenant column and keys the row by (restaurant, rider, week)', () => {
    expect(SQL).toMatch(/ADD COLUMN IF NOT EXISTS restaurant_id UUID/i);
    expect(SQL).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS rider_settlements_restaurant_rider_week_key[\s\S]*?\(restaurant_id, rider_id, week_start\)/i,
    );
    // The old cross-tenant key cannot survive.
    expect(SQL).toMatch(/DROP INDEX IF EXISTS public\.idx_rider_settlements_rider_week/i);
  });

  it('keeps financial history on restaurant delete and backfills only unambiguously', () => {
    expect(SQL).toMatch(/REFERENCES public\.restaurants\(id\)\s*ON DELETE RESTRICT/i);
    expect(SQL).toMatch(
      /UPDATE public\.rider_settlements s[\s\S]*?SET restaurant_id = r\.id[\s\S]*?count\(\*\) FROM public\.restaurants\) = 1/i,
    );
  });

  it('allows a penalty-heavy week to settle as negative net', () => {
    expect(SQL).toMatch(
      /DROP CONSTRAINT IF EXISTS rider_settlements_total_earnings_check[\s\S]*?DROP CONSTRAINT IF EXISTS rider_settlements_total_amount_check/i,
    );
    expect(SQL).toMatch(/DROP CONSTRAINT IF EXISTS riders_total_settled_check/i);
  });

  it('requires p_restaurant_id on the atomic RPC', () => {
    expect(SQL).toMatch(
      /CREATE OR REPLACE FUNCTION public\.settle_rider_week\(\s*p_restaurant_id UUID,/i,
    );
    expect(SQL).toMatch(/p_restaurant_id IS NULL/i);
    expect(SQL).toMatch(/unknown restaurant/i);
  });

  it('locks and upserts by tenant so two restaurants never collide', () => {
    expect(SQL).toMatch(
      /pg_advisory_xact_lock\([\s\S]*?p_restaurant_id::text[\s\S]*?p_rider_id::text[\s\S]*?p_week_start::text/i,
    );
    expect(SQL).toMatch(
      /SELECT total_amount[\s\S]*?WHERE restaurant_id = p_restaurant_id[\s\S]*?FOR UPDATE/i,
    );
    expect(SQL).toMatch(
      /ON CONFLICT \(restaurant_id, rider_id, week_start\)/i,
    );
  });

  it('keeps the ledger delta atomic and the global rider aggregate', () => {
    expect(SQL).toMatch(
      /total_settled\s*=\s*COALESCE\(total_settled,\s*0\)\s*\+\s*v_delta/i,
    );
  });

  it('revokes the tenant-less signature and pins search_path/grants', () => {
    expect(SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.settle_rider_week\([\s\S]*?uuid, date, date, integer, numeric, numeric, numeric, text[\s\S]*?FROM PUBLIC, anon, authenticated, service_role/i,
    );
    expect(SQL).toMatch(/pronargs = 8/i);
    expect(SQL).toMatch(/SET search_path = public, pg_temp/i);
    expect(SQL).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.settle_rider_week\(\s*uuid, uuid, date, date, integer, numeric, numeric, numeric, text\s*\)\s*TO service_role/i,
    );
  });
});
