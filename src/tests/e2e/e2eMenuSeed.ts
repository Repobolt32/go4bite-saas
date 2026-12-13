import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'path';
import { normalizeTenantSlug } from '../../lib/tenantSlug';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env.e2e') });

/**
 * S4-11: the E2E fixture seeds account-based identities. Login specs fill the
 * email and password fields at the tenant's slug-prefixed admin page, and the
 * token helper mints from the account/membership epochs (never the retired
 * global admin epoch).
 */
export const E2E_OWNER_EMAIL = (process.env.E2E_OWNER_EMAIL || 'e2e-owner@example.test')
  .trim()
  .toLowerCase();
export const E2E_OWNER_PASSWORD =
  process.env.E2E_OWNER_PASSWORD ||
  process.env.ADMIN_PASSWORD ||
  'E2E-Owner-Password-2026!';
export const E2E_PLATFORM_EMAIL = (process.env.E2E_PLATFORM_EMAIL || 'e2e-platform@example.test')
  .trim()
  .toLowerCase();
export const E2E_PLATFORM_PASSWORD =
  process.env.E2E_PLATFORM_PASSWORD || 'E2E-Platform-Password-2026!';

/** The deployment tenant's slug, derived the same way `ensureE2ETenant` does. */
export function e2eTenantSlug(): string {
  const slug =
    normalizeTenantSlug(process.env.E2E_TENANT_SLUG) ??
    normalizeTenantSlug(process.env.NEXT_PUBLIC_RESTO_ID);
  if (!slug) {
    throw new Error(
      '[e2e-seed] cannot derive a tenant slug: set E2E_TENANT_SLUG or a slug-shaped NEXT_PUBLIC_RESTO_ID',
    );
  }
  return slug;
}

/** Slug-prefixed admin path for browser navigation (S4 retires apex admin). */
export function e2eAdminPath(target: string): string {
  return `/${e2eTenantSlug()}${target.startsWith('/') ? target : `/${target}`}`;
}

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
    tags: ['Most Ordered'],
    is_veg: true,
    is_available: true,
  },
  {
    id: 'e2e10000-0000-4000-8000-000000000002',
    name: 'E2E Chicken Wings',
    price: 220,
    category_id: SEED_CATEGORIES[0].id,
    description: 'E2E seed item',
    tags: ['Most Ordered'],
    is_veg: false,
    is_available: true,
  },
  {
    id: 'e2e10000-0000-4000-8000-000000000003',
    name: 'E2E Veg Biryani',
    price: 260,
    category_id: SEED_CATEGORIES[1].id,
    description: 'E2E seed item',
    tags: ['Most Ordered'],
    is_veg: true,
    is_available: true,
  },
  {
    id: 'e2e10000-0000-4000-8000-000000000004',
    name: 'E2E Butter Chicken',
    price: 320,
    category_id: SEED_CATEGORIES[1].id,
    description: 'E2E seed item',
    tags: ['Most Ordered'],
    is_veg: false,
    is_available: true,
  },
  {
    id: 'e2e10000-0000-4000-8000-000000000005',
    name: 'E2E Masala Chaas',
    price: 90,
    category_id: SEED_CATEGORIES[2].id,
    description: 'E2E seed item',
    tags: ['Most Ordered'],
    is_veg: true,
    is_available: true,
  },
  {
    id: 'e2e10000-0000-4000-8000-000000000006',
    name: 'E2E Cold Coffee',
    price: 120,
    category_id: SEED_CATEGORIES[2].id,
    description: 'E2E seed item',
    tags: ['Most Ordered'],
    is_veg: true,
    is_available: true,
  },
];

export function createE2EClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey =
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error(
      '[e2e-seed] NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY/SUPABASE_SECRET_KEY is missing'
    );
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export interface E2ETenant {
  id: string;
  slug: string;
}

/**
 * Ensures the deployment tenant row the apex bridge resolves via
 * restaurants.restaurant_id = NEXT_PUBLIC_RESTO_ID. The bridge requires a
 * non-null slug, so derive one (or take E2E_TENANT_SLUG) and repair a missing
 * slug on an existing row.
 */
