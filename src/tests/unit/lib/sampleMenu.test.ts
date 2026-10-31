import { describe, it, expect } from 'vitest';
import { SAMPLE_CATEGORIES, SAMPLE_MENU_ITEMS } from '@/lib/sampleMenu';

describe('sampleMenu', () => {
  it('matches supabase/seed.sql: 4 categories, 6 items with prices', () => {
    expect(SAMPLE_CATEGORIES).toEqual(['Starters', 'Main Course', 'Beverages', 'Desserts']);
    expect(SAMPLE_MENU_ITEMS).toHaveLength(6);
    expect(SAMPLE_MENU_ITEMS.map(i => i.price)).toEqual([160, 220, 240, 260, 80, 100]);
  });
  it('every item references a known category', () => {
    for (const item of SAMPLE_MENU_ITEMS) expect(SAMPLE_CATEGORIES).toContain(item.category);
  });
});
