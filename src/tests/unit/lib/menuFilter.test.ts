import { describe, it, expect } from 'vitest';
import { filterVegItems } from '@/lib/menuFilter';

const items = [
  { id: 'a', is_veg: true },
  { id: 'b', is_veg: false },
  { id: 'c', is_veg: undefined },
];

describe('filterVegItems', () => {
  it('returns all items when vegOnly is false', () => {
    expect(filterVegItems(items, false)).toHaveLength(3);
  });
  it('keeps veg and unset items, drops non-veg', () => {
    const out = filterVegItems(items, true).map((i) => i.id);
    expect(out).toEqual(['a', 'c']);
  });
});
