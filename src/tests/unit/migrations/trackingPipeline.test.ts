import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATION = join(process.cwd(), 'supabase', 'migrations', '20261015120000_tracking_pipeline.sql');

function readMigration(): string {
  return readFileSync(MIGRATION, 'utf8');
}

describe('20261015120000_tracking_pipeline.sql', () => {
  it('adds the per-order road route columns', () => {
    const sql = readMigration();
    expect(sql).toMatch(/ALTER TABLE public\.orders ADD COLUMN IF NOT EXISTS route_polyline TEXT/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS route_fetched_at TIMESTAMPTZ/i);
  });

  it('creates the atomic writer RPC with a pinned search_path', () => {
    const sql = readMigration();
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.record_rider_location\(/i);
    expect(sql).toContain("p_order_stamps JSONB DEFAULT '[]'::jsonb");
    expect(sql).toMatch(/SECURITY DEFINER\s+SET search_path = public/i);
    expect(sql).toContain("latest_lat = p_lat");
    expect(sql).toContain("last_location_timestamp = now()");
    expect(sql).toContain("order_status = 'out_for_delivery'");
    expect(sql).toMatch(/eta_minutes = COALESCE\(\(stamp->>'eta_minutes'\)::integer, eta_minutes\)/i);
  });

  it('locks the RPC to service_role only', () => {
    const sql = readMigration();
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.record_rider_location\([^)]*\) FROM PUBLIC, anon, authenticated/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.record_rider_location\([^)]*\) TO service_role/i);
  });

  it('the final schema revokes the temporary anon rider_locations window', () => {
    // P1: the Layer 4 window above is closed by a later, additive migration.
    // Reading only the historical file would re-assert the vulnerable state.
    const lockdown = readFileSync(
      join(process.cwd(), 'supabase', 'migrations', '20261023000000_lock_rider_locations_anon.sql'),
      'utf8',
    );
    expect(lockdown).toMatch(/REVOKE ALL ON TABLE public\.rider_locations FROM anon, authenticated/i);
    expect(lockdown).toContain('DROP POLICY IF EXISTS "Anon read rider_locations"');
    expect(lockdown).toContain('ALTER PUBLICATION supabase_realtime DROP TABLE public.rider_locations');
    expect(lockdown).not.toMatch(/GRANT SELECT ON public\.rider_locations TO anon/i);
  });

  it('shortens the rider_locations purge to 48 hours', () => {
    const sql = readMigration();
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.purge_old_rider_locations\(\)/i);
    expect(sql).toContain("interval '48 hours'");
    expect(sql).not.toContain("interval '30 days'");
  });
});
