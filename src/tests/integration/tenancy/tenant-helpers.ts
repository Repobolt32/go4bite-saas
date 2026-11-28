import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';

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

export const TEST_RIDER_PASSWORD = 'test123';

let riderSeq = 0;

export interface SeededRider {
  id: string;
  name: string;
  phone: string;
  username: string;
  token_version: number;
}

/** Creates a global rider identity (no tenant membership). */
export async function seedRider(admin: SupabaseClient, label: string): Promise<SeededRider> {
  riderSeq += 1;
  const suffix = `${Date.now().toString(36)}${riderSeq.toString().padStart(2, '0')}`;
  const compact = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 24);
  const { data, error } = await admin
    .from('riders')
    .insert({
      name: `${label} Rider`,
      phone: `9${Date.now().toString().slice(-6)}${riderSeq.toString().padStart(3, '0')}`,
      username: `${compact}_${suffix}`,
      password_hash: await bcrypt.hash(TEST_RIDER_PASSWORD, 10),
      is_active: true,
      is_online: true,
      token_version: 0,
      total_settled: 0,
      total_earnings: 0,
      total_deliveries: 0,
    })
    .select('id, name, phone, username, token_version')
    .single();
  if (error || !data) {
    throw new Error(`seedRider failed: ${error?.message}`);
  }
  return data as SeededRider;
}

export interface SeededMembership {
  id: string;
  status: string;
  token_version: number;
  ended_at: string | null;
}

/** Inserts or upserts the (rider, tenant) membership link. */
export async function seedMembership(
  admin: SupabaseClient,
  tenantId: string,
  riderId: string,
  status: 'active' | 'disconnected' = 'active'
): Promise<SeededMembership> {
  const { data, error } = await admin
    .from('rider_memberships')
    .upsert(
      {
        restaurant_id: tenantId,
        rider_id: riderId,
        status,
        ended_at: status === 'active' ? null : new Date().toISOString(),
      },
      { onConflict: 'rider_id,restaurant_id' }
    )
    .select('id, status, token_version, ended_at')
    .single();
  if (error || !data) {
    throw new Error(`seedMembership failed: ${error?.message}`);
  }
  return data as SeededMembership;
}

export async function seedJoinCode(
  admin: SupabaseClient,
  tenantId: string,
  hash: string,
  expiresAt: string,
  options: { consumedAt?: string; revokedAt?: string } = {}
): Promise<string> {
  const { data, error } = await admin
    .from('rider_join_codes')
    .insert({
      restaurant_id: tenantId,
      code_hash: hash,
      expires_at: expiresAt,
      consumed_at: options.consumedAt ?? null,
      revoked_at: options.revokedAt ?? null,
    })
    .select('id')
    .single();
  if (error || !data) {
    throw new Error(`seedJoinCode failed: ${error?.message}`);
  }
  return (data as { id: string }).id;
}

/** Deletes rider-owned tenant rows before the rider itself (FK-safe order). */
export async function cleanupRiderFixtures(
  admin: SupabaseClient,
  tenantId: string,
  riderId: string
): Promise<void> {
  const fail = (table: string, error: { message: string } | null): void => {
    if (error) throw new Error(`cleanupRiderFixtures ${table} failed: ${error.message}`);
  };

  const rejections = await admin
    .from('rider_offer_rejections')
    .delete()
    .eq('restaurant_id', tenantId)
    .eq('rider_id', riderId);
  fail('rider_offer_rejections', rejections.error);

  const locations = await admin
    .from('rider_locations')
    .delete()
    .eq('restaurant_id', tenantId)
    .eq('rider_id', riderId);
  fail('rider_locations', locations.error);

  const settlements = await admin
    .from('rider_settlements')
    .delete()
    .eq('restaurant_id', tenantId)
    .eq('rider_id', riderId);
  fail('rider_settlements', settlements.error);

  const joinCodes = await admin.from('rider_join_codes').delete().eq('restaurant_id', tenantId);
  fail('rider_join_codes', joinCodes.error);

  const memberships = await admin
    .from('rider_memberships')
    .delete()
    .eq('restaurant_id', tenantId)
    .eq('rider_id', riderId);
  fail('rider_memberships', memberships.error);
}
