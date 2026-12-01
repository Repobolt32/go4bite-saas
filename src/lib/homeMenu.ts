import { unstable_cache } from 'next/cache';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { validateCategories, validateMenuItems } from '@/lib/menuValidation';
import { logger } from '@/lib/logger';
import type { HomeMenuData } from '@/types/menu';

export const MENU_ITEM_PERF_COLUMNS =
  'id, name, price, category_id, image_url, description, tags, is_available, is_veg' as const;

export async function loadHomeMenuForTenant(tenantId: string): Promise<HomeMenuData | null> {
  try {
    const [catResult, itemResult] = await Promise.all([
      supabaseAdmin
        .from('categories')
        .select('id, name, display_order, is_active')
        .eq('restaurant_id', tenantId)
        .eq('is_active', true)
        .order('display_order'),
      supabaseAdmin
        .from('menu_items')
        .select(MENU_ITEM_PERF_COLUMNS)
        .eq('restaurant_id', tenantId)
        .order('name'),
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
    // Availability is filtered in memory so one fetch feeds both the visible
    // menu and the cart-reconcile id list (which includes unavailable rows).
    const mapped = rows
      .filter((item) => item.is_available === true)
      .map((item) => ({
        ...item,
        category: item.category_id ? (categoryMap.get(item.category_id) || 'Other') : 'Other',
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

// Per-tenant unstable_cache instances: key parts and tags must never share a
// tenant's cache slot. Bounded by restaurant count, not request count.
const cachedByTenant = new Map<string, () => Promise<HomeMenuData | null>>();

export function getHomeMenuData(tenantId: string): Promise<HomeMenuData | null> {
  // E2E seeds run after the dev server starts; unstable_cache would otherwise
  // serve a pre-seed empty menu for 60s and make the first run flaky.
  if (process.env.E2E_MODE === 'true') {
    return loadHomeMenuForTenant(tenantId);
  }

  let cached = cachedByTenant.get(tenantId);
  if (!cached) {
    cached = unstable_cache(() => loadHomeMenuForTenant(tenantId), ['home-menu', tenantId], {
      revalidate: 60,
      tags: [`menu:${tenantId}`],
    });
    cachedByTenant.set(tenantId, cached);
  }
  return cached();
}
