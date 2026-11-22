import { describe, it, expect, afterAll, vi } from 'vitest';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { getRiderLocationForOrder } from '@/app/actions/trackActions';
import { signCustomerSession } from '@/lib/auth';
import bcrypt from 'bcryptjs';

const sessionCookie = vi.hoisted(() => ({ token: '' }));
const tenantRef = vi.hoisted(() => ({ id: '' }));

vi.mock('@/lib/tenant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tenant')>();
  return { ...actual, requireTenantId: async () => tenantRef.id };
});

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'customer_session' && sessionCookie.token
        ? { value: sessionCookie.token }
        : undefined,
  }),
}));

describe('VC1 — Reader never returns a mixed position/time pair (covers P2+P3)', () => {
  const TAG = `vc1_${Date.now()}`;
  let riderId: string;
  let orderId: string;

  it('returns position and locationTs atomically from the riders row', async () => {
    const v2 = { lat: 24.789, lng: 85.012 };
    const t2 = new Date('2026-10-12T12:00:00.000Z').toISOString();
    const t1 = new Date('2026-10-12T11:00:00.000Z').toISOString();

    // 1. Seed rider with current_location = v2, location_updated_at = t2
    const { data: rider, error: riderErr } = await supabaseAdmin
      .from('riders')
      .insert({
        name: `Rider_${TAG}`,
        phone: `999${TAG.slice(-7)}`,
        username: `rider_${TAG}`,
        password_hash: await bcrypt.hash('secret123', 10),
        is_active: true,
        is_online: true,
        current_location: v2,
        location_updated_at: t2,
      })
      .select('id')
      .single();

    expect(riderErr).toBeNull();
    riderId = rider!.id;

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the VC1 fixture');
    const { data: deploymentTenant, error: tenantError } = await supabaseAdmin
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyTenantId)
      .single();
    if (tenantError || !deploymentTenant) {
      throw new Error(`Deployment tenant not found: ${tenantError?.message}`);
    }
    tenantRef.id = deploymentTenant.id;

    // 2. Seed order linked to rider
    const { data: order, error: orderErr } = await supabaseAdmin
      .from('orders')
      .insert({
        customer_name: `Customer_${TAG}`,
        customer_phone: '9000000000',
        delivery_address: 'VC1 Address',
        payment_method: 'cod',
        total_amount: 100,
        items: [{ name: 'Test Food', price: 100, quantity: 1 }],
        order_status: 'out_for_delivery',
        pickup_otp_verified_at: new Date().toISOString(),
        rider_id: riderId,
        restaurant_id: tenantRef.id,
      })
      .select('id')
      .single();

    expect(orderErr).toBeNull();
    orderId = order!.id;
    sessionCookie.token = await signCustomerSession('9000000000', [orderId]);

    // 3. Seed a stale rider_locations row with created_at = t1 (simulating failed insert residue)
    const { error: histErr } = await supabaseAdmin
      .from('rider_locations')
      .insert({
        rider_id: riderId,
        location: { lat: 24.111, lng: 85.111 },
        created_at: t1,
        restaurant_id: tenantRef.id,
      });

    expect(histErr).toBeNull();

    // 4. Call reader action
    const res = await getRiderLocationForOrder(orderId);

    // VC1 assertion: locationTs must equal t2 (from riders.location_updated_at), NOT t1 (from rider_locations)
    expect(res).not.toBeNull();
    expect(res?.riderId).toBe(riderId);
    expect(res?.location).toEqual(v2);
    expect(res?.locationTs).toBe(t2);
  });

  afterAll(async () => {
    if (orderId) {
      await supabaseAdmin.from('orders').delete().eq('id', orderId);
    }
    if (riderId) {
      await supabaseAdmin.from('rider_locations').delete().eq('rider_id', riderId);
      await supabaseAdmin.from('riders').delete().eq('id', riderId);
    }
  });
});
