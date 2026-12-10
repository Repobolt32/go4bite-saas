import { describe, it, expect, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// HUNT-004: create_order_with_items must recompute total_amount server-side.
// A tampered client total (1) must be corrected to line_sum + fee - discount.
// Tagged fixture only; swept in afterAll with 0-row verification.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const isDBConfigured =
  supabaseUrl && !supabaseUrl.includes('your-project') && serviceKey !== '' && serviceKey !== 'placeholder';

const TAG = `ZZ-VERIFY-H004-${Date.now()}`;
const createdIds: string[] = [];
let admin: SupabaseClient;

async function loadTenantId(client: SupabaseClient): Promise<string> {
  const { data: tenant, error } = await client
    .from('restaurants')
    .select('id')
    .limit(1)
    .single();
  if (error || !tenant) throw new Error(`seed tenant: ${error?.message}`);
  return tenant.id as string;
}

describe.skipIf(!isDBConfigured)('HUNT-004 order total guard (live)', () => {
  it('corrects a tampered client total to the recomputed value', async () => {
    admin = createClient(supabaseUrl, serviceKey);
    const tenantId = await loadTenantId(admin);
    const p_order = {
      customer_name: TAG,
      customer_phone: '9000000001',
      delivery_address: 'verify address, Test City',
      items: [{ name: 'X', price: 100, quantity: 2 }],
      total_amount: 1,
      payment_method: 'cod',
      payment_status: 'pending',
      order_status: 'confirmed',
      lat: 24.79,
      lng: 85.0,
      delivery_fee: 45,
      discount_amount: 0,
    };
    const p_items = [{ menu_item_id: null, price_at_order: 100, quantity: 2 }];
    const { data: orderId, error } = await admin.rpc('create_order_with_items', {
      p_order,
      p_items,
      p_restaurant_id: tenantId,
    });
    expect(error).toBeNull();
    expect(orderId).toBeTruthy();
    createdIds.push(orderId as string);

    const { data: row, error: readError } = await admin
      .from('orders')
      .select('total_amount')
      .eq('id', orderId as string)
      .single();
    expect(readError).toBeNull();
    expect(Number((row as { total_amount: number }).total_amount)).toBe(245);
  });

  it('DBI-004: rejects a display-items snapshot that disagrees with the line payload', async () => {
    admin = createClient(supabaseUrl, serviceKey);
    const tenantId = await loadTenantId(admin);
    const p_order = {
      customer_name: TAG,
      customer_phone: '9000000002',
      delivery_address: 'verify address, Test City',
      items: [{ name: 'X', price: 100, quantity: 2 }],
      total_amount: 200,
      payment_method: 'cod',
      payment_status: 'pending',
      order_status: 'confirmed',
      lat: 24.79,
      lng: 85.0,
      delivery_fee: 0,
      discount_amount: 0,
    };
    const p_items = [{ menu_item_id: null, price_at_order: 150, quantity: 2 }];

    const { data: orderId, error } = await admin.rpc('create_order_with_items', {
      p_order,
      p_items,
      p_restaurant_id: tenantId,
    });
    if (orderId) createdIds.push(orderId as string);

    expect(orderId).toBeNull();
    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/do not match/i);
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    const svc = createClient(supabaseUrl, serviceKey);
    for (const id of createdIds) {
      await svc.from('order_items').delete().eq('order_id', id);
      await svc.from('orders').delete().eq('id', id);
    }
    const { count } = await svc
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('customer_name', TAG);
    expect(count ?? -1).toBe(0);
  });
});
