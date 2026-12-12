import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { isDBConfigured, makeAdmin, provisionTenant, tenantTag } from './tenancy/tenant-helpers';

// B5 + S2-10 verification: the RPC ITSELF raises on bad delay-gate inputs and
// on a missing/wrong tenant membership via direct service-role calls. Vitest
// mocks cover the app layer only — these prove the SQL second gate. Skip-if-no-DB.
const TAG = tenantTag();

describe.skipIf(!isDBConfigured)('Batch RPC guards: join_batch_held_pair', () => {
  let admin: SupabaseClient;
  let tenantA = '';
  let tenantB = '';
  const riderIds: string[] = [];
  const orderIds: string[] = [];
  const batchIds: string[] = [];

  beforeAll(async () => {
    admin = makeAdmin();
    tenantA = await provisionTenant(admin, `${TAG}a`, 'S2-10 Held A');
    tenantB = await provisionTenant(admin, `${TAG}b`, 'S2-10 Held B');
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    for (const b of batchIds) {
      await admin.from('batches').delete().eq('id', b);
    }
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds);
    for (const rid of riderIds) {
      await admin.from('rider_memberships').delete().eq('rider_id', rid);
      await admin.from('riders').delete().eq('id', rid);
    }
  });

  async function makeRider(suffix: string, restaurantId: string): Promise<string> {
    const { data, error } = await admin
      .from('riders')
      .insert({
        name: `TEST B5 ${TAG} ${suffix}`,
        phone: `90000${suffix}-${TAG}`,
        username: `test_b5_${TAG}_${suffix}`,
        password_hash: 'x',
        is_active: true,
        is_online: true,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`rider setup failed: ${error?.message}`);
    riderIds.push(data.id);

    const membership = await admin
      .from('rider_memberships')
      .insert({ rider_id: data.id, restaurant_id: restaurantId, status: 'active' })
      .select('id')
      .single();
    if (membership.error) throw new Error(`membership setup failed: ${membership.error.message}`);
    return data.id;
  }

  async function makeOrder(
    riderId: string,
    suffix: string,
    lat: number,
    lng: number,
    distKm: number,
    restaurantId: string,
  ): Promise<string> {
    const { data, error } = await admin
      .from('orders')
      .insert({
        customer_name: `TEST B5 ${TAG} ${suffix}`,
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
        friendly_id: `TEST-${TAG}-${suffix}`,
        restaurant_id: restaurantId,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`order setup failed: ${error?.message}`);
    orderIds.push(data.id);
    return data.id;
  }

  function rpcArgs(batchId: string, a: string, b: string, riderId: string, tripKm: number) {
    return {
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
      p_trip_dead_miles: 0,
      p_created_by: 'b5-test',
    };
  }

  it('merges an eligible same-direction pair with shared batch_id + audit row', async () => {
    const riderId = await makeRider('53', tenantA);
    const a = await makeOrder(riderId, 'A53', 24.8, 85.02, 1.5, tenantA);
    const b = await makeOrder(riderId, 'B53', 24.806, 85.026, 2.2, tenantA);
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

  it('S2-10: rejects an A+B held pair from different restaurants', async () => {
    const riderId = await makeRider('56', tenantA);
    const a = await makeOrder(riderId, 'A56', 24.8, 85.02, 1.5, tenantA);
    const b = await makeOrder(riderId, 'B56', 24.806, 85.026, 2.2, tenantB);
    const { error } = await admin.rpc(
      'join_batch_held_pair',
      rpcArgs(randomUUID(), a, b, riderId, 2.0),
    );
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/different restaurants/i);
  });

  it('S2-10: rejects a rider who is not an active member of the order tenant', async () => {
    const riderId = await makeRider('57', tenantB);
    const a = await makeOrder(riderId, 'A57', 24.8, 85.02, 1.5, tenantA);
    const b = await makeOrder(riderId, 'B57', 24.806, 85.026, 2.2, tenantA);
    const { error } = await admin.rpc(
      'join_batch_held_pair',
      rpcArgs(randomUUID(), a, b, riderId, 2.0),
    );
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/not an active member/i);
  });

  it('raises on NULL delay-gate input (fail closed)', async () => {
    const riderId = await makeRider('54', tenantA);
    const a = await makeOrder(riderId, 'A54', 24.8, 85.02, 1.5, tenantA);
    const b = await makeOrder(riderId, 'B54', 24.806, 85.026, 2.2, tenantA);
    const { error } = await admin.rpc('join_batch_held_pair', {
      ...rpcArgs(randomUUID(), a, b, riderId, 2.0),
      p_batched_eta_min_stop2: null,
    });
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/batch_delay_rule_failed: missing delay-gate inputs/);
  });

  it('raises when stop-2 misses promise', async () => {
    const riderId = await makeRider('55', tenantA);
    const a = await makeOrder(riderId, 'A55', 24.8, 85.02, 1.5, tenantA);
    const b = await makeOrder(riderId, 'B55', 24.806, 85.026, 2.2, tenantA);
    const { error } = await admin.rpc(
      'join_batch_held_pair',
      { ...rpcArgs(randomUUID(), a, b, riderId, 2.0), p_promise_min_stop2: 8 },
    );
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/batch_delay_rule_failed: stop-2 misses promise/);
  });
});
