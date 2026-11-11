import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
export const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
export const isDBConfigured = Boolean(
  supabaseUrl &&
    !supabaseUrl.includes('your-project') &&
    serviceKey !== '' &&
    serviceKey !== 'placeholder' &&
    serviceKey !== 'test-secret-key'
);

export function makeAdmin(): SupabaseClient {
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function tenantTag(): string {
  return `zzmt${Date.now().toString(36)}`;
}

export async function provisionTenant(
  admin: SupabaseClient,
  slug: string,
  name: string
): Promise<string> {
  const { data, error } = await admin.rpc('provision_tenant', { p_slug: slug, p_name: name });
  if (error) throw new Error(`provision_tenant failed: ${error.message}`);
  return data as string;
}

export interface SeededCatalog {
  categoryId: string;
  itemId: string;
}

export async function seedCatalog(
  admin: SupabaseClient,
  tenantId: string,
  label: string
): Promise<SeededCatalog> {
  const { data: category, error: categoryError } = await admin
    .from('categories')
    .insert({ name: `${label} Category`, restaurant_id: tenantId, display_order: 1, is_active: true })
    .select('id')
    .single();
  if (categoryError || !category) {
    throw new Error(`seedCatalog category failed: ${categoryError?.message}`);
  }

  const { data: item, error: itemError } = await admin
    .from('menu_items')
    .insert({
      name: `${label} Dish`,
      price: 111,
      restaurant_id: tenantId,
      category_id: category.id,
      is_available: true,
      is_veg: true,
      tags: [],
    })
    .select('id')
    .single();
  if (itemError || !item) {
    throw new Error(`seedCatalog item failed: ${itemError?.message}`);
  }

  return { categoryId: category.id as string, itemId: item.id as string };
}
