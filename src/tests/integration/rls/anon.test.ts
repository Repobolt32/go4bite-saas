import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';

// RLS lockdown verification (anon REST client, live DB).
//
// Ground truth: supabase/migrations/20260909000000_consolidated_rls_lockdown.sql
//   * Public catalog tables: anon SELECT open, writes service_role only.
//   * PII / financial / operational tables: service_role only. Clients read
//     via Server Actions — never via anon REST.
//   * Narrow anon views (orders_tracking, orders_broadcast, riders_tracking):
//     anon reads revoked (BUG-039). PII/GPS never exposed.
//
// RLS-deny semantics matter for the assertions below: a denied SELECT is
// either grant-level (`error` truthy, e.g. PostgREST `42501` permission
// denied after 20260919000004_revoke_anon_broad_grants) or RLS-empty
// (`error: null` with zero rows). So read-denial = `error !== null ||
// data.length === 0`. A denied write returns 4xx, so write-denial =
// `error` truthy. Asserting only one side would let the opposite failure
// mode slip through.
//
// Seeds are TAG-prefixed and swept in afterAll (same pattern as the E2E
// specs). Deleting the rider cascades rider_locations + rider_settlements.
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

describe.skipIf(!isDBConfigured)('RLS lockdown: anon client', () => {
  let admin: SupabaseClient;
  let anon: SupabaseClient;
  let riderId = '';
  let orderId = '';
  let batchId = '';
  let seededLocationId = '';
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
    if (tenantError || !tenant) throw new Error(`seed tenant: ${tenantError?.message}`);
    tenantId = tenant.id as string;

    const { data: rider, error: riderError } = await admin
      .from('riders')
      .insert({
        name: `${TAG}_RA`,
        phone: `9997${TAG.slice(-4)}`,
        username: `${TAG}_ra`.toLowerCase(),
        password_hash: await bcrypt.hash('test123', 10),
        is_active: true,
        is_online: false,
        total_settled: 0,
      })
      .select('id')
      .single();
    if (riderError || !rider) throw new Error(`seed rider: ${riderError?.message}`);
    riderId = rider.id as string;

    // rider_settlements has a composite FK to rider_memberships (P3 schema).
    const { error: membershipError } = await admin.from('rider_memberships').insert({
      restaurant_id: tenantId,
      rider_id: riderId,
      status: 'active',
    });
    if (membershipError) throw new Error(`seed membership: ${membershipError.message}`);

    const { data: order, error: orderError } = await admin
      .from('orders')
      .insert({
        customer_name: `${TAG}_ORD`,
        customer_phone: `91111${TAG.slice(-5)}`,
        delivery_address: 'RLS Test Address, Test City',
        payment_method: 'cod',
        total_amount: 250,
        order_status: 'ready',
        rider_earning: 45,
        distance_km: 3.07,
        lat: 24.807,
        lng: 85.022,
        friendly_id: `${TAG}-ORD`,
        items: [{ name: 'RLS Thali', quantity: 1, price: 250 }],
        rider_id: riderId,
        restaurant_id: tenantId,
      })
      .select('id')
      .single();
    if (orderError || !order) throw new Error(`seed order: ${orderError?.message}`);
    orderId = order.id as string;

    const { error: settlementError } = await admin.from('rider_settlements').insert({
      rider_id: riderId,
      restaurant_id: tenantId,
      week_start: '2026-09-07',
      week_end: '2026-09-13',
      total_deliveries: 3,
      total_earnings: 135,
      total_amount: 135,
    });
    if (settlementError) throw new Error(`seed settlement: ${settlementError.message}`);

    const { data: location, error: locationError } = await admin
      .from('rider_locations')
      .insert({
        rider_id: riderId,
        restaurant_id: tenantId,
        // Live table carries NOT NULL lat/lng alongside the JSONB (drift vs
        // the 20260508 migration, which lists only `location`).
        lat: 24.807,
        lng: 85.022,
        location: { lat: 24.807, lng: 85.022 },
      })
      .select('id')
      .single();
    if (locationError || !location)
      throw new Error(`seed location: ${locationError?.message}`);
    seededLocationId = location.id as string;

    // Canary: the anon key must be alive. A permission-denied response also
    // proves liveness (a dead key answers 401 "Invalid API key"), whether the
    // DB is at the pre-M8 catalog-read posture or the M8 lockdown. Only
    // non-privilege failures abort the suite.
    const canary = await anon.from('menu_items').select('id').limit(1);
    if (canary.error && canary.error.code !== '42501')
      throw new Error(`anon client not usable (canary failed): ${canary.error.message}`);

    const { data: batch, error: batchError } = await admin
      .from('batches')
      .insert({
        rider_id: riderId,
        restaurant_id: tenantId,
        rider_phone: `9997${TAG.slice(-4)}`,
        order_ids: [orderId],
        stop_order: [orderId],
        status: 'active',
      })
      .select('id')
      .single();
    if (batchError || !batch) throw new Error(`seed batch: ${batchError?.message}`);
    batchId = batch.id as string;
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    if (batchId) await admin.from('batches').delete().eq('id', batchId);
    await admin.from('orders').delete().eq('id', orderId);
    // rider_settlements.rider_id is ON DELETE RESTRICT (HUNT-M12), and
    // orders/batches.rider_id are RESTRICT too, so those rows must go before
    // the rider. rider_locations.rider_id is ON DELETE CASCADE — deleted
    // explicitly here as well so the fixture never leaks rows mid-test.
    if (riderId) {
      await admin.from('rider_settlements').delete().eq('rider_id', riderId);
      await admin.from('rider_locations').delete().eq('rider_id', riderId);
      await admin.from('riders').delete().eq('id', riderId);
    }

    const { count: ordersLeft } = await admin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .ilike('customer_name', `${TAG}%`);
    const { count: ridersLeft } = await admin
      .from('riders')
      .select('id', { count: 'exact', head: true })
      .eq('id', riderId);
    const { count: batchesLeft } = await admin
      .from('batches')
      .select('id', { count: 'exact', head: true })
      .eq('id', batchId);
    expect(ordersLeft || 0).toBe(0);
    expect(ridersLeft || 0).toBe(0);
    expect(batchesLeft || 0).toBe(0);
  });

  describe('public catalog stays readable', () => {
    it('should let anon read menu_items', async () => {
      const { error } = await anon.from('menu_items').select('id').limit(1);
      expect(error).toBeNull();
    });

    it('should let anon read categories, offers, restaurants, settings', async () => {
      for (const table of [
        'categories',
        'offers',
        'restaurants',
        'app_settings',
        'restaurant_settings',
        'addon_groups',
        'items',
        'taxes',
      ]) {
        const { error } = await anon.from(table).select('id').limit(1);
        expect(error, table).toBeNull();
      }
    });
  });

  describe('PII / financial / operational tables stay invisible', () => {
    it('should return zero order rows to anon while the row exists', async () => {
      const oracle = await admin.from('orders').select('id').eq('id', orderId);
      expect(oracle.data?.length).toBe(1);
      const { data, error } = await anon.from('orders').select('id').eq('id', orderId);
      // Denial is either grant-level (42501 permission denied, after the
      // BUG-039 REVOKE ALL) or RLS-empty (error:null, zero rows). Both are
      // valid denials; the oracle above proves the row exists.
      expect(error !== null || (data?.length ?? 0) === 0, `orders: ${error?.message}`).toBe(true);
      expect(data?.length ?? 0).toBe(0);
    });

    it('should return zero rider rows to anon (MVP public-read policy stays dropped)', async () => {
      const oracle = await admin.from('riders').select('id').eq('id', riderId);
      expect(oracle.data?.length).toBe(1);
      const { data, error } = await anon.from('riders').select('id').eq('id', riderId);
      expect(error !== null || (data?.length ?? 0) === 0, `riders: ${error?.message}`).toBe(true);
      expect(data?.length ?? 0).toBe(0);
    });

    it('should hide rider_settlements and batches from anon', async () => {
      const checks: Array<[string, string, string]> = [
        ['rider_settlements', 'rider_id', riderId],
        ['batches', 'id', batchId],
      ];
      for (const [table, col, val] of checks) {
        const oracle = await admin.from(table).select('id').eq(col, val);
        expect(oracle.data?.length, `${table} oracle`).toBeGreaterThan(0);
        const { data, error } = await anon.from(table).select('id').eq(col, val);
        expect(error !== null || (data?.length ?? 0) === 0, `${table}: ${error?.message}`).toBe(true);
        expect(data?.length ?? 0, table).toBe(0);
      }
    });

    it('should deny anon rider_locations dot history (P1: no GPS surveillance)', async () => {
      const oracle = await admin
        .from('rider_locations')
        .select('id, lat, lng')
        .eq('rider_id', riderId);
      expect(oracle.error).toBeNull();
      expect(oracle.data?.length ?? 0).toBeGreaterThan(0);

      const { data, error } = await anon
        .from('rider_locations')
        .select('id, lat, lng')
        .eq('rider_id', riderId);
      // Grant-level denial (42501) or RLS-empty are both valid; the oracle
      // above proves the row exists and anon still sees zero.
      expect(error !== null || (data?.length ?? 0) === 0, `rider_locations: ${error?.message}`).toBe(true);
      expect(data?.length ?? 0).toBe(0);
    });

    it('should return zero rows for order_items, customers, payments, delivery_assignments', async () => {
      for (const table of ['order_items', 'customers', 'payments', 'delivery_assignments']) {
        const { data, error } = await anon.from(table).select('id').limit(1);
        expect(error, table).toBeNull();
        expect(data?.length, table).toBe(0);
      }
    });
  });

  describe('anon writes stay denied', () => {
    it('should reject anon order inserts (no anonymous order injection)', async () => {
      const { error } = await anon.from('orders').insert({
        customer_name: `${TAG}_SPAM`,
        restaurant_id: tenantId,
        customer_phone: '9000000000',
        delivery_address: 'spam',
        payment_method: 'cod',
        total_amount: 1,
        items: [],
      });
      expect(error).not.toBeNull();
      // Broken-RLS cleanup: remove the injected row if the insert went through.
      await admin.from('orders').delete().ilike('customer_name', `${TAG}_SPAM`);
    });

    it('should reject anon rider_locations inserts (fake-GPS incident stays fixed)', async () => {
      const { error } = await anon.from('rider_locations').insert({
        rider_id: riderId,
        restaurant_id: tenantId,
        location: { lat: 0, lng: 0 },
      });
      expect(error).not.toBeNull();
      // Broken-RLS cleanup: drop any non-seed locations for the test rider.
      await admin
        .from('rider_locations')
        .delete()
        .eq('rider_id', riderId)
        .neq('id', seededLocationId);
    });

    it('should reject anon rider self-registration and updates', async () => {
      const insert = await anon.from('riders').insert({
        name: `${TAG}_SELF`,
        phone: `9996${TAG.slice(-4)}`,
        username: `${TAG}_self`.toLowerCase(),
        password_hash: 'x',
      });
      expect(insert.error).not.toBeNull();
      await admin.from('riders').delete().eq('username', `${TAG}_self`.toLowerCase());

      // No-op write (same value): provokes the permission check with zero
      // damage even if RLS were broken. NOTE: RLS-denied UPDATEs return
      // success with ZERO rows touched (not 403), so denial ⟺ error OR
      // zero rows — while the oracle above proves the row exists.
      const oracle = await admin.from('riders').select('is_active').eq('id', riderId).single();
      expect(oracle.data, 'oracle rider must exist').not.toBeNull();
      const update = await anon
        .from('riders')
        .update({ is_active: oracle.data?.is_active ?? false })
        .eq('id', riderId);
      if (!update.error) expect(update.data?.length ?? 0).toBe(0);
    });

    it('should reject anon settings updates and catalog writes', async () => {
      const settings = await admin.from('restaurant_settings').select('id, is_online').limit(1);
      if ((settings.data?.length || 0) > 0) {
        const row = settings.data![0] as { id: string; is_online: boolean };
        const attempt = await anon
          .from('restaurant_settings')
          .update({ is_online: row.is_online })
          .eq('id', row.id);
        if (!attempt.error) expect(attempt.data?.length ?? 0).toBe(0);
      }
      const item = await admin.from('menu_items').select('id, name').limit(1).single();
      if (item.data) {
        const attempt = await anon
          .from('menu_items')
          .update({ name: (item.data as { name: string }).name })
          .eq('id', (item.data as { id: string }).id);
        if (!attempt.error) expect(attempt.data?.length ?? 0).toBe(0);
      }
    });
  });

  describe('narrow anon views are revoked (BUG-039)', () => {
    // 20260919000001 revokes anon SELECT on orders_tracking;
    // 20260919000004 revokes it on orders_broadcast and riders_tracking.
    // No production reader or realtime subscriber uses these views.
    it('should deny anon reads on every tracking view', async () => {
      for (const view of ['orders_tracking', 'orders_broadcast', 'riders_tracking']) {
        const { data, error } = await anon.from(view).select('*').limit(1);
        // Revoked grant -> error; a surviving grant would return rows.
        expect(error !== null || (data?.length ?? 0) === 0, view).toBe(true);
      }
    });

    it('should not expose customer PII through any view', async () => {
      for (const view of ['orders_tracking', 'orders_broadcast']) {
        const { data, error } = await anon.from(view).select('customer_phone').limit(1);
        expect(error !== null || (data?.length ?? 0) === 0, view).toBe(true);
      }
    });

    it('should not expose delivery_address or rider GPS through any view', async () => {
      const addr = await anon.from('orders_tracking').select('delivery_address').limit(1);
      expect(addr.error !== null || (addr.data?.length ?? 0) === 0).toBe(true);
      const gps = await anon.from('riders_tracking').select('current_location').limit(1);
      expect(gps.error !== null || (gps.data?.length ?? 0) === 0).toBe(true);
    });
  });
});
