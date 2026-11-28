import { describe, it, expect, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import bcrypt from 'bcryptjs';

// HUNT-007: an offline rider's join_batch attempt must fail at the DB layer
// with rider/order rows unchanged. Tagged fixture only; swept in afterAll.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const isDBConfigured =
  supabaseUrl && !supabaseUrl.includes('your-project') && serviceKey !== '' && serviceKey !== 'placeholder';

const TAG = `ZZ-VERIFY-H007-${Date.now()}`;
let admin: SupabaseClient;
let riderId = '';
const orderIds: string[] = [];

describe.skipIf(!isDBConfigured)('HUNT-007 offline batch backstop (live)', () => {
  it('rejects an offline rider join with rows unchanged', async () => {
    admin = createClient(supabaseUrl, serviceKey);

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the HUNT-007 fixture');
    const { data: tenant, error: tenantError } = await admin
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyTenantId)
      .single();
    if (tenantError || !tenant) throw new Error(`seed tenant: ${tenantError?.message}`);
    const tenantId = tenant.id as string;

    const { data: rider, error: riderError } = await admin
      .from('riders')
      .insert({
        name: `${TAG}_R`,
        phone: `9996${TAG.slice(-5)}`,
        username: `${TAG}_r`.toLowerCase(),
        password_hash: await bcrypt.hash('test123', 10),
        is_active: true,
        is_online: false,
        total_settled: 0,
        total_earnings: 0,
        total_deliveries: 0,
      })
      .select('id')
      .single();
    expect(riderError).toBeNull();
    riderId = (rider as { id: string }).id;

    // join_batch requires an active membership in the tenant (P3); the offline
    // backstop is the orders trigger, which runs after this gate.
    const { error: membershipError } = await admin.from('rider_memberships').insert({
      restaurant_id: tenantId,
      rider_id: riderId,
      status: 'active',
    });
    expect(membershipError).toBeNull();

    async function makeOrder(suffix: string, lat: number, lng: number, rider: string | null) {
      const { data, error } = await admin
        .from('orders')
        .insert({
          customer_name: `${TAG}_${suffix}`,
          customer_phone: '9000000001',
          delivery_address: 'verify addr',
          payment_method: 'cod',
          total_amount: 100,
          items: [{ name: 'X', quantity: 1, price: 100 }],
          order_status: 'ready',
          rider_id: rider,
          restaurant_id: tenantId,
          lat,
          lng,
          distance_km: 1.5,
        })
        .select('id')
        .single();
      expect(error).toBeNull();
      orderIds.push((data as { id: string }).id);
      return (data as { id: string }).id;
    }

    const a = await makeOrder('A', 24.8, 85.02, riderId);
    const b = await makeOrder('B', 24.806, 85.026, null);
    const batchId = randomUUID();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await admin.rpc('join_batch' as any, {
      p_restaurant_id: tenantId,
      p_batch_id: batchId,
      p_order_a_id: a,
      p_order_b_id: b,
      p_rider_id: riderId,
      p_rider_phone: '9000000001',
      p_stop_order: [a, b],
      p_earning_a: 20,
      p_earning_b: 25,
      p_trip_km: 2.0,
      p_batched_eta_min_stop2: 10,
      p_solo_eta_min_stop2: 5,
      p_promise_min_stop2: 15,
      p_trip_dead_miles: 2,
      p_created_by: 'h007-test',
    });
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/offline/i);

    const { data: rows } = await admin.from('orders').select('id, batch_id').in('id', [a, b]);
    for (const row of (rows as Array<{ batch_id: string | null }>) ?? []) {
      expect(row.batch_id).toBeNull();
    }
  }, 60000);

  afterAll(async () => {
    if (!isDBConfigured) return;
    const svc = createClient(supabaseUrl, serviceKey);
    if (orderIds.length > 0) await svc.from('orders').delete().in('id', orderIds);
    if (riderId) {
      await svc.from('rider_settlements').delete().eq('rider_id', riderId);
      await svc.from('riders').delete().eq('id', riderId);
    }
    const { count: rc } = await svc.from('riders').select('id', { count: 'exact', head: true }).eq('id', riderId || '00000000-0000-0000-0000-000000000000');
    expect(rc ?? -1).toBe(0);
  });
});
