import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ mockFrom: vi.fn() }));

vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => unknown) => fn,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

import { getHomeMenuData, loadHomeMenuForTenant, MENU_ITEM_PERF_COLUMNS } from '@/lib/homeMenu';

const TENANT = '11111111-1111-4111-8111-111111111111';

const CATEGORIES = [{ id: 'c1', name: 'Starters', display_order: 1, is_active: true }];
const ITEMS = [
  {
    id: 'i1',
    name: 'Dish A',
    price: 100,
    category_id: 'c1',
    image_url: null,
    is_available: true,
    description: null,
    tags: [],
    created_at: '2026-11-11T00:00:00Z',
    updated_at: '2026-11-11T00:00:00Z',
    is_veg: true,
    restaurant_id: TENANT,
  },
  {
    id: 'i2',
    name: 'Dish B',
    price: 120,
    category_id: 'c1',
    image_url: null,
    is_available: false,
    description: null,
    tags: [],
    created_at: '2026-11-11T00:00:00Z',
    updated_at: '2026-11-11T00:00:00Z',
    is_veg: true,
    restaurant_id: TENANT,
  },
];

let eqCallsByTable: Record<string, unknown[][]>;
let selectCallsByTable: Record<string, string[]>;
let fromCalls: string[];
let itemsFail = false;
let categoriesFail = false;
let allItemsInvalid = false;

describe('homeMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eqCallsByTable = {};
    selectCallsByTable = {};
    fromCalls = [];
    itemsFail = false;
    categoriesFail = false;
    allItemsInvalid = false;
    mocks.mockFrom.mockImplementation((table: string) => {
      fromCalls.push(table);
      const eqCalls: unknown[][] = [];
      const selectCalls: string[] = [];
      eqCallsByTable[table] = eqCalls;
      selectCallsByTable[table] = selectCalls;
      const chain = {
        select: vi.fn((cols: string) => {
          selectCalls.push(cols);
          return chain;
        }),
        eq: vi.fn((...args: unknown[]) => {
          eqCalls.push(args);
          return chain;
        }),
        order: vi.fn(() => {
          if (table === 'categories') {
            return Promise.resolve(
              categoriesFail
                ? { data: null, error: { message: 'DB Error' } }
                : { data: CATEGORIES, error: null }
            );
          }
          if (itemsFail) {
            return Promise.resolve({ data: null, error: { message: 'boom' } });
          }
          const data = allItemsInvalid
            ? ITEMS.map((item) => ({ ...item, price: 'not-a-number' }))
            : ITEMS;
          return Promise.resolve({ data, error: null });
        }),
      };
      return chain;
    });
  });

  it('loads only the calling tenant rows with restricted menu columns', async () => {
    const menu = await loadHomeMenuForTenant(TENANT);
    expect(mocks.mockFrom).toHaveBeenCalledWith('categories');
    expect(mocks.mockFrom).toHaveBeenCalledWith('menu_items');
    expect(selectCallsByTable.menu_items).toEqual([MENU_ITEM_PERF_COLUMNS]);
    expect(eqCallsByTable.categories).toContainEqual(['restaurant_id', TENANT]);
    expect(eqCallsByTable.categories).toContainEqual(['is_active', true]);
    expect(eqCallsByTable.menu_items).toContainEqual(['restaurant_id', TENANT]);
    expect(menu?.categories).toEqual(['Starters']);
    expect(menu?.items.map((i) => i.id)).toEqual(['i1']);
    expect(menu?.allItemIds).toEqual(['i1', 'i2']);
  });

  it('serves the cached tenant payload through getHomeMenuData', async () => {
    const menu = await getHomeMenuData(TENANT);
    expect(menu?.items.map((i) => i.id)).toEqual(['i1']);
  });

  it('issues categories and menu_items queries in parallel', async () => {
    const promise = getHomeMenuData(TENANT);
    expect(fromCalls).toContain('categories');
    expect(fromCalls).toContain('menu_items');
    await promise;
  });

  it('returns null when the menu_items query fails', async () => {
    itemsFail = true;
    await expect(getHomeMenuData(TENANT)).resolves.toBeNull();
  });

  it('still loads items when the categories query fails', async () => {
    categoriesFail = true;
    const data = await getHomeMenuData(TENANT);

    expect(data).not.toBeNull();
    expect(data!.categories).toEqual([]);
    expect(data!.items).toHaveLength(1);
    expect(data!.items[0].category).toBe('Other');
  });

  it('returns null when no row survives validation', async () => {
    allItemsInvalid = true;
    await expect(getHomeMenuData(TENANT)).resolves.toBeNull();
  });
});
