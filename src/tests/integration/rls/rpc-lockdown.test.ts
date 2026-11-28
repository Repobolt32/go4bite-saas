import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import bcrypt from 'bcryptjs';

// RPC lockdown verification: SECURITY DEFINER functions called AS ANON.
// A DEFINER function bypasses RLS by design, so the ONLY thing standing
// between an anonymous caller and the write is the REVOKE. join_batch and
// join_batch_held_pair were revoked (20260910/11/12) — these tests pin that.
// increment_rider_settlement, deliver_order and create_order_with_items were
// NOT revoked: the tests below assert the secure posture (denial) and
// therefore FAIL against the current live DB, with the oracle reads proving
// the impact. That red is the vulnerability report, not a bad test.
//
// Behavioral proofs mutate ONLY seeded TAG rows, swept in afterAll.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  '';
const isDBConfigured =
  supabaseUrl &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder' &&
  anonKey !== '' &&
  !anonKey.includes('your-anon-key');

const TAG = `E2ERLS${Date.now().toString().slice(-6)}`;

// PostgREST answers a revoked function with 404 (hides existence), a policy
// denial with 403. Anything outside this matcher (e.g. "fetch failed") is a
// test-infra problem and must fail loudly, not pass as "denied".
const DENIAL = /denied|not found|permission|unauthorized|forbidden/i;
function denialText(err: unknown): string {
  const e = err as { message?: string; details?: string; hint?: string; code?: string };
  return [e?.message, e?.details, e?.hint, e?.code].filter(Boolean).join(' | ');
}

