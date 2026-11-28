import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';

// B5 verification: the RPC ITSELF raises on bad delay-gate inputs via direct
// service-role calls. Vitest mocks cover the app layer only — these prove the
// SQL second gate. Skip-if-no-DB like the other integration suites.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const isDBConfigured =
  supabaseUrl &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder';

describe.skipIf(!isDBConfigured)('Batch RPC guards: join_batch_held_pair', () => {
  let admin: SupabaseClient;
  const riderIds: string[] = [];
  const batchIds: string[] = [];
  const tag = `RPC${Date.now().toString(36)}`;
  let tenantId = '';

  beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey);

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the batch fixture');
    const { data: tenant, error: tenantError } = await admin
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyTenantId)
      .single();
    if (tenantError || !tenant) {
      throw new Error(`Deployment tenant not found: ${tenantError?.message}`);
    }
    tenantId = tenant.id as string;
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    for (const b of batchIds) {
      await admin.from('batches').delete().eq('id', b);
    }
    for (const rid of riderIds) {
      await admin.from('orders').delete().eq('rider_id', rid);
      await admin.from('riders').delete().eq('id', rid);
    }
  });

  async function makeRider(suffix: string): Promise<string> {
    const { data, error } = await admin
      .from('riders')
      .insert({
        name: `TEST B5 ${tag} ${suffix}`,
        phone: `90000${suffix}-${tag}`,
        username: `test_b5_${tag}_${suffix}`,
        password_hash: 'x',
        is_active: true,
        is_online: true,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`rider setup failed: ${error?.message}`);
    riderIds.push(data.id);

    // join_batch_held_pair requires an active membership in the tenant (P3).
    const { error: membershipError } = await admin.from('rider_memberships').insert({
      restaurant_id: tenantId,
      rider_id: data.id,
      status: 'active',
    });
    if (membershipError) throw new Error(`rider membership setup failed: ${membershipError.message}`);
    return data.id;
  }

  async function makeOrder(
    riderId: string,
    suffix: string,
    lat: number,
    lng: number,
    distKm: number,
  ): Promise<string> {
    const { data, error } = await admin
      .from('orders')
      .insert({
        customer_name: `TEST B5 ${tag} ${suffix}`,
        customer_phone: '9000000000',
        delivery_address: `TEST B5 address ${suffix}`,
        payment_method: 'cod',
        total_amount: 100,
        items: [{ name: 'TEST', quantity: 1, price: 100 }],
        order_status: 'ready',
        rider_id: riderId,
        lat,
        lng,
        distance_km: distKm,
        duration_seconds: 300,
        prep_deadline: '2099-01-01T00:00:00.000Z',
        friendly_id: `TEST-${tag}-${suffix}`,
        restaurant_id: tenantId,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`order setup failed: ${error?.message}`);
    return data.id;
  }

  function rpcArgs(batchId: string, a: string, b: string, riderId: string, tripKm: number) {
    return {
      p_restaurant_id: tenantId,
      p_batch_id: batchId,
      p_order_a_id: a,
      p_order_b_id: b,
      p_rider_id: riderId,
      p_rider_phone: '9000000000',
      p_stop_order: [a, b],
      p_earning_a: 20,
      p_earning_b: 25,
      p_trip_km: tripKm,
      p_batched_eta_min_stop2: 10,
      p_solo_eta_min_stop2: 5,
      p_promise_min_stop2: 15,
      p_trip_dead_miles: 2,
      p_created_by: 'b5-test',
    };
  }

  it('merges an eligible same-direction pair with shared batch_id + audit row', async () => {
    const riderId = await makeRider('53');
    const a = await makeOrder(riderId, 'A53', 24.8, 85.02, 1.5);
    const b = await makeOrder(riderId, 'B53', 24.806, 85.026, 2.2);
    const batchId = randomUUID();
    batchIds.push(batchId);

    const { error } = await admin.rpc(
      'join_batch_held_pair',
      rpcArgs(batchId, a, b, riderId, 2.0),
    );
    expect(error).toBeNull();

    const { data: orders } = await admin
      .from('orders')
      .select('id, batch_id')
      .in('id', [a, b]);
    expect(orders).toHaveLength(2);
    expect(orders!.every((o) => o.batch_id === batchId)).toBe(true);

    const { data: audit } = await admin.from('batches').select('id').eq('id', batchId);
    expect(audit).toHaveLength(1);
  });

  it('raises on NULL delay-gate input (fail closed)', async () => {
    const riderId = await makeRider('54');
    const a = await makeOrder(riderId, 'A54', 24.8, 85.02, 1.5);
    const b = await makeOrder(riderId, 'B54', 24.806, 85.026, 2.2);
    const { error } = await admin.rpc('join_batch_held_pair', {
      ...rpcArgs(randomUUID(), a, b, riderId, 2.0),
      p_batched_eta_min_stop2: null,
    });
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/batch_delay_rule_failed: missing delay-gate inputs/);
  });

  it('raises when stop-2 misses promise', async () => {
    const riderId = await makeRider('55');
    const a = await makeOrder(riderId, 'A55', 24.8, 85.02, 1.5);
    const b = await makeOrder(riderId, 'B55', 24.806, 85.026, 2.2);
    const { error } = await admin.rpc(
      'join_batch_held_pair',
      { ...rpcArgs(randomUUID(), a, b, riderId, 2.0), p_promise_min_stop2: 8 },
    );
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/batch_delay_rule_failed: stop-2 misses promise/);
  });
});
