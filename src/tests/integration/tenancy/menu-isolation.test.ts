import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { makeAdmin, isDBConfigured, tenantTag, provisionTenant, seedCatalog } from './tenant-helpers';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadHomeMenuForTenant } from '@/lib/homeMenu';
import { tenantDb } from '@/lib/tenantDb';

const tag = tenantTag();
const slugA = `zz-a-${tag}`;
const slugB = `zz-b-${tag}`;

describe.skipIf(!isDBConfigured)('multi-tenant menu isolation (live)', () => {
  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let seededA: { categoryId: string; itemId: string };
  let seededB: { categoryId: string; itemId: string };
  const createdTenants: string[] = [];

  beforeAll(async () => {
    admin = makeAdmin();
    tenantA = await provisionTenant(admin, slugA, `${tag} A`);
    tenantB = await provisionTenant(admin, slugB, `${tag} B`);
    createdTenants.push(tenantA, tenantB);
    seededA = await seedCatalog(admin, tenantA, `${tag} A`);
    seededB = await seedCatalog(admin, tenantB, `${tag} B`);
  });

  afterAll(async () => {
    if (!isDBConfigured || createdTenants.length === 0) return;
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', createdTenants);
    await admin.from('offers').delete().in('restaurant_id', createdTenants);
    await admin.from('restaurants').delete().in('id', createdTenants);
    const { count } = await admin
      .from('restaurants')
      .select('id', { count: 'exact', head: true })
      .in('id', createdTenants);
    expect(count ?? -1).toBe(0);
  });

  it('provisions two tenants by slug', async () => {
    const { data, error } = await admin
      .from('restaurants')
      .select('id, slug, status')
      .in('slug', [slugA, slugB]);
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
    expect(data?.every((r) => r.status === 'active')).toBe(true);
  });

  it('rejects a duplicate slug', async () => {
    const { error } = await admin.rpc('provision_tenant', { p_slug: slugA, p_name: 'dup' });
    expect(error).not.toBeNull();
  });

  it('rejects an invalid slug', async () => {
    const { error } = await admin.rpc('provision_tenant', { p_slug: 'Bad_Slug!', p_name: 'x' });
    expect(error).not.toBeNull();
  });

  it('keeps settings independent per tenant', async () => {
    // provision_tenant already creates each tenant's default settings row;
    // upsert updates that row and keeps the tenants independent.
    const { error: insertError } = await admin.from('restaurant_settings_v2').upsert(
      [
        { restaurant_id: tenantA, prep_time_minutes: 11 },
        { restaurant_id: tenantB, prep_time_minutes: 22 },
      ],
      { onConflict: 'restaurant_id' },
    );
    expect(insertError).toBeNull();

    const { data, error } = await admin
      .from('restaurant_settings_v2')
      .select('restaurant_id, prep_time_minutes')
      .in('restaurant_id', [tenantA, tenantB]);
    expect(error).toBeNull();
    const byTenant = new Map((data ?? []).map((row) => [row.restaurant_id, row.prep_time_minutes]));
    expect(byTenant.get(tenantA)).toBe(11);
    expect(byTenant.get(tenantB)).toBe(22);
  });

  it('allows both tenants an active offer of the same type', async () => {
    const { error } = await admin.from('offers').insert([
      {
        restaurant_id: tenantA,
        type: 'discount_percent',
        label: `${tag} A offer`,
        active: true,
        config: { percent: 10 },
      },
      {
        restaurant_id: tenantB,
        type: 'discount_percent',
        label: `${tag} B offer`,
        active: true,
        config: { percent: 20 },
      },
    ]);
    expect(error).toBeNull();
  });

  it('serves each tenant only its own menu (A-vs-B read)', async () => {
    const menuA = await loadHomeMenuForTenant(tenantA);
    const menuB = await loadHomeMenuForTenant(tenantB);

    expect(menuA).not.toBeNull();
    expect(menuB).not.toBeNull();

    expect(menuA?.items.map((item) => item.name)).toContain(`${tag} A Dish`);
    expect(menuA?.items.map((item) => item.name)).not.toContain(`${tag} B Dish`);
    expect(menuB?.items.map((item) => item.name)).toContain(`${tag} B Dish`);
    expect(menuB?.items.map((item) => item.name)).not.toContain(`${tag} A Dish`);

    expect(menuA?.categories).toContain(`${tag} A Category`);
    expect(menuA?.categories).not.toContain(`${tag} B Category`);
  });

  it('tenantDb cannot write another tenant rows (A-vs-B write)', async () => {
    const cross = await tenantDb(tenantA)
      .update('categories', { is_active: false })
      .eq('id', seededB.categoryId);
    expect(cross.error).toBeNull();

    const { data: untouched, error: readError } = await admin
      .from('categories')
      .select('is_active')
      .eq('id', seededB.categoryId)
      .single();
    expect(readError).toBeNull();
    expect(untouched?.is_active).toBe(true);

    const own = await tenantDb(tenantA)
      .update('categories', { is_active: false })
      .eq('id', seededA.categoryId);
    expect(own.error).toBeNull();

    const { data: changed } = await admin
      .from('categories')
      .select('is_active')
      .eq('id', seededA.categoryId)
      .single();
    expect(changed?.is_active).toBe(false);
  });
});
