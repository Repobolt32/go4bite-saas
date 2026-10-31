import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env.e2e') });

export const SEED_CATEGORIES = [
  { id: 'e2e00000-0000-4000-8000-000000000001', name: 'E2E Starters', display_order: 1, is_active: true },
  { id: 'e2e00000-0000-4000-8000-000000000002', name: 'E2E Mains', display_order: 2, is_active: true },
  { id: 'e2e00000-0000-4000-8000-000000000003', name: 'E2E Beverages', display_order: 3, is_active: true },
];

export const SEED_MENU_ITEMS = [
  {
    id: 'e2e10000-0000-4000-8000-000000000001',
    name: 'E2E Paneer Tikka',
    price: 180,
    category_id: SEED_CATEGORIES[0].id,
    description: 'E2E seed item',
    tags: [],
    is_veg: true,
    is_available: true,
  },
  {
    id: 'e2e10000-0000-4000-8000-000000000002',
    name: 'E2E Chicken Wings',
    price: 220,
    category_id: SEED_CATEGORIES[0].id,
    description: 'E2E seed item',
    tags: [],
    is_veg: false,
    is_available: true,
  },
  {
    id: 'e2e10000-0000-4000-8000-000000000003',
    name: 'E2E Veg Biryani',
    price: 260,
    category_id: SEED_CATEGORIES[1].id,
    description: 'E2E seed item',
    tags: [],
    is_veg: true,
    is_available: true,
  },
  {
    id: 'e2e10000-0000-4000-8000-000000000004',
    name: 'E2E Butter Chicken',
    price: 320,
    category_id: SEED_CATEGORIES[1].id,
    description: 'E2E seed item',
    tags: [],
    is_veg: false,
    is_available: true,
  },
  {
    id: 'e2e10000-0000-4000-8000-000000000005',
    name: 'E2E Masala Chaas',
    price: 90,
    category_id: SEED_CATEGORIES[2].id,
    description: 'E2E seed item',
    tags: [],
    is_veg: true,
    is_available: true,
  },
  {
    id: 'e2e10000-0000-4000-8000-000000000006',
    name: 'E2E Cold Coffee',
    price: 120,
    category_id: SEED_CATEGORIES[2].id,
    description: 'E2E seed item',
    tags: [],
    is_veg: true,
    is_available: true,
  },
];

export function createE2EClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error('[e2e-seed] NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing');
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Makes the target database hermetic for menu-dependent specs: when fewer than
 * three available menu items exist, upserts a small fixed E2E menu.
 * Idempotent — no-op once the menu has at least three available items.
 * Three is the minimum asserted by tests/capacitor-cart.spec.ts.
 */
export async function ensureE2EMenu(supabase: SupabaseClient): Promise<boolean> {
  const { data: existing, error: existingError } = await supabase
    .from('menu_items')
    .select('id')
    .eq('is_available', true)
    .limit(3);

  if (existingError) {
    throw new Error(`[e2e-seed] menu lookup failed: ${existingError.message}`);
  }

  if (existing && existing.length >= 3) {
    return false;
  }

  const { error: categoryError } = await supabase
    .from('categories')
    .upsert(SEED_CATEGORIES, { onConflict: 'id' });
  if (categoryError) {
    throw new Error(`[e2e-seed] category seed failed: ${categoryError.message}`);
  }

  const { error: menuError } = await supabase
    .from('menu_items')
    .upsert(SEED_MENU_ITEMS, { onConflict: 'id' });
  if (menuError) {
    throw new Error(`[e2e-seed] menu seed failed: ${menuError.message}`);
  }

  return true;
}
