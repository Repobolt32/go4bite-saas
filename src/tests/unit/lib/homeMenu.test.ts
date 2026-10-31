import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);

const mockCategories = vi.hoisted(() => [
  { id: 'cat-main', name: 'Main Course', display_order: 1, is_active: true },
  { id: 'cat-starters', name: 'Starters', display_order: 2, is_active: true },
]);

const mockItems = vi.hoisted(() => [
  {
    id: '1',
    name: 'Butter Chicken',
    price: 350,
    category: 'Legacy Main',
    category_id: 'cat-main',
    tags: ['Recommended'],
    is_available: true,
    is_veg: false,
  },
  {
    id: '2',
    name: 'Paneer Tikka',
    price: 250,
    category: 'Legacy Starters',
    category_id: 'cat-starters',
    tags: [],
    is_available: true,
    is_veg: true,
  },
  {
    id: '3',
    name: 'Sold Out Dish',
    price: 100,
    category: 'Legacy Main',
    category_id: 'cat-main',
    tags: [],
    is_available: false,
  },
]);

let itemsFail = false;
let categoriesFail = false;
let allItemsInvalid = false;

vi.mock('next/cache', () => ({
  unstable_cache: (fn: unknown) => fn,
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: vi.fn((table: string) => {
      calls.push(table);
      const builder = {
        select: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        then: (resolve: (value: unknown) => void) => {
          if (table === 'categories') {
            resolve(
              categoriesFail
                ? { data: null, error: { message: 'DB Error' } }
                : { data: mockCategories, error: null }
            );
            return;
          }
          if (itemsFail) {
            resolve({ data: null, error: { message: 'boom' } });
            return;
          }
          const data = allItemsInvalid
            ? mockItems.map((item) => ({ ...item, price: 'not-a-number' }))
            : mockItems;
          resolve({ data, error: null });
        },
      };
      return builder;
    }),
  },
}));

import { getHomeMenuData } from '@/lib/homeMenu';

describe('getHomeMenuData', () => {
  beforeEach(() => {
    calls.length = 0;
    itemsFail = false;
    categoriesFail = false;
    allItemsInvalid = false;
    vi.clearAllMocks();
  });

  it('maps categories, filters unavailable, keeps all ids for cart reconcile', async () => {
    const data = await getHomeMenuData();

    expect(data).not.toBeNull();
    expect(data!.categories).toEqual(['Main Course', 'Starters']);
    expect(data!.items).toHaveLength(2);
    expect(data!.items[0].category).toBe('Main Course');
    expect(data!.items[1].category).toBe('Starters');
    expect(data!.allItemIds).toEqual(['1', '2', '3']);
  });

  it('issues categories and menu_items queries in parallel', async () => {
    const promise = getHomeMenuData();
    expect(calls).toContain('categories');
    expect(calls).toContain('menu_items');
    await promise;
  });

  it('returns null when the menu_items query fails', async () => {
    itemsFail = true;
    await expect(getHomeMenuData()).resolves.toBeNull();
  });

  it('still loads items when the categories query fails', async () => {
    categoriesFail = true;
    const data = await getHomeMenuData();

    expect(data).not.toBeNull();
    expect(data!.categories).toEqual([]);
    expect(data!.items).toHaveLength(2);
    expect(data!.items[0].category).toBe('Legacy Main');
  });

  it('returns null when no row survives validation', async () => {
    allItemsInvalid = true;
    await expect(getHomeMenuData()).resolves.toBeNull();
  });
});
