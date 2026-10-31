import { describe, it, expect } from 'vitest';
import { validateMenuItems, validateCategories } from '@/lib/menuValidation';

describe('menuValidation', () => {
  describe('validateMenuItems', () => {
    it('accepts valid menu items', () => {
      const validItems = [
        {
          id: '1',
          name: 'Butter Chicken',
          price: 350,
          category: 'Main Course',
          image_url: '/images/butter-chicken.png',
          tags: ['Recommended'],
          is_available: true,
        },
      ];
      
      const result = validateMenuItems(validItems);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toHaveLength(1);
      }
    });

    it('rejects items with missing required fields', () => {
      const invalidItems = [
        {
          id: '1',
          name: 'Butter Chicken',
          // missing price
          category: 'Main Course',
        },
      ];
      
      const result = validateMenuItems(invalidItems);
      expect(result.success).toBe(false);
    });

    it('rejects items with negative price', () => {
      const invalidItems = [
        {
          id: '1',
          name: 'Butter Chicken',
          price: -100,
          category: 'Main Course',
          tags: [],
          is_available: true,
        },
      ];
      
      const result = validateMenuItems(invalidItems);
      expect(result.success).toBe(false);
    });

    it('HUNT-M10: rejects items with Infinity or NaN price', () => {
      const invalidItems = [
        {
          id: '1',
          name: 'Butter Chicken',
          price: Infinity,
          category: 'Main Course',
          tags: [],
          is_available: true,
        },
      ];
      
      const result = validateMenuItems(invalidItems);
      expect(result.success).toBe(false);
    });

    it('accepts Postgres NULL for nullable fields (image_url, category_id)', () => {
      const items = [
        {
          id: '1',
          name: 'Butter Chicken',
          price: 350,
          category: 'Main Course',
          category_id: null,
          image_url: null,
          tags: [],
          is_available: true,
        },
      ];

      const result = validateMenuItems(items);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data[0].image_url).toBeUndefined();
        expect(result.data[0].category_id).toBeUndefined();
      }
    });

    it('T-036: preserves is_veg=false, transforms null to undefined, and allows missing is_veg', () => {
      const items = [
        {
          id: '1',
          name: 'Butter Chicken',
          price: 350,
          category: 'Main Course',
          tags: [],
          is_available: true,
          is_veg: false,
        },
        {
          id: '2',
          name: 'Paneer Tikka',
          price: 250,
          category: 'Starters',
          tags: [],
          is_available: true,
          is_veg: true,
        },
        {
          id: '3',
          name: 'Legacy Dish',
          price: 100,
          category: 'Breads',
          tags: [],
          is_available: true,
          is_veg: null,
        },
        {
          id: '4',
          name: 'Untagged Dish',
          price: 50,
          category: 'Beverages',
          tags: [],
          is_available: true,
        },
      ];

      const result = validateMenuItems(items);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data[0].is_veg).toBe(false);
        expect(result.data[1].is_veg).toBe(true);
        expect(result.data[2].is_veg).toBeUndefined();
        expect(result.data[3].is_veg).toBeUndefined();
      }
    });

    it('handles empty array', () => {
      const result = validateMenuItems([]);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toHaveLength(0);
      }
    });

    it('hardening: malformed tags degrade to [] instead of failing the menu', () => {
      const items = [
        { id: '1', name: 'A', price: 10, category: 'C', tags: 'not-an-array', is_available: true },
        { id: '2', name: 'B', price: 10, category: 'C', tags: null, is_available: true },
        { id: '3', name: 'C', price: 10, category: 'C', tags: ['Most Ordered', 42], is_available: true },
      ];
      const result = validateMenuItems(items);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data[0].tags).toEqual([]);
        expect(result.data[1].tags).toEqual([]);
        expect(result.data[2].tags).toEqual([]);
      }
    });

    it('hardening: one malformed row is dropped, valid rows survive', () => {
      const items = [
        { id: '1', name: 'Good', price: 10, category: 'C', tags: [], is_available: true },
        { id: '2', name: 'Bad', price: 'free', category: 'C', tags: [], is_available: true },
      ];
      const result = validateMenuItems(items);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.map(i => i.name)).toEqual(['Good']);
      }
    });

    it('hardening: preserves description (previously stripped by the schema)', () => {
      const result = validateMenuItems([
        { id: '1', name: 'A', price: 10, category: 'C', tags: [], is_available: true, description: 'Tasty' },
      ]);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data[0].description).toBe('Tasty');
      }
    });
  });

  describe('validateCategories', () => {
    it('accepts valid categories', () => {
      const validCategories = [
        { id: '1', name: 'Main Course', display_order: 1, is_active: true },
      ];
      
      const result = validateCategories(validCategories);
      expect(result.success).toBe(true);
    });

    it('rejects categories with missing fields', () => {
      const invalidCategories = [
        { id: '1', name: 'Main Course' }, // missing display_order and is_active
      ];
      
      const result = validateCategories(invalidCategories);
      expect(result.success).toBe(false);
    });

    it('hardening: one bad category is dropped, the rest survive', () => {
      const result = validateCategories([
        { id: '1', name: 'Good', display_order: 1, is_active: true },
        { id: '2', name: 'Bad', display_order: null, is_active: true },
      ]);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.map(c => c.name)).toEqual(['Good']);
      }
    });
  });
});
