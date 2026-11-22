import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isDBConfigured, makeAdmin, provisionTenant, seedCatalog, tenantTag } from './tenant-helpers';

// REPORT §E2 row 4: an admin on tenant A must not be able to refund tenant B's
// payment, and must not flip B's payment_status. Uses the real initiateRefund
// path with a stubbed Razorpay client.
const tenantRef = vi.hoisted(() => ({ id: '' }));

const provider = vi.hoisted(() => ({
  fetch: vi.fn(async () => ({ amount: 24000, amount_refunded: 0 })),
  refund: vi.fn(async () => ({ id: 'rfnd_test' })),
}));

vi.mock('@/lib/tenant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tenant')>();
  return { ...actual, requireTenantId: async () => tenantRef.id };
});

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return { ...actual, verifyAdminSession: async () => ({ success: true }) };
});

vi.mock('@/lib/razorpay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/razorpay')>();
  return {
    ...actual,
    getRazorpayClient: async () => ({ payments: { fetch: provider.fetch, refund: provider.refund } }),
  };
});

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

const tag = tenantTag();
const slugA = `zz-rf-a-${tag}`;
const slugB = `zz-rf-b-${tag}`;
const paymentId = `pay_test_${tag}`;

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

describe.skipIf(!isDBConfigured)('multi-tenant refund isolation (live)', () => {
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

    // Both orders look like captured Razorpay payments.
    const { error: e1 } = await admin
      .from('orders')
      .update({ payment_status: 'paid', razorpay_payment_id: paymentId })
      .eq('id', orderA);
    if (e1) throw new Error(`seed A payment failed: ${e1.message}`);
    const { error: e2 } = await admin
      .from('orders')
      .update({ payment_status: 'paid', razorpay_payment_id: paymentId })
      .eq('id', orderB);
    if (e2) throw new Error(`seed B payment failed: ${e2.message}`);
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

  it('A cannot refund B order, and B payment stays untouched', async () => {
    const { initiateRefund } = await import('@/app/actions/ownerActions');

    tenantRef.id = tenantA;
    const denied = await initiateRefund(orderB, 10);
    expect(denied.success).toBe(false);
    expect(denied.error).toBe('Order not found');
    expect(provider.refund).not.toHaveBeenCalled();

    const { data: after } = await admin
      .from('orders')
      .select('payment_status')
      .eq('id', orderB)
      .single();
    expect(after?.payment_status).toBe('paid');
  }, 20000);

  it('B can refund its own order', async () => {
    const { initiateRefund } = await import('@/app/actions/ownerActions');

    tenantRef.id = tenantB;
    const allowed = await initiateRefund(orderB, 10);
    expect(allowed.success).toBe(true);
    expect(provider.refund).toHaveBeenCalledTimes(1);
    expect(provider.refund).toHaveBeenCalledWith(paymentId, expect.objectContaining({ amount: 1000 }));

    const { data: after } = await admin
      .from('orders')
      .select('payment_status')
      .eq('id', orderB)
      .single();
    expect(after?.payment_status).toBe('refunded');
  }, 20000);
});
