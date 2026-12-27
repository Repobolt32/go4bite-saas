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

/**
 * Resolves the deployment tenant for legacy single-tenant fixtures that seed
 * against the apex bridge (`NEXT_PUBLIC_RESTO_ID`). Used to drive the same
 * tenant through path-routed owner actions without inventing a second tenant.
 */
export async function getDeploymentTenant(
  admin: SupabaseClient,
): Promise<{ id: string; slug: string }> {
  const restoId = process.env.NEXT_PUBLIC_RESTO_ID?.trim();
  if (!restoId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for deployment tenant fixtures');
  const { data, error } = await admin
    .from('restaurants')
    .select('id, slug')
    .eq('restaurant_id', restoId)
    .maybeSingle();
  if (error || !data?.slug) {
    throw new Error(
      `deployment tenant not found for NEXT_PUBLIC_RESTO_ID=${restoId}: ${error?.message ?? 'missing slug'}`,
    );
  }
  return { id: data.id as string, slug: data.slug as string };
}

export async function ensureRiderMembership(
  admin: SupabaseClient,
  riderId: string,
  restaurantId: string,
): Promise<void> {
  const { error } = await admin
    .from('rider_memberships')
    .upsert(
      { rider_id: riderId, restaurant_id: restaurantId, status: 'active' },
      { onConflict: 'rider_id,restaurant_id' },
    );
  if (error) throw new Error(`ensureRiderMembership failed: ${error.message}`);
}

/**
 * Legacy deployment tenants provisioned before per-tenant coordinates may
 * carry null restaurant coordinates, while path-tenant checkout prices from
 * `restaurants.latitude/longitude` and refuses an unconfigured location.
 * Seeds the deployment location from the global app_settings coordinates and
 * returns a restore function for the fixture's afterAll.
 */
export async function ensureTenantLocation(
  admin: SupabaseClient,
  tenantId: string,
): Promise<() => Promise<void>> {
  const [{ data: resto, error: restoError }, { data: globalRow }] = await Promise.all([
    admin.from('restaurants').select('latitude, longitude').eq('id', tenantId).maybeSingle(),
    admin.from('app_settings').select('resto_lat, resto_lng').eq('id', '1').maybeSingle(),
  ]);
  if (restoError) throw new Error(`ensureTenantLocation read failed: ${restoError.message}`);

  const currentLat = Number(resto?.latitude);
  const currentLng = Number(resto?.longitude);
  if (
    Number.isFinite(currentLat) &&
    Number.isFinite(currentLng) &&
    !(currentLat === 0 && currentLng === 0)
  ) {
    return async () => {};
  }

  const lat = Number(globalRow?.resto_lat ?? process.env.NEXT_PUBLIC_RESTO_LAT);
  const lng = Number(globalRow?.resto_lng ?? process.env.NEXT_PUBLIC_RESTO_LNG);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    throw new Error('ensureTenantLocation: no global restaurant coordinates configured');
  }
  const { error } = await admin
    .from('restaurants')
    .update({ latitude: lat, longitude: lng })
    .eq('id', tenantId);
  if (error) throw new Error(`ensureTenantLocation update failed: ${error.message}`);

  const previousLat = resto?.latitude ?? null;
  const previousLng = resto?.longitude ?? null;
  return async () => {
    await admin
      .from('restaurants')
      .update({ latitude: previousLat, longitude: previousLng })
      .eq('id', tenantId);
  };
}

export interface ProvisionedTenant {
  restaurantId: string;
  accountId: string;
  accountCreated: boolean;
}

/**
 * Provisions through the S4 six-argument signature: one transaction creates the
 * restaurant, settings, profile, payment placeholder, owner account (or reuses
 * one with the same email), owner membership, and menu. The live suite passes an
 * empty menu so each test seeds its own catalog.
 */
export async function provisionTenantDetailed(
  admin: SupabaseClient,
  slug: string,
  name: string
): Promise<ProvisionedTenant> {
  const { data, error } = await admin.rpc('provision_tenant', {
    p_slug: slug,
    p_name: name,
    p_owner_email: `owner+${slug}@example.test`,
    p_owner_password_hash: `live-suite-hash-${slug}`,
    p_settings: {},
    p_menu: [],
  });
  if (error) throw new Error(`provision_tenant failed: ${error.message}`);
  const result = data as {
    restaurant_id: string;
    account_id: string;
    account_created: boolean;
  } | null;
  if (!result?.restaurant_id) {
    throw new Error('provision_tenant returned no restaurant_id');
  }
  return {
    restaurantId: result.restaurant_id,
    accountId: result.account_id,
    accountCreated: result.account_created,
  };
}

export async function provisionTenant(
  admin: SupabaseClient,
  slug: string,
  name: string
): Promise<string> {
  const provisioned = await provisionTenantDetailed(admin, slug, name);
  return provisioned.restaurantId;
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
