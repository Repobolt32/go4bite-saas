import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const sql = readFileSync(
  join(process.cwd(), 'supabase/migrations/20261019000000_harden_dish_ratings.sql'),
  'utf8'
);

describe('20261019000000_harden_dish_ratings', () => {
  it('bounds the rating display threshold at the DB level', () => {
    expect(sql).toMatch(/CHECK \(rating_display_threshold BETWEEN 1 AND 50\)/);
  });

  it('revokes anon/authenticated access and grants the service role', () => {
    expect(sql).toMatch(/REVOKE ALL ON public\.dish_ratings FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT ALL ON public\.dish_ratings TO service_role/);
  });

  it('prevents duplicate deleted-dish rows per order', () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS idx_dish_ratings_order_deleted[\s\S]*WHERE menu_item_id IS NULL/);
  });
});
