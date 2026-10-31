"use client";

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Category, MenuItem } from '@/types/menu';
import { validateMenuItems, validateCategories } from '@/lib/menuValidation';
import { logger } from '@/lib/logger';

interface UseMenuOptions {
  /** When false (server already supplied menu data), skip both Supabase fetches. */
  enabled?: boolean;
}

export const useMenu = (category: Category | 'All', { enabled = true }: UseMenuOptions = {}) => {
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  // Every fetched item id, INCLUDING unavailable ones — cart reconciliation
  // must only drop dishes that no longer exist, not dishes that are merely
  // out of stock (those stay in the cart; checkout re-validates server-side).
  const [allItemIds, setAllItemIds] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [categoryMap, setCategoryMap] = useState<Map<string, string>>(new Map());
  const [categoriesLoaded, setCategoriesLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  // True once a menu fetch has returned successfully. Distinguishes a genuinely
  // empty menu from a not-yet-loaded/failed one so callers can safely act on it.
  const [loaded, setLoaded] = useState(false);

  // Fetch categories once on mount
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    const fetchCategories = async () => {
      try {
        const { data: catData, error: catError } = await supabase
          .from('categories')
          .select('id, name, display_order, is_active')
          .order('display_order')
          .eq('is_active', true);
        
        if (cancelled) return;
        
        if (catError) {
          logger.error('[useMenu] Error fetching categories:', catError);
          setCategoryMap(new Map());
          return;
        }

        if (catData) {
          const validated = validateCategories(catData);
          if (validated.success) {
            setCategories(validated.data.map(c => c.name));
            const map = new Map<string, string>();
            validated.data.forEach(c => map.set(c.id, c.name));
            setCategoryMap(map);
          } else {
            logger.error('[useMenu] Invalid category data:', validated.error);
            setCategoryMap(new Map());
          }
        }
      } catch (err) {
        logger.error('[useMenu] Unexpected error fetching categories:', err);
        setCategoryMap(new Map());
      } finally {
        if (!cancelled) {
          setCategoriesLoaded(true);
        }
      }
    };

    fetchCategories();

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `enabled` is constant per mount (source gate: empty deps)
  }, []);

  // Fetch menu items when category changes or categories finish loading
  useEffect(() => {
    if (!enabled) return;
    // T-034: Defer initial menu fetch until categories are loaded so category names
    // resolve on first paint without an empty-map fallback or content->skeleton flicker.
    // BUG-058: Guard specific category queries until categoryMap is populated.
    if (!categoriesLoaded || (category !== 'All' && categoryMap.size === 0)) return;
    let cancelled = false;

    const map = categoryMap;
    if (!map) return;

    const fetchMenuItems = async () => {
      setLoading(true);
      
      let categoryId: string | null = null;
      if (category !== 'All') {
        const entries = Array.from(map.entries());
        const matched = entries.find(([, name]) => name === category);
        categoryId = matched ? matched[0] : 'non-existent';
      }

      let query = supabase
        .from('menu_items')
        .select('*')
        .order('name');

      if (categoryId) {
        query = query.eq('category_id', categoryId);
      }

      const { data, error } = await query;
      if (cancelled) return;
      if (error) {
        logger.error('[useMenu] Error fetching menu items:', error);
      } else if (data) {
        setAllItemIds(data.map(item => String(item.id)));
        // Availability is filtered in memory so the query can feed both the
        // visible menu and the reconcile id list from a single fetch.
        const available = data.filter(item => item.is_available === true);
        // Map category back in memory to preserve compatibility. Prefer the
        // category_id lookup (stays correct across renames); the legacy
        // `category` text column is only a fallback for rows without one.
        const mapped = available.map(item => ({
          ...item,
          category: (item.category_id ? ((map.get(item.category_id) || item.category) || 'Other') : (item.category || 'Other'))
        }));

        const validated = validateMenuItems(mapped);
        if (validated.success) {
          setMenuItems(validated.data);
        } else {
          logger.error('[useMenu] Invalid menu data:', validated.error);
          setMenuItems([]);
        }
        setLoaded(true);
      }
      setLoading(false);
    };

    fetchMenuItems();

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `enabled` is constant per mount (source gate: deps pinned)
  }, [category, categoryMap, categoriesLoaded]);

  return { menuItems, categories, loading, loaded, allItemIds };
};
