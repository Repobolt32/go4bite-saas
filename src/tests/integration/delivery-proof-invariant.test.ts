import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';

// VC-5.2: the DB must reject out_for_delivery rows without recorded pickup
// proof (20261028000000_delivery_proof_backfill.sql). Without this, deliver_order
// refuses the row forever and the rider sees "delivery proof missing".
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const isDBConfigured =
  supabaseUrl &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder';

const TAG = `VC52${Date.now().toString().slice(-6)}`;

describe.skipIf(!isDBConfigured)('VC-5.2 delivery-proof invariant (DB)', () => {
  let admin: SupabaseClient;
  let riderId = '';
  let tenantId = '';
  const orderIds: string[] = [];

  beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey);

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the delivery-proof fixture');
    const { data: tenant, error: tenantError } = await admin
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyTenantId)
      .single();
    if (tenantError || !tenant) throw new Error(`seed tenant: ${tenantError?.message}`);
    tenantId = tenant.id as string;

    const { data: rider, error } = await admin
      .from('riders')
      .insert({
        name: `${TAG}_Rider`,
        phone: `9994${TAG.slice(-4)}`,
        username: `${TAG}_rider`.toLowerCase(),
        password_hash: await bcrypt.hash('test123', 10),
        is_active: true,
        is_online: true,
      })
      .select('id')
      .single();
    if (error || !rider) throw new Error(`seed rider: ${error?.message}`);
    riderId = rider.id as string;

    // Representative fixture: a delivery rider holds an active membership.
    const { error: membershipError } = await admin.from('rider_memberships').insert({
      restaurant_id: tenantId,
      rider_id: riderId,
      status: 'active',
    });
    if (membershipError) throw new Error(`seed membership: ${membershipError.message}`);
  });

  afterAll(async () => {
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds);
    if (riderId) await admin.from('riders').delete().eq('id', riderId);
  });

  function orderRow(overrides: Record<string, unknown>) {
    return {
      customer_name: `${TAG}_C`,
      customer_phone: '9000000052',
      delivery_address: 'Invariant Lane, Test City',
      payment_method: 'cod',
      total_amount: 100,
      items: [{ name: 'Invariant Dish', price: 100, quantity: 1 }],
      rider_id: riderId,
      restaurant_id: tenantId,
      ...overrides,
    };
  }

  it('rejects out_for_delivery without pickup proof', async () => {
    const { error } = await admin
      .from('orders')
      .insert(orderRow({ order_status: 'out_for_delivery' }))
      .select('id')
      .single();

    expect(error).not.toBeNull();
    expect(`${error?.message} ${error?.details ?? ''}`).toMatch(
      /orders_out_for_delivery_requires_proof|check constraint/i,
    );
  });

  it('accepts out_for_delivery with pickup proof', async () => {
    const { data, error } = await admin
      .from('orders')
      .insert(
        orderRow({
          order_status: 'out_for_delivery',
          pickup_otp_verified_at: new Date().toISOString(),
        }),
      )
      .select('id')
      .single();

    expect(error).toBeNull();
    expect(data?.id).toBeTruthy();
    orderIds.push(data!.id as string);
  });
});
