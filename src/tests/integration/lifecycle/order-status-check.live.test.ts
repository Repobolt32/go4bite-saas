import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const isDBConfigured =
  supabaseUrl &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder';

const TAG = `ZZ-ORDER-STATUS-${Date.now().toString().slice(-8)}`;

describe.skipIf(!isDBConfigured)('orders_order_status_check (live)', () => {
  let admin: SupabaseClient;
  const ids: string[] = [];

  beforeAll(() => {
    admin = createClient(supabaseUrl, serviceKey);
  });

  afterAll(async () => {
    if (ids.length > 0) await admin.from('orders').delete().in('id', ids);
  });

  it('rejects the retired awaiting_pickup_otp value', async () => {
    const { data, error } = await admin
      .from('orders')
      .insert({
        customer_name: TAG,
        customer_phone: '9000000003',
        delivery_address: 'status check test',
        items: [],
        total_amount: 100,
        payment_method: 'cod',
        payment_status: 'pending',
        order_status: 'awaiting_pickup_otp',
        lat: 24.79,
        lng: 85.01,
        distance_km: 2,
      })
      .select('id')
      .single();

    if (data) ids.push((data as { id: string }).id);
    expect(error).not.toBeNull();
    expect(`${error?.message ?? ''} ${error?.details ?? ''}`).toMatch(/orders_order_status_check/i);
  });
});
