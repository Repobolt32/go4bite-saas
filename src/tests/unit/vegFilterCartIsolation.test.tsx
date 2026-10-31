import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useCart } from '@/hooks/useCart';
import { filterVegItems } from '@/lib/menuFilter';
import type { MenuItem } from '@/types/menu';

const nonVeg: MenuItem = {
  id: 'dish-nonveg',
  name: 'Chicken Tikka',
  price: 300,
  category: 'Starters',
  tags: [],
  is_available: true,
  is_veg: false,
};

const veg: MenuItem = {
  id: 'dish-veg',
  name: 'Paneer Tikka',
  price: 220,
  category: 'Starters',
  tags: [],
  is_available: true,
  is_veg: true,
};

describe('Veg-only filter does not disturb the cart', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('a non-veg dish hidden by the filter is still in the cart and still costs money', () => {
    const { result } = renderHook(() => useCart());

    act(() => {
      result.current.addToCart(nonVeg);
    });
    expect(result.current.totalPrice).toBe(300);

    // Customer now turns on "Veg only" — the dish disappears from the menu...
    const visible = filterVegItems([nonVeg, veg], true);
    expect(visible.map((i) => i.id)).toEqual(['dish-veg']);

    // ...but the cart is unchanged.
    expect(result.current.items.map((i) => i.id)).toEqual(['dish-nonveg']);
    expect(result.current.totalPrice).toBe(300);
  });
});
