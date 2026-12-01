import { requireAdminSession } from '@/lib/adminGuard';
import { supabase } from '@/lib/supabase';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import MenuManagementClient from '@/components/admin/MenuManagementClient';
import { getDishRatingBreakdown } from '@/app/actions/ratingActions';
import { CategoryData, MenuItem } from '@/types/menu';

export const dynamic = 'force-dynamic';

export default async function AdminMenuPage() {
  await requireAdminSession();

  const [
    { data: menuItems, error: menuError },
    { data: categories, error: catError },
    breakdown,
    { data: settings },
  ] = await Promise.all([
    supabase.from('menu_items').select('id, name, price, category_id, image_url, description, tags, is_available, is_veg').order('name', { ascending: true }),
    supabase.from('categories').select('id, name, display_order, is_active').order('display_order', { ascending: true }),
    getDishRatingBreakdown(),
    supabaseAdmin.from('app_settings').select('rating_display_threshold').eq('id', 'global').maybeSingle(),
  ]);

  if (menuError || catError) {
    const error = menuError || catError;
    return (
      <div className="p-8 bg-red-50 text-red-500 rounded-2xl border border-red-100">
        <h2 className="font-bold mb-2">Error Loading Menu</h2>
        <p>{error?.message}</p>
      </div>
    );
  }

  // Build ID-to-name lookup for categories
  const categoryMap = new Map<string, string>();
  (categories ?? []).forEach(cat => {
    categoryMap.set(cat.id, cat.name);
  });

  // Map item.category to guarantee UI and MenuManagementClient compatibility.
  // Prefer the category_id lookup (stays correct across renames); the legacy
  // `category` text column is only a fallback for rows without a category_id.
  // tags is guarded: a NULL/non-array JSONB value must not crash the page.
  const mappedItems = (menuItems || []).map(item => ({
    ...item,
    category: (item.category_id ? (categoryMap.get(item.category_id) || 'Other') : 'Other'),
    tags: Array.isArray(item.tags) ? item.tags : [],
  })) as MenuItem[];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-heading text-3xl font-bold tracking-tight text-slate-900">Menu Management</h1>
        <p className="text-slate-500 font-medium tracking-wide">Sync your inventory and adjust pricing details.</p>
      </div>

      <MenuManagementClient 
        initialItems={mappedItems} 
        categories={
          (categories ?? []).map((category): CategoryData => ({
            id: category.id,
            name: category.name,
            display_order: category.display_order ?? 0,
            is_active: category.is_active ?? true,
          }))
        }
        ratingBreakdown={breakdown.success ? breakdown.data ?? [] : []}
        ratingThreshold={Number(settings?.rating_display_threshold ?? 3)}
      />
    </div>
  );
}
