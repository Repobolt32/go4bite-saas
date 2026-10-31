import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const MIGRATION = join(
  process.cwd(),
  'supabase/migrations/20260930000000_orders_restaurant_id.sql'
);
const sql = readFileSync(MIGRATION, 'utf8');

describe('20260930000000_orders_restaurant_id', () => {
  it('adds the nullable restaurant_id FK column (VC-4a)', () => {
    expect(sql).toMatch(
      /ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public\.restaurants\(id\)/
    );
  });

  it('adds the supporting index (VC-4a)', () => {
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_orders_restaurant_id ON public\.orders\(restaurant_id\)/
    );
  });

  it('guards the backfill to exactly-one-restaurant databases (VC-4c)', () => {
    expect(sql).toMatch(/o\.restaurant_id IS NULL/);
    expect(sql).toMatch(/\(SELECT count\(\*\) FROM public\.restaurants\) = 1/);
  });

  it('RPC INSERT includes restaurant_id sourced from p_order (VC-4b)', () => {
    expect(sql).toMatch(/INSERT INTO public\.orders \([\s\S]*?idempotency_key, restaurant_id/);
    expect(sql).toMatch(/NULLIF\(\(p_order->>'restaurant_id'\), ''\)::uuid/);
  });

  it('keeps the SECURITY DEFINER posture (pin, revoke, grant)', () => {
    expect(sql).toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/SET search_path = public/);
    expect(sql).toMatch(/ALTER FUNCTION public\.create_order_with_items\(jsonb, jsonb\)/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.create_order_with_items/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.create_order_with_items/);
  });

  it('is restaurant-neutral: no baked IDs, names, coordinates (VC-4a)', () => {
    expect(sql).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sql).not.toMatch(/Gaya|go4bite|919876543210|98765 43210/);
    expect(sql).not.toMatch(/\d{1,3}\.\d{3,}\s*,\s*\d{1,3}\.\d{3,}/);
  });
});