export async function ensureE2ETenant(supabase: SupabaseClient): Promise<E2ETenant> {
  const legacyId = process.env.NEXT_PUBLIC_RESTO_ID?.trim();
  if (!legacyId) {
    throw new Error(
      '[e2e-seed] NEXT_PUBLIC_RESTO_ID is required: the apex bridge and payment tenant resolver key on it. ' +
        'Set it in .env (e.g. NEXT_PUBLIC_RESTO_ID=test-resto) or in the CI smoke env.'
    );
  }

  const slug =
    normalizeTenantSlug(process.env.E2E_TENANT_SLUG) ?? normalizeTenantSlug(legacyId);
  if (!slug) {
    throw new Error(
      `[e2e-seed] NEXT_PUBLIC_RESTO_ID="${legacyId}" does not normalize to a valid tenant slug. ` +
        'Set E2E_TENANT_SLUG to a lowercase slug (a-z, 0-9, hyphens).'
    );
  }

  const { data: existing, error: lookupError } = await supabase
    .from('restaurants')
    .select('id, slug')
    .eq('restaurant_id', legacyId)
    .maybeSingle();

  if (lookupError) {
    throw new Error(`[e2e-seed] tenant lookup failed: ${lookupError.message}`);
  }

  if (existing) {
    if (existing.slug) return { id: existing.id, slug: existing.slug };
    const { error: slugError } = await supabase
      .from('restaurants')
      .update({ slug })
      .eq('id', existing.id);
    if (slugError) {
      throw new Error(
        `[e2e-seed] could not set slug "${slug}" on tenant ${legacyId}: ${slugError.message}. ` +
          'Set E2E_TENANT_SLUG to a slug that is not used by another restaurant.'
      );
    }
    return { id: existing.id, slug };
  }

  const { data: inserted, error: insertError } = await supabase
    .from('restaurants')
    .insert({
      restaurant_id: legacyId,
      name: process.env.NEXT_PUBLIC_RESTO_NAME?.trim() || 'E2E Restaurant',
      slug,
      status: 'active',
    })
    .select('id, slug')
    .single();

  if (insertError || !inserted) {
    const hint =
      insertError?.code === '23505'
        ? ` Slug "${slug}" is already used by another restaurant; set E2E_TENANT_SLUG.`
        : '';
    throw new Error(`[e2e-seed] tenant seed failed: ${insertError?.message ?? 'no row returned'}.${hint}`);
  }

  return { id: inserted.id, slug: inserted.slug };
}

/**
 * Makes the target database hermetic for menu-dependent specs: when the
 * deployment tenant has fewer than three available menu items, upserts a small
 * fixed E2E menu tagged with that tenant's UUID. Idempotent â€” no-op once the
 * tenant has at least three available items. Three is the minimum asserted by
 * tests/capacitor-cart.spec.ts.
 */
