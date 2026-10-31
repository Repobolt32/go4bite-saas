import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const sql = readFileSync(
  join(process.cwd(), 'supabase/migrations/20261018000400_add_rating_threshold.sql'),
  'utf8'
);

describe('20261018000400_add_rating_threshold', () => {
  it('adds a non-null integer column defaulting to 3', () => {
    expect(sql).toMatch(/ALTER TABLE public\.app_settings/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS rating_display_threshold INTEGER NOT NULL DEFAULT 3/);
  });
  it('is restaurant-neutral', () => {
    expect(sql).not.toMatch(/Gaya|go4bite|919876543210|98765 43210/);
  });
});
