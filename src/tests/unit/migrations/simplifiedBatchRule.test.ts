import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20260920000000_simplified_batch_rule.sql';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('Gap 3 — simplified batch rule migration', () => {
  it('migration file exists', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(MIGRATION);
  });

  it('contains single distance rule p_trip_km > p_dist_a + p_dist_b', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/p_trip_km\s*>\s*p_dist_a\s*\+\s*p_dist_b/);
    expect(sql).toMatch(/batch_distance_rule_failed/);
    expect(sql).toMatch(/p_trip_km IS NULL/);
    expect(sql).toMatch(/p_dist_a IS NULL/);
    expect(sql).toMatch(/p_dist_b IS NULL/);
  });

  it('contains none of bearing|angular|detour|near_store|proximity|1.4|0.3', () => {
    const sql = readMigration(MIGRATION).toLowerCase();
    expect(sql).not.toMatch(/bearing/);
    expect(sql).not.toMatch(/angular/);
    expect(sql).not.toMatch(/angle/);
    expect(sql).not.toMatch(/detour/);
    expect(sql).not.toMatch(/near_store/);
    expect(sql).not.toMatch(/proximity/);
    expect(sql).not.toMatch(/1\.4/);
    expect(sql).not.toMatch(/0\.3/);
  });

  it('contains REVOKE and FOR UPDATE', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION/i);
    expect(sql).toMatch(/FOR UPDATE/i);
    const forUpdateCount = (sql.match(/FOR UPDATE/gi) || []).length;
    expect(forUpdateCount).toBeGreaterThanOrEqual(4);
  });

  it('has two CREATE OR REPLACE FUNCTION occurrences (join_batch, join_batch_held_pair)', () => {
    const sql = readMigration(MIGRATION);
    const createCount = (sql.match(/CREATE OR REPLACE FUNCTION/gi) || []).length;
    expect(createCount).toBe(2);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.join_batch\s*\(/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.join_batch_held_pair\s*\(/i);
  });

  it('functions declare p_dist_a and p_dist_b parameters', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/p_dist_a\s+NUMERIC/i);
    expect(sql).toMatch(/p_dist_b\s+NUMERIC/i);
  });

  it('keeps SET search_path and SECURITY DEFINER', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/SET\s+search_path\s*=\s*public/i);
    expect(sql).toMatch(/SECURITY DEFINER/i);
  });

  it('keeps cap-2 and status guards', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/batch cap/);
    expect(sql).toMatch(/preparing/);
    expect(sql).toMatch(/ready/);
    expect(sql).toMatch(/batch_id IS NULL/);
    expect(sql).toMatch(/rider_id/);
  });

  it('keeps batches audit row', () => {
    const sql = readMigration(MIGRATION);
    expect(sql).toMatch(/INSERT INTO public\.batches/i);
  });
});