export async function ensureE2EMenu(supabase: SupabaseClient): Promise<boolean> {
  const tenant = await ensureE2ETenant(supabase);

  const { data: existing, error: existingError } = await supabase
    .from('menu_items')
    .select('id, tags')
    .eq('restaurant_id', tenant.id)
    .eq('is_available', true);

  if (existingError) {
    throw new Error(`[e2e-seed] menu lookup failed: ${existingError.message}`);
  }

  const featured = (existing ?? []).filter(
    (row) => Array.isArray(row.tags) && row.tags.includes('Most Ordered')
  );
  if (featured.length >= 3) {
    return false;
  }

  const categories = SEED_CATEGORIES.map((category) => ({
    ...category,
    restaurant_id: tenant.id,
  }));
  const menuItems = SEED_MENU_ITEMS.map((item) => ({
    ...item,
    restaurant_id: tenant.id,
  }));

  // Fixed fixture IDs may already belong to a different tenant (stale test
  // data). The composite (category_id, restaurant_id) FK blocks re-homing while
  // items still point at the old pair, so detach links first and restore them
  // through the menu-item upsert below.
  const { error: detachError } = await supabase
    .from('menu_items')
    .update({ category_id: null })
    .in(
      'id',
      SEED_MENU_ITEMS.map((item) => item.id)
    );
  if (detachError) {
    throw new Error(`[e2e-seed] fixture detach failed: ${detachError.message}`);
  }

  const { error: rehomeError } = await supabase
    .from('categories')
    .update({ restaurant_id: tenant.id })
    .in(
      'id',
      SEED_CATEGORIES.map((category) => category.id)
    );
  if (rehomeError) {
    throw new Error(`[e2e-seed] fixture re-home failed: ${rehomeError.message}`);
  }

  const { error: categoryError } = await supabase
    .from('categories')
    .upsert(categories, { onConflict: 'id' });
  if (categoryError) {
    throw new Error(`[e2e-seed] category seed failed: ${categoryError.message}`);
  }

  const { error: menuError } = await supabase
    .from('menu_items')
    .upsert(menuItems, { onConflict: 'id' });
  if (menuError) {
    throw new Error(`[e2e-seed] menu seed failed: ${menuError.message}`);
  }

  return true;
}

export interface E2EAccountFixture {
  tenant: E2ETenant;
  accountId: string;
}

async function ensureAccount(
  supabase: SupabaseClient,
  email: string,
  password: string,
): Promise<string> {
  const { data: existing, error: lookupError } = await supabase
    .from('accounts')
    .select('id')
    .eq('email', email)
    .maybeSingle();
  if (lookupError) {
    throw new Error(`[e2e-seed] account lookup failed for ${email}: ${lookupError.message}`);
  }
  if (existing?.id) {
    // Keep the fixture password deterministic across runs; a stale hash from an
    // older fixture must not break the login spec.
    const { error: updateError } = await supabase
      .from('accounts')
      .update({ status: 'active', password_hash: bcrypt.hashSync(password, 10) })
      .eq('id', existing.id);
    if (updateError) {
      throw new Error(`[e2e-seed] account refresh failed for ${email}: ${updateError.message}`);
    }
    return existing.id as string;
  }

  const { data: inserted, error: insertError } = await supabase
    .from('accounts')
    .insert({ email, password_hash: bcrypt.hashSync(password, 10), status: 'active' })
    .select('id')
    .single();
  if (insertError || !inserted) {
    throw new Error(
      `[e2e-seed] account seed failed for ${email}: ${insertError?.message ?? 'no row returned'}`,
    );
  }
  return inserted.id as string;
}

/**
 * Seeds the deployment tenant's owner account and an active owner membership.
 * Idempotent: a re-run reuses the account and re-activates the membership.
 */
export async function ensureE2EOwner(supabase: SupabaseClient): Promise<E2EAccountFixture> {
  const tenant = await ensureE2ETenant(supabase);
  const accountId = await ensureAccount(supabase, E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);

  const { error: memberError } = await supabase.from('restaurant_members').upsert(
    {
      restaurant_id: tenant.id,
      account_id: accountId,
      role: 'owner',
      status: 'active',
    },
    { onConflict: 'restaurant_id,account_id' },
  );
  if (memberError) {
    throw new Error(`[e2e-seed] owner membership seed failed: ${memberError.message}`);
  }

  return { tenant, accountId };
}

/**
 * Seeds a platform operator account. The platform surface is independent of
 * tenant admin identity: the account needs a `platform_admins` row.
 */
export async function ensureE2EPlatformAdmin(
  supabase: SupabaseClient,
): Promise<{ accountId: string }> {
  const accountId = await ensureAccount(
    supabase,
    E2E_PLATFORM_EMAIL,
    E2E_PLATFORM_PASSWORD,
  );
  const { error } = await supabase
    .from('platform_admins')
    .upsert({ account_id: accountId }, { onConflict: 'account_id' });
  if (error) {
    throw new Error(`[e2e-seed] platform admin seed failed: ${error.message}`);
  }
  return { accountId };
}