describe.skipIf(!isDBConfigured)('RPC lockdown: anon caller', () => {
  let admin: SupabaseClient;
  let anon: SupabaseClient;
  let riderId = '';
  let orderId = '';
  let tenantId = '';

  beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey);
    anon = createClient(supabaseUrl, anonKey);

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the RLS fixtures');
    const { data: tenant, error: tenantError } = await admin
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyTenantId)
      .single();
    if (tenantError || !tenant) {
      throw new Error(`seed tenant: ${tenantError?.message}`);
    }
    tenantId = tenant.id as string;

    const { data: rider, error: riderError } = await admin
      .from('riders')
      .insert({
        name: `${TAG}_RB`,
        phone: `9995${TAG.slice(-4)}`,
        username: `${TAG}_rb`.toLowerCase(),
        password_hash: await bcrypt.hash('test123', 10),
        is_active: true,
        is_online: true,
        total_settled: 0,
        total_earnings: 0,
        total_deliveries: 0,
      })
      .select('id')
      .single();
    if (riderError || !rider) throw new Error(`seed rider: ${riderError?.message}`);
    riderId = rider.id as string;

    const { data: order, error: orderError } = await admin
      .from('orders')
      .insert({
        customer_name: `${TAG}_OFD`,
        customer_phone: `92222${TAG.slice(-5)}`,
        delivery_address: 'RLS OFD Address, Test City',
        payment_method: 'cod',
        total_amount: 300,
        order_status: 'out_for_delivery',
        pickup_otp_verified_at: new Date().toISOString(),
        rider_earning: 45,
        distance_km: 2.5,
        lat: 24.807,
        lng: 85.022,
        friendly_id: `${TAG}-OFD`,
        items: [{ name: 'RLS OFD Thali', quantity: 1, price: 300 }],
        rider_id: riderId,
        restaurant_id: tenantId,
      })
      .select('id')
      .single();
    if (orderError || !order) throw new Error(`seed order: ${orderError?.message}`);
    orderId = order.id as string;

    // Canary: the anon key must be alive. A permission-denied response also
    // proves liveness (a dead key answers 401 "Invalid API key"), whether the
    // DB is at the pre-M8 catalog-read posture or the M8 lockdown. Only
    // non-privilege failures abort the suite.
    const canary = await anon.from('menu_items').select('id').limit(1);
    if (canary.error && canary.error.code !== '42501')
      throw new Error(`anon client not usable (canary failed): ${canary.error.message}`);
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    await admin.from('order_items').delete().eq('order_id', orderId);
    await admin.from('orders').delete().ilike('customer_name', `${TAG}%`);
    if (riderId) await admin.from('riders').delete().eq('id', riderId);

    const { count: ordersLeft } = await admin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .ilike('customer_name', `${TAG}%`);
    const { count: ridersLeft } = await admin
      .from('riders')
      .select('id', { count: 'exact', head: true })
      .eq('id', riderId);
    expect(ordersLeft || 0).toBe(0);
    expect(ridersLeft || 0).toBe(0);
  });

  describe('revoked batch RPCs stay revoked', () => {
    it('should deny anon join_batch calls', async () => {
      const { error } = await anon.rpc('join_batch', {
        p_restaurant_id: tenantId,
        p_batch_id: randomUUID(),
        p_order_a_id: randomUUID(),
        p_order_b_id: randomUUID(),
        p_rider_id: randomUUID(),
        p_rider_phone: '9000000000',
        p_stop_order: [],
        p_earning_a: 40,
        p_earning_b: 40,
        p_trip_km: 5,
        p_batched_eta_min_stop2: 10,
        p_solo_eta_min_stop2: 5,
        p_promise_min_stop2: 15,
        p_trip_dead_miles: 1,
        p_created_by: 'anon-probe',
      });
      expect(error, 'join_batch must stay revoked from anon').not.toBeNull();
      expect(denialText(error)).toMatch(DENIAL);
    });

    it('should deny anon join_batch_held_pair calls', async () => {
      const { error } = await anon.rpc('join_batch_held_pair', {
        p_restaurant_id: tenantId,
        p_batch_id: randomUUID(),
        p_order_a_id: randomUUID(),
        p_order_b_id: randomUUID(),
        p_rider_id: randomUUID(),
        p_rider_phone: '9000000000',
        p_stop_order: [],
        p_earning_a: 40,
        p_earning_b: 40,
        p_trip_km: 5,
        p_batched_eta_min_stop2: 10,
        p_solo_eta_min_stop2: 5,
        p_promise_min_stop2: 15,
        p_trip_dead_miles: 1,
        p_created_by: 'anon-probe',
      });
      expect(error, 'join_batch_held_pair must stay revoked from anon').not.toBeNull();
      expect(denialText(error)).toMatch(DENIAL);
    });
  });

  describe('settlement + delivery RPCs must not be world-executable', () => {
    it('should deny anon increment_rider_settlement (settlement inflation)', async () => {
      const before = await admin
        .from('riders')
        .select('total_settled')
        .eq('id', riderId)
        .single();
      const { error } = await anon.rpc('increment_rider_settlement', {
        p_rider_id: riderId,
        p_amount: 1,
      });
      const after = await admin.from('riders').select('total_settled').eq('id', riderId).single();
      // Oracle FIRST so a red run prints the inflation as evidence (0 → 1).
      expect(Number(after.data?.total_settled)).toBe(Number(before.data?.total_settled));
      expect(error, 'increment_rider_settlement must deny anon').not.toBeNull();
    });

    it('should deny anon deliver_order (anonymous delivery + earnings credit)', async () => {
      const beforeOrder = await admin
        .from('orders')
        .select('order_status')
        .eq('id', orderId)
        .single();
      const beforeRider = await admin
        .from('riders')
        .select('total_earnings')
        .eq('id', riderId)
        .single();
      const { error } = await anon.rpc('deliver_order', {
        p_restaurant_id: tenantId,
        p_order_id: orderId,
        p_rider_id: riderId,
        p_rider_earning: 999,
      });
      const afterOrder = await admin.from('orders').select('order_status').eq('id', orderId).single();
      const afterRider = await admin
        .from('riders')
        .select('total_earnings')
        .eq('id', riderId)
        .single();
      // Oracle FIRST so a red run prints the corruption as evidence.
      expect(afterOrder.data?.order_status).toBe(beforeOrder.data?.order_status);
      expect(Number(afterRider.data?.total_earnings)).toBe(
        Number(beforeRider.data?.total_earnings),
      );
      expect(error, 'deliver_order must deny anon').not.toBeNull();
    });

    it('should deny anon create_order_with_items (anonymous order spam)', async () => {
      const { data, error } = await anon.rpc('create_order_with_items', {
        p_restaurant_id: tenantId,
        p_order: {
          customer_name: `${TAG}_RPCSPAM`,
          customer_phone: '9000000000',
          delivery_address: 'RPC spam address',
          items: [{ name: 'X', quantity: 1, price: 1 }],
          total_amount: 1,
          payment_method: 'cod',
          payment_status: 'pending',
          order_status: 'confirmed',
          lat: 24.8,
          lng: 85.0,
          distance_km: 1,
          duration_seconds: 600,
          discount_amount: 0,
          delivery_fee: 0,
          applied_offers: null,
        },
        p_items: [],
      });
      // Broken-open cleanup FIRST (the created row is live until deleted),
      // then assert — afterAll TAG sweep is the backstop.
      if (data) {
        await admin.from('orders').delete().eq('id', data as string);
      }
      await admin.from('orders').delete().ilike('customer_name', `${TAG}_RPCSPAM`);
      expect(data ?? null, 'anon created a live order').toBeNull();
      expect(error, 'create_order_with_items must deny anon').not.toBeNull();
    });

    it.skip('auto_reject_expired_orders has no anon-click test by design', () => {
      // No-arg idempotent sweep: calling it as anon would process REAL expired
      // orders on live. Grant posture must be reviewed in SQL, not probed here.
    });
  });

  describe('purge_old_rider_locations is locked down (HUNT-018)', () => {
    const oldTs = () => new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString();

    async function seedOldLocation(tag: string): Promise<void> {
      const { error } = await admin.from('rider_locations').insert({
        rider_id: riderId,
        restaurant_id: tenantId,
        lat: 24.8,
        lng: 85.0,
        created_at: oldTs(),
        location: { tag },
      });
      if (error) throw new Error(`seed old location: ${error.message}`);
    }

    async function taggedCount(tag: string): Promise<number> {
      const { data, error } = await admin
        .from('rider_locations')
        .select('id')
        .filter('location->>tag', 'eq', tag);
      if (error) throw new Error(`count tagged locations: ${error.message}`);
      return data?.length ?? 0;
    }

    async function sweepTag(tag: string): Promise<void> {
      await admin.from('rider_locations').delete().filter('location->>tag', 'eq', tag);
    }

    it('should deny anon purge_old_rider_locations calls (fixture row untouched)', async () => {
      const tag = `${TAG}_PURGE_ANON`;
      await seedOldLocation(tag);
      try {
        const { error } = await anon.rpc('purge_old_rider_locations');
        // Oracle FIRST: the tagged >30d row must survive an anon call.
        expect(await taggedCount(tag)).toBe(1);
        expect(error, 'purge_old_rider_locations must deny anon').not.toBeNull();
        expect(denialText(error)).toMatch(DENIAL);
      } finally {
        await sweepTag(tag);
        expect(await taggedCount(tag)).toBe(0);
      }
    });

    it('service role purge succeeds and removes only the tagged stale row', async () => {
      const tag = `${TAG}_PURGE_SVC`;
      await seedOldLocation(tag);
      try {
        const { data, error } = await admin.rpc('purge_old_rider_locations');
        expect(error).toBeNull();
        expect(Number(data)).toBeGreaterThanOrEqual(1);
        expect(await taggedCount(tag)).toBe(0);
      } finally {
        await sweepTag(tag);
        expect(await taggedCount(tag)).toBe(0);
      }
    });
  });
});
