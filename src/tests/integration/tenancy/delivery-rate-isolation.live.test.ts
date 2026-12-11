import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { makeAdmin, isDBConfigured, tenantTag, provisionTenant } from './tenant-helpers';
import { getTenantDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';
import { calculateDeliveryFee } from '@/lib/deliveryFee';
import { tenantDb } from '@/lib/tenantDb';

/**
 * S2-02 two-tenant proof against a real database: each tenant's own row prices
 * its orders, and writing one tenant's rate never moves the other's fee/pay.
 *
 * Runs only when a clean throwaway Supabase is configured (the same gate as
 * the rest of the tenancy suite); CI without DB marks this MANUAL.
 */
const tag = tenantTag();
const slugA = `zz-rate-a-${tag}`;
const slugB = `zz-rate-b-${tag}`;

describe.skipIf(!isDBConfigured)('tenant delivery rate isolation (live)', () => {
  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  const createdTenants: string[] = [];

  beforeAll(async () => {
    admin = makeAdmin();
    tenantA = await provisionTenant(admin, slugA, `${tag} Rate A`);
    tenantB = await provisionTenant(admin, slugB, `${tag} Rate B`);
    createdTenants.push(tenantA, tenantB);

    const { error } = await admin.from('restaurant_settings_v2').upsert(
      [
        { restaurant_id: tenantA, delivery_rate_per_km: 12 },
        { restaurant_id: tenantB, delivery_rate_per_km: 20 },
      ],
      { onConflict: 'restaurant_id' },
    );
    if (error) throw new Error(`settings seed failed: ${error.message}`);
  });

  afterAll(async () => {
    if (!isDBConfigured || createdTenants.length === 0) return;
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', createdTenants);
    await admin.from('restaurants').delete().in('id', createdTenants);
    const { count } = await admin
      .from('restaurants')
      .select('id', { count: 'exact', head: true })
      .in('id', createdTenants);
    expect(count ?? -1).toBe(0);
  });

  it('starts from two different tenant rates', async () => {
    expect((await getTenantDeliveryFeeConfig(tenantA)).perKmRate).toBe(12);
    expect((await getTenantDeliveryFeeConfig(tenantB)).perKmRate).toBe(20);
  });

  it('computes different customer fees (and therefore rider pay) for the same distance', async () => {
    const a = await getTenantDeliveryFeeConfig(tenantA);
    const b = await getTenantDeliveryFeeConfig(tenantB);
    expect(calculateDeliveryFee(3.2, a)).toBe(48); // ceil(3.2) * 12
    expect(calculateDeliveryFee(3.2, b)).toBe(80); // ceil(3.2) * 20
  });

  it('writing A\'s rate leaves B\'s fee inert', async () => {
    const { error } = await tenantDb(tenantA).update('restaurant_settings_v2', {
      delivery_rate_per_km: 15,
      updated_at: new Date().toISOString(),
    });
    expect(error).toBeNull();

    expect((await getTenantDeliveryFeeConfig(tenantA)).perKmRate).toBe(15);
    expect((await getTenantDeliveryFeeConfig(tenantB)).perKmRate).toBe(20);
    expect(calculateDeliveryFee(3.2, await getTenantDeliveryFeeConfig(tenantB))).toBe(80);
  });
});
