import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isDBConfigured, makeAdmin, provisionTenant, seedCatalog, tenantTag } from './tenant-helpers';

// REPORT §E2 rows 2-3: an admin on tenant A must not read or mutate tenant B's
// order through the real server actions (not just the tenantDb gate).
const tenantRef = vi.hoisted(() => ({ id: '' }));

vi.mock('@/lib/tenant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tenant')>();
  return { ...actual, requireTenantId: async () => tenantRef.id };
});

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return { ...actual, verifyAdminSession: async () => ({ success: true }) };
});

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

const tag = tenantTag();
const slugA = `zz-oa-a-${tag}`;
const slugB = `zz-oa-b-${tag}`;

async function createOrder(
  admin: SupabaseClient,
  tenantId: string,
  menuItemId: string,
  label: string
): Promise<string> {
  const { data, error } = await admin.rpc('create_order_with_items', {
    p_restaurant_id: tenantId,
    p_order: {
      customer_name: `${tag} ${label}`,
      customer_phone: `9${Date.now().toString().slice(-9)}`,
      delivery_address: `${tag} Street 1`,
      items: [{ id: menuItemId, name: `${label} Dish`, price: 111, quantity: 1 }],
      total_amount: 111,
      payment_method: 'cod',
      payment_status: 'pending',
      order_status: 'confirmed',
      lat: 24.79,
      lng: 85.01,
    },
    p_items: [{ menu_item_id: menuItemId, price_at_order: 111, quantity: 1 }],
  });
  if (error || !data) throw new Error(`create order failed: ${error?.message}`);
  return data as string;
}

describe.skipIf(!isDBConfigured)('multi-tenant order action isolation (live)', () => {
  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let orderA: string;
  let orderB: string;

  beforeAll(async () => {
    admin = makeAdmin();
    tenantA = await provisionTenant(admin, slugA, `${tag} A`);
    tenantB = await provisionTenant(admin, slugB, `${tag} B`);
    const seededA = await seedCatalog(admin, tenantA, `${tag} A`);
    const seededB = await seedCatalog(admin, tenantB, `${tag} B`);
    orderA = await createOrder(admin, tenantA, seededA.itemId, 'A');
    orderB = await createOrder(admin, tenantB, seededB.itemId, 'B');
  });

  afterAll(async () => {
    if (!isDBConfigured || !admin) return;
    const tenants = [tenantA, tenantB];
    for (const table of [
      'rider_offer_rejections',
      'dish_ratings',
      'order_pickup_otps',
      'order_return_otps',
      'order_returns',
      'payments',
      'delivery_assignments',
      'order_items',
      'orders',
      'batches',
      'customers',
    ]) {
      await admin.from(table).delete().in('restaurant_id', tenants);
    }
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', tenants);
    await admin.from('offers').delete().in('restaurant_id', tenants);
    await admin.from('menu_items').delete().in('restaurant_id', tenants);
    await admin.from('categories').delete().in('restaurant_id', tenants);
    await admin.from('restaurants').delete().in('id', tenants);

    const { count } = await admin
      .from('restaurants')
      .select('id', { count: 'exact', head: true })
      .in('id', tenants);
    expect(count ?? -1).toBe(0);
  });

  it('A admin cannot read B order, but can read its own', async () => {
    const { getAdminOrderById } = await import('@/app/actions/adminActions');

    tenantRef.id = tenantA;
    await expect(getAdminOrderById(orderB)).resolves.toBeNull();
    const own = await getAdminOrderById(orderA);
    expect(own?.id).toBe(orderA);
  }, 20000);

  it('A admin cannot mutate B order, but can mutate its own', async () => {
    const { updateOrderStatus } = await import('@/app/actions/adminActions');

    tenantRef.id = tenantA;
    const denied = await updateOrderStatus(orderB, 'preparing');
    expect(denied.success).toBe(false);
    expect(denied.error).toBe('Order not found');

    const { data: untouched } = await admin
      .from('orders')
      .select('order_status')
      .eq('id', orderB)
      .single();
    expect(untouched?.order_status).toBe('confirmed');

    tenantRef.id = tenantA;
    const allowed = await updateOrderStatus(orderA, 'preparing');
    expect(allowed.success).toBe(true);

    const { data: updated } = await admin
      .from('orders')
      .select('order_status')
      .eq('id', orderA)
      .single();
    expect(updated?.order_status).toBe('preparing');
  }, 20000);
});
