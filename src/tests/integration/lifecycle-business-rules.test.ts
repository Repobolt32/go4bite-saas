import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';

// Order-lifecycle hardening (live DB): pickup-OTP isolation, the hard
// cancelled->delivered guard trigger, and the stale-returns force-close RPC.
//
// Ground truth migrations:
//   20261018000000_lifecycle_pickup_otp.sql   (order_status CHECK + order_pickup_otps, RLS service_role)
//   20261018000100_lifecycle_cancellation.sql (trg_block_deliver_cancelled)
//   20261018000200_lifecycle_order_returns.sql (order_returns + force_close_stale_returns)
//
// Seeds are TAG-prefixed and swept in afterAll (same pattern as
// settlement-atomic.test.ts / order-total-guard.test.ts).
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
const isDBConfigured =
  supabaseUrl && !supabaseUrl.includes('your-project') && serviceKey !== '' && serviceKey !== 'placeholder';

const TAG = `ZZ-LIFECYCLE-${Date.now().toString().slice(-8)}`;

let tenantId = '';

const orderPayload = (override: Record<string, unknown> = {}) => ({
  customer_name: `${TAG}_C`,
  customer_phone: '9000000001',
  delivery_address: 'verify address, Test City',
  items: [{ id: 'i1', name: 'Dish', price: 200, quantity: 1 }],
  total_amount: 240,
  delivery_fee: 40,
  discount_amount: 0,
  payment_method: 'online',
  payment_status: 'paid',
  order_status: 'confirmed',
  lat: 24.79,
  lng: 85.01,
  distance_km: 3,
  restaurant_id: tenantId,
  ...override,
});

describe.skipIf(!isDBConfigured)('order lifecycle hardening (live)', () => {
  let admin: SupabaseClient;
  let anon: SupabaseClient;
  let riderId = '';
  const orderIds: string[] = [];
  const returnOrderIds: string[] = [];

  beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey);
    anon = createClient(supabaseUrl, anonKey || serviceKey);

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the lifecycle fixtures');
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

  async function seedRider(suffix: string): Promise<string> {
    const { data, error } = await admin
      .from('riders')
      .insert({
        name: `${TAG}_${suffix}`,
        phone: `9998${TAG.slice(-4)}${suffix}`,
        username: `${TAG}_${suffix}`.toLowerCase(),
        password_hash: await bcrypt.hash('test123', 10),
        is_active: true,
        is_online: true,
      })
      .select('id')
      .single();
    expect(error).toBeNull();
    return (data as { id: string }).id;
  }

  async function seedOrder(override: Record<string, unknown> = {}): Promise<string> {
    const { data, error } = await admin
      .from('orders')
      .insert(orderPayload(override))
      .select('id')
      .single();
    expect(error).toBeNull();
    const id = (data as { id: string }).id;
    orderIds.push(id);
    return id;
  }

  it('BR-A2: order_pickup_otps is never exposed to the rider/customer anon client', async () => {
    const orderId = await seedOrder({ order_status: 'awaiting_pickup_otp' });
    const { error: otpErr } = await admin.from('order_pickup_otps').insert({
      order_id: orderId,
      restaurant_id: tenantId,
      otp_code: '123456',
      attempts: 0,
      expires_at: new Date(Date.now() + 180_000).toISOString(),
    });
    expect(otpErr).toBeNull();

    // orders.* must not leak the code: no otp_code-style column, and no column
    // holds the issued code value. `awaiting_pickup_otp_at` is a timestamp and
    // is intentionally safe.
    const { data: row, error: readErr } = await admin
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .single();
    expect(readErr).toBeNull();
    const rowObj = row as Record<string, unknown>;
    expect(Object.keys(rowObj).filter((k) => /otp_code|^pickup_otp$/i.test(k))).toEqual([]);
    expect(Object.values(rowObj).some((v) => v === '123456')).toBe(false);

    // Anon REST read of the dedicated table is denied (grant-level error) or
    // RLS-empty (error null + zero rows). Either side proves non-exposure.
    const anonRead = await anon.from('order_pickup_otps').select('order_id');
    expect(anonRead.error !== null || (anonRead.data ?? []).length === 0).toBe(true);
  });

  it('BR-A1: an unknown order status is rejected by the CHECK constraint', async () => {
    const { error } = await admin
      .from('orders')
      .insert(orderPayload({ order_status: 'picked_up' }))
      .select('id')
      .single();
    expect(error).not.toBeNull();
  });

  it('BR-C1: a cancelled order can never be flipped to delivered', async () => {
    const orderId = await seedOrder({ order_status: 'cancelled', cancelled_by: 'admin' });

    const { error } = await admin
      .from('orders')
      .update({ order_status: 'delivered', delivered_at: new Date().toISOString() })
      .eq('id', orderId);

    expect(error).not.toBeNull();
    const blob = `${error?.message ?? ''} ${error?.details ?? ''} ${error?.hint ?? ''}`;
    expect(blob).toMatch(/cannot be marked delivered/i);

    const { data: after } = await admin.from('orders').select('order_status').eq('id', orderId).single();
    expect((after as { order_status: string }).order_status).toBe('cancelled');
  });

  it('BR-C2: force_close_stale_returns closes stale rows and leaves fresh ones pending', async () => {
    riderId = await seedRider('R1');

    const staleOrder = await seedOrder({ order_status: 'cancelled', rider_id: riderId });
    const freshOrder = await seedOrder({ order_status: 'cancelled', rider_id: riderId });
    returnOrderIds.push(staleOrder, freshOrder);

    const staleCreatedAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { error: insErr1 } = await admin.from('order_returns').insert({
      order_id: staleOrder,
      restaurant_id: tenantId,
      rider_id: riderId,
      status: 'pending',
      return_leg_earning: 20,
      created_at: staleCreatedAt,
    });
    const { error: insErr2 } = await admin.from('order_returns').insert({
      order_id: freshOrder,
      restaurant_id: tenantId,
      rider_id: riderId,
      status: 'pending',
      return_leg_earning: 15,
    });
    expect(insErr1).toBeNull();
    expect(insErr2).toBeNull();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: closed, error: rpcErr } = await admin.rpc('force_close_stale_returns' as any, {
      p_restaurant_id: tenantId,
      p_timeout_minutes: 20,
    });
    expect(rpcErr).toBeNull();
    expect(Number(closed)).toBeGreaterThanOrEqual(1);

    const { data: rows } = await admin
      .from('order_returns')
      .select('order_id, status')
      .in('order_id', [staleOrder, freshOrder]);
    const byOrder = new Map((rows as Array<{ order_id: string; status: string }>).map((r) => [r.order_id, r.status]));
    expect(byOrder.get(staleOrder)).toBe('force_closed');
    expect(byOrder.get(freshOrder)).toBe('pending');
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    const svc = createClient(supabaseUrl, serviceKey);
    if (returnOrderIds.length > 0) await svc.from('order_returns').delete().in('order_id', returnOrderIds);
    if (orderIds.length > 0) {
      await svc.from('order_returns').delete().in('order_id', orderIds);
      await svc.from('order_pickup_otps').delete().in('order_id', orderIds);
      await svc.from('order_items').delete().in('order_id', orderIds);
      await svc.from('orders').delete().in('id', orderIds);
    }
    if (riderId) await svc.from('riders').delete().eq('id', riderId);

    const { count } = await svc
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('customer_name', `${TAG}_C`);
    expect(count ?? -1).toBe(0);
  });
});
