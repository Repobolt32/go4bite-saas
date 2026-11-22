import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isDBConfigured, makeAdmin, provisionTenant, seedCatalog, tenantTag } from './tenant-helpers';
import { tenantDb } from '@/lib/tenantDb';

const tag = tenantTag();
const slugA = `zz-o-a-${tag}`;
const slugB = `zz-o-b-${tag}`;
const phoneShared = `9${Date.now().toString().slice(-9)}`;

function orderPayload(tenantId: string, idempotencyKey: string, phone: string) {
  return {
    customer_name: `${tag} Customer`,
    customer_phone: phone,
    delivery_address: `${tag} Street 1`,
    items: [{ id: 'placeholder', name: 'placeholder', price: 111, quantity: 1 }],
    total_amount: 111,
    payment_method: 'cod',
    payment_status: 'pending',
    order_status: 'confirmed',
    lat: 24.79,
    lng: 85.01,
    idempotency_key: idempotencyKey,
    restaurant_id: tenantId,
  };
}

function orderItems(menuItemId: string) {
  return [{ menu_item_id: menuItemId, price_at_order: 111, quantity: 1 }];
}

describe.skipIf(!isDBConfigured)('multi-tenant order graph isolation (live)', () => {
  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let itemA: string;
  let itemB: string;
  let orderA: string;
  let orderB: string;

  beforeAll(async () => {
    admin = makeAdmin();
    tenantA = await provisionTenant(admin, slugA, `${tag} A`);
    tenantB = await provisionTenant(admin, slugB, `${tag} B`);

    const seededA = await seedCatalog(admin, tenantA, `${tag} A`);
    const seededB = await seedCatalog(admin, tenantB, `${tag} B`);
    itemA = seededA.itemId;
    itemB = seededB.itemId;

    const key = `${tag}-shared-key`;
    const createdA = await admin.rpc('create_order_with_items', {
      p_restaurant_id: tenantA,
      p_order: orderPayload(tenantA, key, phoneShared),
      p_items: orderItems(itemA),
    });
    const createdB = await admin.rpc('create_order_with_items', {
      p_restaurant_id: tenantB,
      p_order: orderPayload(tenantB, key, phoneShared),
      p_items: orderItems(itemB),
    });
    if (createdA.error || createdB.error) {
      throw new Error(`seed orders failed: ${createdA.error?.message ?? createdB.error?.message}`);
    }
    orderA = createdA.data as string;
    orderB = createdB.data as string;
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

  it('creates two orders for the same idempotency key in A and B', async () => {
    expect(orderA).not.toBe(orderB);

    const { data, error } = await admin
      .from('orders')
      .select('id, restaurant_id, idempotency_key')
      .in('id', [orderA, orderB]);
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
    expect(new Set(data?.map((row) => row.restaurant_id))).toEqual(new Set([tenantA, tenantB]));
  });

  it('replays the same idempotency key within one tenant', async () => {
    const replay = await admin.rpc('create_order_with_items', {
      p_restaurant_id: tenantA,
      p_order: orderPayload(tenantA, `${tag}-shared-key`, phoneShared),
      p_items: orderItems(itemA),
    });
    expect(replay.error).toBeNull();
    expect(replay.data).toBe(orderA);
  });

  it('rejects a menu item owned by another tenant', async () => {
    const cross = await admin.rpc('create_order_with_items', {
      p_restaurant_id: tenantA,
      p_order: orderPayload(tenantA, `${tag}-cross-item`, '9000000011'),
      p_items: orderItems(itemB),
    });
    expect(cross.error).not.toBeNull();
  });

  it('rejects a payload tenant that does not match p_restaurant_id', async () => {
    const mismatched = await admin.rpc('create_order_with_items', {
      p_restaurant_id: tenantA,
      p_order: orderPayload(tenantB, `${tag}-mismatch`, '9000000012'),
      p_items: orderItems(itemA),
    });
    expect(mismatched.error).not.toBeNull();
  });

  it('cannot read another tenant order through tenantDb', async () => {
    const cross = await tenantDb(tenantA).selectById('orders', orderB);
    expect(cross.error).toBeNull();
    expect(cross.data).toBeNull();

    const own = await tenantDb(tenantA).selectById('orders', orderA);
    expect(own.error).toBeNull();
    expect((own.data as { id: string } | null)?.id).toBe(orderA);
  });

  it('cannot mutate another tenant order through tenantDb', async () => {
    const cross = await tenantDb(tenantA)
      .update('orders', { order_status: 'cancelled' })
      .eq('id', orderB)
      .select('id');
    expect(cross.error).toBeNull();
    expect(cross.data ?? []).toHaveLength(0);

    const { data: untouched } = await admin
      .from('orders')
      .select('order_status')
      .eq('id', orderB)
      .single();
    expect(untouched?.order_status).toBe('confirmed');
  });

  it('scopes order_items and stamps the tenant from the RPC', async () => {
    const cross = await tenantDb(tenantA)
      .select('order_items', 'order_id, restaurant_id')
      .eq('order_id', orderB);
    expect(cross.error).toBeNull();
    expect(cross.data ?? []).toHaveLength(0);

    const own = await tenantDb(tenantA)
      .select('order_items', 'order_id, restaurant_id')
      .eq('order_id', orderA);
    expect(own.error).toBeNull();
    expect(own.data).toHaveLength(1);
    expect((own.data as Array<{ restaurant_id: string }>)[0].restaurant_id).toBe(tenantA);
  });

  it('rejects a composite FK that would mix an order and a batch across tenants', async () => {
    const { data: batchA, error: batchError } = await admin
      .from('batches')
      .insert({ restaurant_id: tenantA, status: 'pending' })
      .select('id')
      .single();
    expect(batchError).toBeNull();

    const { error } = await admin
      .from('orders')
      .update({ batch_id: batchA?.id as string })
      .eq('id', orderB);
    expect(error).not.toBeNull();
  });

  it('keeps customers per tenant for the same phone', async () => {
    const { data, error } = await admin
      .from('customers')
      .select('restaurant_id, phone, total_orders')
      .eq('phone', phoneShared)
      .in('restaurant_id', [tenantA, tenantB]);
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
    expect(new Set(data?.map((row) => row.restaurant_id))).toEqual(new Set([tenantA, tenantB]));
    expect(data?.every((row) => row.total_orders === 1)).toBe(true);
  });

  it('scopes dish ratings by tenant', async () => {
    const { error: insertError } = await tenantDb(tenantA).insert('dish_ratings', {
      order_id: orderA,
      menu_item_id: itemA,
      rating: 5,
      comment: `${tag} great`,
    });
    expect(insertError).toBeNull();

    const cross = await tenantDb(tenantB)
      .select('dish_ratings', 'order_id, rating')
      .eq('order_id', orderA);
    expect(cross.error).toBeNull();
    expect(cross.data ?? []).toHaveLength(0);

    const own = await tenantDb(tenantA)
      .select('dish_ratings', 'order_id, rating')
      .eq('order_id', orderA);
    expect(own.data).toHaveLength(1);
  });

  it('scopes pickup OTPs by tenant', async () => {
    const { error: insertError } = await tenantDb(tenantA).insert('order_pickup_otps', {
      order_id: orderA,
      otp_code: 'hashed',
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(insertError).toBeNull();

    const cross = await tenantDb(tenantB)
      .select('order_pickup_otps', 'order_id')
      .eq('order_id', orderA);
    expect(cross.data ?? []).toHaveLength(0);

    const own = await tenantDb(tenantA)
      .select('order_pickup_otps', 'order_id')
      .eq('order_id', orderA);
    expect(own.data).toHaveLength(1);
  });
});
