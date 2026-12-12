import { describe, it, expect, afterAll } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { provisionTenant, tenantTag } from './tenancy/tenant-helpers';

const TAG = `tracking-rpc-${Date.now()}`;
let riderId: string | null = null;
let tenantId: string | null = null;
let orderId: string | null = null;
let readyOrderId: string | null = null;

describe('record_rider_location RPC (live DB)', () => {
  it('stamps rider presence, history, and the active order trip fields in one call', async () => {
    const { data: rider, error: riderError } = await supabaseAdmin
      .from('riders')
      .insert({
        username: `${TAG}-user`,
        phone: `${TAG.slice(-10)}`,
        password_hash: 'x',
        name: TAG,
        is_active: true,
      })
      .select('id')
      .single();
    expect(riderError).toBeNull();
    riderId = rider?.id ?? null;
    expect(riderId).toBeTruthy();

    // S2-11: the writer RPC is tenant-aware and asserts the rider's active
    // membership, so seed one tenant and keep both orders inside it.
    tenantId = await provisionTenant(
      supabaseAdmin as unknown as SupabaseClient,
      `${tenantTag()}-tracking`,
      TAG,
    );
    const { error: membershipError } = await supabaseAdmin
      .from('rider_memberships')
      .insert({ rider_id: riderId, restaurant_id: tenantId, status: 'active' });
    expect(membershipError).toBeNull();

    const { data: order, error: orderError } = await supabaseAdmin
      .from('orders')
      .insert({
        restaurant_id: tenantId,
        customer_name: TAG,
        customer_phone: '9999999999',
        delivery_address: 'test address',
        items: [],
        total_amount: 100,
        payment_method: 'cod',
        order_status: 'out_for_delivery',
        pickup_otp_verified_at: new Date().toISOString(),
        rider_id: riderId,
        lat: 24.8,
        lng: 85.02,
      })
      .select('id')
      .single();
    expect(orderError).toBeNull();
    orderId = order?.id ?? null;
    expect(orderId).toBeTruthy();

    const { error: rpcError } = await supabaseAdmin.rpc('record_rider_location', {
      p_restaurant_id: tenantId as string,
      p_rider_id: riderId as string,
      p_lat: 24.79,
      p_lng: 85.01,
      p_order_stamps: [{ order_id: orderId, eta_minutes: 33 }],
    });
    expect(rpcError).toBeNull();

    const { data: riderRow } = await supabaseAdmin
      .from('riders')
      .select('current_location, location_updated_at')
      .eq('id', riderId as string)
      .single();
    expect(riderRow?.current_location).toEqual({ lat: 24.79, lng: 85.01 });
    expect(riderRow?.location_updated_at).toBeTruthy();

    const { data: history } = await supabaseAdmin
      .from('rider_locations')
      .select('id, lat, lng, restaurant_id')
      .eq('rider_id', riderId as string);
    expect(history?.length ?? 0).toBeGreaterThan(0);
    expect(history?.[0].lat).toBeCloseTo(24.79, 4);
    expect(history?.[0].restaurant_id).toBe(tenantId);

    const { data: orderRow } = await supabaseAdmin
      .from('orders')
      .select('latest_lat, latest_lng, last_location_timestamp, eta_minutes, eta_last_updated')
      .eq('id', orderId as string)
      .single();
    expect(orderRow?.latest_lat).toBeCloseTo(24.79, 4);
    expect(orderRow?.latest_lng).toBeCloseTo(85.01, 4);
    expect(orderRow?.last_location_timestamp).toBeTruthy();
    expect(orderRow?.eta_minutes).toBe(33);
    expect(orderRow?.eta_last_updated).toBeTruthy();
  });

  it('does not stamp a non-active order even if its id is passed in stamps', async () => {
    const { data: readyOrder, error: readyError } = await supabaseAdmin
      .from('orders')
      .insert({
        restaurant_id: tenantId,
        customer_name: TAG,
        customer_phone: '9999999999',
        delivery_address: 'test address',
        items: [],
        total_amount: 100,
        payment_method: 'cod',
        order_status: 'ready',
        rider_id: riderId,
        lat: 24.81,
        lng: 85.03,
      })
      .select('id')
      .single();
    expect(readyError).toBeNull();
    readyOrderId = readyOrder?.id ?? null;
    expect(readyOrderId).toBeTruthy();

    const { error: rpcError } = await supabaseAdmin.rpc('record_rider_location', {
      p_restaurant_id: tenantId as string,
      p_rider_id: riderId as string,
      p_lat: 24.79,
      p_lng: 85.01,
      p_order_stamps: [
        { order_id: orderId, eta_minutes: 33 },
        { order_id: readyOrderId, eta_minutes: 5 },
      ],
    });
    expect(rpcError).toBeNull();

    const { data: readyRow } = await supabaseAdmin
      .from('orders')
      .select('latest_lat, latest_lng, eta_minutes')
      .eq('id', readyOrderId as string)
      .single();
    expect(readyRow?.latest_lat).toBeNull();
    expect(readyRow?.eta_minutes).toBeNull();

    const { data: activeRow } = await supabaseAdmin
      .from('orders')
      .select('eta_minutes')
      .eq('id', orderId as string)
      .single();
    expect(activeRow?.eta_minutes).toBe(33);
  });

  it('survives two rapid writes, ending on the latest dot and eta', async () => {
    const { count: before } = await supabaseAdmin
      .from('rider_locations')
      .select('id', { count: 'exact', head: true })
      .eq('rider_id', riderId as string);

    const first = await supabaseAdmin.rpc('record_rider_location', {
      p_restaurant_id: tenantId as string,
      p_rider_id: riderId as string,
      p_lat: 24.79,
      p_lng: 85.01,
      p_order_stamps: [{ order_id: orderId, eta_minutes: 33 }],
    });
    const second = await supabaseAdmin.rpc('record_rider_location', {
      p_restaurant_id: tenantId as string,
      p_rider_id: riderId as string,
      p_lat: 24.795,
      p_lng: 85.012,
      p_order_stamps: [{ order_id: orderId, eta_minutes: 31 }],
    });
    expect(first.error).toBeNull();
    expect(second.error).toBeNull();

    const { count: after } = await supabaseAdmin
      .from('rider_locations')
      .select('id', { count: 'exact', head: true })
      .eq('rider_id', riderId as string);
    expect(after).toBe((before ?? 0) + 2);

    const { data: orderRow } = await supabaseAdmin
      .from('orders')
      .select('latest_lat, latest_lng, eta_minutes')
      .eq('id', orderId as string)
      .single();
    expect(orderRow?.latest_lat).toBeCloseTo(24.795, 4);
    expect(orderRow?.latest_lng).toBeCloseTo(85.012, 4);
    expect(orderRow?.eta_minutes).toBe(31);
  });
});

afterAll(async () => {
  if (orderId) await supabaseAdmin.from('orders').delete().eq('id', orderId);
  if (readyOrderId) await supabaseAdmin.from('orders').delete().eq('id', readyOrderId);
  if (riderId) {
    await supabaseAdmin.from('rider_locations').delete().eq('rider_id', riderId);
    await supabaseAdmin.from('rider_memberships').delete().eq('rider_id', riderId);
    await supabaseAdmin.from('riders').delete().eq('id', riderId);
  }
  if (tenantId) await supabaseAdmin.from('restaurants').delete().eq('id', tenantId);
});
