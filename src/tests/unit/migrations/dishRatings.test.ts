import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const sql = readFileSync(
  join(process.cwd(), 'supabase/migrations/20261018000300_create_dish_ratings.sql'),
  'utf8'
);

describe('20261018000300_create_dish_ratings', () => {
  it('creates the table with rating + comment columns', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.dish_ratings/);
    expect(sql).toMatch(/rating INTEGER NOT NULL CHECK \(rating BETWEEN 1 AND 5\)/);
    expect(sql).toMatch(/comment TEXT/);
  });

  it('enforces one rating per ordered dish line', () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS idx_dish_ratings_order_item[\s\S]*\(order_id, menu_item_id\)/);
  });

  it('links order (cascade) and dish (set null) with service-role-only RLS', () => {
    expect(sql).toMatch(/order_id UUID NOT NULL REFERENCES public\.orders\(id\) ON DELETE CASCADE/);
    expect(sql).toMatch(/menu_item_id UUID REFERENCES public\.menu_items\(id\) ON DELETE SET NULL/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/TO service_role/);
  });

  it('is restaurant-neutral', () => {
    expect(sql).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sql).not.toMatch(/Gaya|go4bite|919876543210|98765 43210/);
  });
});
