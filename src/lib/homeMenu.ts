import { unstable_cache } from 'next/cache';
import { supabase } from '@/lib/supabase';
import { validateCategories, validateMenuItems } from '@/lib/menuValidation';
import { logger } from '@/lib/logger';
import type { HomeMenuData } from '@/types/menu';

async function loadHomeMenu(): Promise<HomeMenuData | null> {
  try {
    const [catResult, itemResult] = await Promise.all([
      supabase
        .from('categories')
        .select('id, name, display_order, is_active')
        .order('display_order')
        .eq('is_active', true),
      supabase.from('menu_items').select('*').order('name'),
    ]);

    if (itemResult.error) {
      logger.error('[homeMenu] menu_items fetch failed', itemResult.error);
      return null;
    }

    const categoryMap = new Map<string, string>();
    let categories: string[] = [];
    if (!catResult.error && catResult.data) {
      const validated = validateCategories(catResult.data);
      if (validated.success) {
        categories = validated.data.map((c) => c.name);
        validated.data.forEach((c) => categoryMap.set(c.id, c.name));
      } else {
        logger.error('[homeMenu] Invalid category data', validated.error);
      }
    }

    const rows = itemResult.data ?? [];
    // Same mapping as useMenu: availability filtered in memory so one fetch
    // feeds both the visible menu and the cart-reconcile id list.
    const mapped = rows
      .filter((item) => item.is_available === true)
      .map((item) => ({
        ...item,
        category: item.category_id
          ? (categoryMap.get(item.category_id) || item.category || 'Other')
          : (item.category || 'Other'),
      }));

    const validated = validateMenuItems(mapped);
    if (!validated.success) {
      logger.error('[homeMenu] menu validation failed', validated.error);
      return null;
    }

    return {
      categories,
      items: validated.data,
      allItemIds: rows.map((item) => String(item.id)),
    };
  } catch (err) {
    logger.error('[homeMenu] unexpected failure', err);
    return null;
  }
}

export const getHomeMenuData = unstable_cache(
  loadHomeMenu,
  ['home-menu', process.env.NEXT_PUBLIC_RESTO_ID ?? 'default'],
  {
    revalidate: 60,
    tags: ['menu'],
  }
);
