import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useMenu } from './useMenu';

let menuItemsQueryCount = 0;
let categoriesQueryCount = 0;
let categoryIdFilter: string | null = null;
let categoriesFail = false;

const mockCategories = [
  { id: 'cat-main', name: 'Main Course', display_order: 1, is_active: true },
  { id: 'cat-starters', name: 'Starters', display_order: 2, is_active: true },
];

const mockRawMenuItems = [
  {
    id: '1',
    name: 'Butter Chicken',
    price: 350,
    category_id: 'cat-main',
    tags: ['Recommended'],
    is_available: true,
    is_veg: false,
  },
  {
    id: '2',
    name: 'Paneer Tikka',
    price: 250,
    category_id: 'cat-starters',
    tags: [],
    is_available: true,
    is_veg: true,
  },
];

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: vi.fn((table: string) => {
      if (table === 'categories') {
        categoriesQueryCount++;
        return {
          select: vi.fn().mockReturnThis(),
          order: vi.fn().mockReturnThis(),
          eq: vi.fn().mockImplementation(() => {
            if (categoriesFail) {
              return Promise.resolve({ data: null, error: { message: 'DB Error' } });
            }
            return Promise.resolve({ data: mockCategories, error: null });
          }),
        };
      }
      if (table === 'menu_items') {
        menuItemsQueryCount++;
        const queryObj: {
          select: ReturnType<typeof vi.fn>;
          order: ReturnType<typeof vi.fn>;
          eq: ReturnType<typeof vi.fn>;
          then: (resolve: (val: unknown) => void) => void;
        } = {
          select: vi.fn().mockReturnThis(),
          order: vi.fn().mockReturnThis(),
          eq: vi.fn().mockImplementation((col: string, val: unknown) => {
            if (col === 'category_id') categoryIdFilter = val as string;
            return queryObj;
          }),
          then(resolve: (val: unknown) => void) {
            const filtered = categoryIdFilter
              ? mockRawMenuItems.filter((item) => item.category_id === categoryIdFilter)
              : mockRawMenuItems;
            resolve({ data: filtered, error: null });
          },
        };
        return queryObj;
      }
      return {};
    }),
  },
}));

describe('useMenu', () => {
  beforeEach(() => {
    menuItemsQueryCount = 0;
    categoriesQueryCount = 0;
    categoryIdFilter = null;
    categoriesFail = false;
    vi.clearAllMocks();
  });

  it('T-034: issues exactly ONE menu_items query on mount with "All" and does not flicker loading', async () => {
    const loadingStates: boolean[] = [];

    const { result } = renderHook(() => {
      const menu = useMenu('All');
      loadingStates.push(menu.loading);
      return menu;
    });

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    // Exactly ONE query for menu_items
    expect(menuItemsQueryCount).toBe(1);
    expect(categoriesQueryCount).toBe(1);

    // Items resolved with proper category names, not fallback 'Other'
    expect(result.current.menuItems).toHaveLength(2);
    expect(result.current.menuItems[0].category).toBe('Main Course');
    expect(result.current.menuItems[1].category).toBe('Starters');
    expect(result.current.categories).toEqual(['Main Course', 'Starters']);

    // Loading should start true and transition to false — never flipping from false back to true!
    const firstFalseIndex = loadingStates.indexOf(false);
    expect(firstFalseIndex).toBeGreaterThan(-1);
    const subsequentTrue = loadingStates.slice(firstFalseIndex).some((state) => state === true);
    expect(subsequentTrue).toBe(false);
  });

  it('should fetch menu items filtered by category_id for a specific category', async () => {
    const { result } = renderHook(() => useMenu('Main Course'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(categoryIdFilter).toBe('cat-main');
    expect(result.current.menuItems).toHaveLength(1);
    expect(result.current.menuItems[0].name).toBe('Butter Chicken');
    expect(result.current.menuItems[0].category).toBe('Main Course');
  });

  it('handles category fetch failure gracefully and still loads menu items', async () => {
    categoriesFail = true;

    const { result } = renderHook(() => useMenu('All'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.menuItems).toHaveLength(2);
    expect(menuItemsQueryCount).toBe(1);
  });

  it('skips all Supabase queries when disabled (server supplied the data)', () => {
    renderHook(() => useMenu('All', { enabled: false }));

    expect(menuItemsQueryCount).toBe(0);
    expect(categoriesQueryCount).toBe(0);
  });
});
