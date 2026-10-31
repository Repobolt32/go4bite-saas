import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATION = '20260923000000_batch_delay_gate.sql';

function readMigration(): string {
  return readFileSync(join(process.cwd(), 'supabase', 'migrations', MIGRATION), 'utf8');
}

describe('batch delay gate migration', () => {
  it('replaces the distance gate with the delay gate in both RPCs', () => {
    const sql = readMigration();
    expect((sql.match(/CREATE OR REPLACE FUNCTION/gi) || []).length).toBe(2);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.join_batch\s*\(/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.join_batch_held_pair\s*\(/i);
    expect(sql).not.toMatch(/p_dist_a|p_dist_b|batch_distance_rule_failed/);
    expect((sql.match(/batch_delay_rule_failed/g) || []).length).toBeGreaterThanOrEqual(6);
    expect((sql.match(/p_batched_eta_min_stop2\s+NUMERIC/gi) || []).length).toBe(2);
    expect((sql.match(/p_solo_eta_min_stop2\s+NUMERIC/gi) || []).length).toBe(2);
    expect((sql.match(/p_promise_min_stop2\s+NUMERIC/gi) || []).length).toBe(2);
    expect(sql).toMatch(/p_batched_eta_min_stop2\s*>\s*p_solo_eta_min_stop2\s*\+\s*10/);
    expect(sql).toMatch(/p_batched_eta_min_stop2\s*>\s*p_promise_min_stop2/);
    expect(sql).toMatch(/PROMISE_BUFFER_MIN/);
  });

  it('keeps the invariant machinery', () => {
    const sql = readMigration();
    expect(sql).toMatch(/SECURITY DEFINER/i);
    expect(sql).toMatch(/SET\s+search_path\s*=\s*public/i);
    expect((sql.match(/FOR UPDATE/gi) || []).length).toBeGreaterThanOrEqual(4);
    expect((sql.match(/INSERT INTO public\.batches/gi) || []).length).toBe(2);
    expect(sql).toMatch(/batch cap/);
    expect(sql).toMatch(/exactly 2 active orders/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.join_batch\(/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.join_batch_held_pair\(/i);
    expect((sql.match(/DROP FUNCTION IF EXISTS public\.join_batch(_held_pair)?\(/g) || []).length).toBe(4);
    expect(sql).toMatch(
      /DROP FUNCTION IF EXISTS public\.join_batch\(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT\)/
    );
    expect(sql).toMatch(
      /DROP FUNCTION IF EXISTS public\.join_batch_held_pair\(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT\)/
    );
    expect((sql.match(/REVOKE ALL ON FUNCTION[^\n]+FROM PUBLIC, anon, authenticated/g) || []).length).toBe(2);
    expect((sql.match(/GRANT EXECUTE ON FUNCTION public\.join_batch[^\n]+TO service_role/g) || []).length).toBe(2);
  });
});
