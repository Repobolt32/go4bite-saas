import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';

// Live proofs for join_batch (owner pairs a held order A with an unassigned
// ready order B). The vitest action tests mock this RPC; these exercise the
// real SQL transaction: happy path, rollback atomicity, the 2-active cap, and
// two owners racing for the same B. Skipped when no DB is configured.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const isDBConfigured =
  supabaseUrl &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder';

describe.skipIf(!isDBConfigured)('Batch RPC: join_batch', () => {
  let admin: SupabaseClient;
  const riderIds: string[] = [];
  const orderIds: string[] = [];
  const batchIds: string[] = [];
  const tag = `JBRPC${Date.now().toString(36)}`;

  beforeAll(() => {
    admin = createClient(supabaseUrl, serviceKey);
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds);
    if (batchIds.length > 0) await admin.from('batches').delete().in('id', batchIds);
    for (const rid of riderIds) {
      await admin.from('riders').delete().eq('id', rid);
    }
  });

  async function makeRider(suffix: string): Promise<string> {
    const { data, error } = await admin
      .from('riders')
      .insert({
        name: `TEST JB ${tag} ${suffix}`,
        phone: `90001${suffix}-${tag}`,
        username: `test_jb_${tag}_${suffix}`,
        password_hash: 'x',
        is_active: true,
        is_online: true,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`rider setup failed: ${error?.message}`);
    riderIds.push(data.id);
    return data.id;
  }

  async function makeOrder(
    riderId: string | null,
    suffix: string,
    status: string,
    lat: number,
    lng: number,
    distKm: number,
  ): Promise<string> {
    const { data, error } = await admin
      .from('orders')
      .insert({
        customer_name: `TEST JB ${tag} ${suffix}`,
        customer_phone: '9000000000',
        delivery_address: `TEST JB address ${suffix}`,
        payment_method: 'cod',
        total_amount: 100,
        items: [{ name: 'TEST', quantity: 1, price: 100 }],
        order_status: status,
        rider_id: riderId,
        lat,
        lng,
        distance_km: distKm,
        duration_seconds: 300,
        prep_deadline: '2099-01-01T00:00:00.000Z',
        friendly_id: `TEST-${tag}-${suffix}`,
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
      p_created_by: 'jb-rpc-test',
    };
  }

  async function batchIdOf(orderId: string): Promise<string | null> {
    const { data } = await admin
      .from('orders')
      .select('batch_id')
      .eq('id', orderId)
      .single();
    return (data?.batch_id as string | null) ?? null;
  }

  async function batchRow(batchId: string) {
    const { data } = await admin
      .from('batches')
      .select('id, rider_id, trip_distance_km')
      .eq('id', batchId);
    return data ?? [];
  }

  it('merges a held A with an unassigned ready B, assigning stop indexes and audit row', async () => {
    const riderId = await makeRider('61');
    const a = await makeOrder(riderId, 'A61', 'preparing', 24.8, 85.02, 1.5);
    const b = await makeOrder(null, 'B61', 'ready', 24.806, 85.026, 2.2);
    const batchId = randomUUID();
    batchIds.push(batchId);

    const { error } = await admin.rpc('join_batch', rpcArgs(batchId, a, b, riderId, 2.0));
    expect(error).toBeNull();

    const { data: rows } = await admin
      .from('orders')
      .select('id, batch_id, batch_index, rider_id, rider_phone, rider_earning')
      .in('id', [a, b]);
    expect(rows).toHaveLength(2);
    const byId = new Map((rows ?? []).map((r) => [r.id as string, r]));
    expect(byId.get(a)!.batch_id).toBe(batchId);
    expect(byId.get(a)!.batch_index).toBe(1);
    expect(Number(byId.get(a)!.rider_earning)).toBe(20);
    expect(byId.get(b)!.batch_id).toBe(batchId);
    expect(byId.get(b)!.batch_index).toBe(2);
    expect(byId.get(b)!.rider_id).toBe(riderId);
    expect(byId.get(b)!.rider_phone).toBe('9000000000');
    expect(Number(byId.get(b)!.rider_earning)).toBe(25);

    const audit = await batchRow(batchId);
    expect(audit).toHaveLength(1);
    expect(audit[0].rider_id).toBe(riderId);
    expect(Number(audit[0].trip_distance_km)).toBe(2.0);
  });

  it('rolls back atomically when B is claimed between read and RPC', async () => {
    const riderId = await makeRider('62');
    const otherRiderId = await makeRider('62o');
    const a = await makeOrder(riderId, 'A62', 'preparing', 24.8, 85.02, 1.5);
    const b = await makeOrder(otherRiderId, 'B62', 'ready', 24.806, 85.026, 2.2);
    const batchId = randomUUID();
    batchIds.push(batchId);

    const { error } = await admin.rpc('join_batch', rpcArgs(batchId, a, b, riderId, 2.0));
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/join_batch: order B .* not eligible/);

    expect(await batchIdOf(a)).toBeNull();
    expect(await batchIdOf(b)).toBeNull();
    expect(await batchRow(batchId)).toHaveLength(0);

    const { data: bRow } = await admin
      .from('orders')
      .select('rider_id')
      .eq('id', b)
      .single();
    expect(bRow!.rider_id).toBe(otherRiderId);
  });

  it('rejects the join when the rider already holds 2 active orders', async () => {
    const riderId = await makeRider('63');
    const a = await makeOrder(riderId, 'A63', 'preparing', 24.8, 85.02, 1.5);
    await makeOrder(riderId, 'C63', 'preparing', 24.81, 85.03, 1.6);
    const b = await makeOrder(null, 'B63', 'ready', 24.806, 85.026, 2.2);
    const batchId = randomUUID();
    batchIds.push(batchId);

    const { error } = await admin.rpc('join_batch', rpcArgs(batchId, a, b, riderId, 2.0));
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/rider already at batch cap/);

    expect(await batchIdOf(a)).toBeNull();
    expect(await batchIdOf(b)).toBeNull();
    expect(await batchRow(batchId)).toHaveLength(0);
  });

  it('rejects a non held/ready A without partial state', async () => {
    const riderId = await makeRider('64');
    const a = await makeOrder(riderId, 'A64', 'confirmed', 24.8, 85.02, 1.5);
    const b = await makeOrder(null, 'B64', 'ready', 24.806, 85.026, 2.2);
    const batchId = randomUUID();
    batchIds.push(batchId);

    const { error } = await admin.rpc('join_batch', rpcArgs(batchId, a, b, riderId, 2.0));
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/join_batch: order A .* not eligible/);

    expect(await batchIdOf(a)).toBeNull();
    expect(await batchIdOf(b)).toBeNull();
    expect(await batchRow(batchId)).toHaveLength(0);
  });

  it('rejects a delay-gate violation without partial state', async () => {
    const riderId = await makeRider('65');
    const a = await makeOrder(riderId, 'A65', 'preparing', 24.8, 85.02, 1.5);
    const b = await makeOrder(null, 'B65', 'ready', 24.806, 85.026, 2.2);
    const batchId = randomUUID();
    batchIds.push(batchId);

    const { error } = await admin.rpc('join_batch', {
      ...rpcArgs(batchId, a, b, riderId, 2.0),
      p_promise_min_stop2: 8,
    });
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/batch_delay_rule_failed: stop-2 misses promise/);

    expect(await batchIdOf(a)).toBeNull();
    expect(await batchIdOf(b)).toBeNull();
    expect(await batchRow(batchId)).toHaveLength(0);
  });

  it('lets exactly one of two concurrent combines claim the same B', async () => {
    const rider1 = await makeRider('66a');
    const rider2 = await makeRider('66b');
    const a1 = await makeOrder(rider1, 'A66a', 'preparing', 24.8, 85.02, 1.5);
    const a2 = await makeOrder(rider2, 'A66b', 'preparing', 24.79, 85.01, 1.4);
    const b = await makeOrder(null, 'B66', 'ready', 24.806, 85.026, 2.2);
    const batch1 = randomUUID();
    const batch2 = randomUUID();
    batchIds.push(batch1, batch2);

    const [r1, r2] = await Promise.all([
      admin.rpc('join_batch', rpcArgs(batch1, a1, b, rider1, 2.0)),
      admin.rpc('join_batch', rpcArgs(batch2, a2, b, rider2, 2.0)),
    ]);
    const failures = [r1.error, r2.error].filter((e) => e !== null);
    expect(failures).toHaveLength(1);

    const bBatch = await batchIdOf(b);
    expect([batch1, batch2]).toContain(bBatch);

    const winner = bBatch === batch1 ? a1 : a2;
    const loser = winner === a1 ? a2 : a1;
    expect(await batchIdOf(winner)).toBe(bBatch);
    expect(await batchIdOf(loser)).toBeNull();

    const rows = [...(await batchRow(batch1)), ...(await batchRow(batch2))];
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(bBatch);
  }, 60000);
});
