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

const TAG = `ZZ-RAPIDO-COD-${Date.now().toString().slice(-8)}`;
const STALE = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();

describe.skipIf(!isDBConfigured)('auto_complete_stuck_orders settles COD (live)', () => {
  let admin: SupabaseClient;
  let tenantId = '';
  const orderIds: string[] = [];

  beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey);
    const { data: tenant } = await admin.from('restaurants').select('id').limit(1).maybeSingle();
    tenantId = (tenant as { id: string } | null)?.id ?? '';
  });

  afterAll(async () => {
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds);
  });

  async function seed(override: Record<string, unknown> = {}): Promise<string> {
    const { data, error } = await admin
      .from('orders')
      .insert({
        customer_name: TAG,
        customer_phone: '9000000002',
        delivery_address: 'rapido cod settlement test',
        items: [{ id: 'i1', name: 'Dish', price: 100, quantity: 1 }],
        total_amount: 120,
        delivery_fee: 20,
        discount_amount: 0,
        order_status: 'out_for_delivery',
        payment_method: 'cod',
        payment_status: 'pending',
        rapido_booked_at: new Date().toISOString(),
        rider_started_at: STALE,
        pickup_otp_verified_at: STALE,
        lat: 24.79,
        lng: 85.01,
        distance_km: 2,
        restaurant_id: tenantId,
        ...override,
      })
      .select('id')
      .single();
    expect(error).toBeNull();
    const id = (data as { id: string }).id;
    orderIds.push(id);
    return id;
  }

  it('marks a stale Rapido COD order delivered AND paid, and leaves an online order payment untouched', async () => {
    if (!tenantId) return;
    const codId = await seed();
    const onlineId = await seed({ payment_method: 'online', payment_status: 'pending' });

    const { error } = await admin.rpc('auto_complete_stuck_orders', {
      p_restaurant_id: tenantId,
    });
    expect(error).toBeNull();

    const { data } = await admin
      .from('orders')
      .select('id, order_status, payment_status, delivered_at, auto_completed_at')
      .in('id', [codId, onlineId]);
    const byId = new Map(
      ((data ?? []) as Array<{ id: string }>).map((row) => [row.id, row]),
    );

    const cod = byId.get(codId) as
      | { order_status: string; payment_status: string; delivered_at: string | null; auto_completed_at: string | null }
      | undefined;
    expect(cod).toBeDefined();
    expect(cod!.order_status).toBe('delivered');
    expect(cod!.payment_status).toBe('paid');
    expect(cod!.delivered_at).not.toBeNull();
    expect(cod!.auto_completed_at).not.toBeNull();

    const online = byId.get(onlineId) as { order_status: string; payment_status: string } | undefined;
    expect(online).toBeDefined();
    expect(online!.order_status).toBe('delivered');
    expect(online!.payment_status).toBe('pending');
  });
});
