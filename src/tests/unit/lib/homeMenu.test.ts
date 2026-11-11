import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ mockFrom: vi.fn() }));

vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => unknown) => fn,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

import { getHomeMenuData, loadHomeMenuForTenant } from '@/lib/homeMenu';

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

describe('homeMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eqCallsByTable = {};
    mocks.mockFrom.mockImplementation((table: string) => {
      const rows = table === 'categories' ? CATEGORIES : ITEMS;
      const eqCalls: unknown[][] = [];
      eqCallsByTable[table] = eqCalls;
      const chain = {
        select: vi.fn(() => chain),
        eq: vi.fn((...args: unknown[]) => {
          eqCalls.push(args);
          return chain;
        }),
        order: vi.fn(() => Promise.resolve({ data: rows, error: null })),
      };
      return chain;
    });
  });

  it('loads only the calling tenant rows', async () => {
    const menu = await loadHomeMenuForTenant(TENANT);
    expect(mocks.mockFrom).toHaveBeenCalledWith('categories');
    expect(mocks.mockFrom).toHaveBeenCalledWith('menu_items');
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
});
