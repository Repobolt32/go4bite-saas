// @vitest-environment node
/**
 * S2-03 — tenant-scoped offers and solo accept (live, two tenants).
 *
 * Runs only against a throwaway Supabase configured through
 * NEXT_PUBLIC_SUPABASE_URL + a service key; skipped when no database is
 * configured. Both tenants hold a rider, a membership, and unassigned orders,
 * so an empty-database pass cannot hide a cross-tenant leak.
 *
 * Drives the real server actions at the action boundary:
 *   offers -> accept (cross-tenant refused) -> accept (solo, tenant-scoped)
 *          -> second solo accept refused -> concurrent race has one winner.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  acceptOrder,
  getOffersForRider,
  getRiderActiveOrders,
} from '@/app/actions/riderActions.server';
import {
  isDBConfigured,
  makeAdmin,
  provisionTenant,
  tenantTag,
} from '../tenancy/tenant-helpers';

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: async () => ({ success: true, session: { role: 'admin' } }),
  // The live fixture passes the rider id as the session token; the action
  // boundary still checks the token's session id against the rider param.
  verifyRiderToken: async (token: string) =>
    token
      ? {
          success: true,
          session: { id: token, name: 'Live Rider', phone: '9000000000' },
        }
      : { success: false, error: 'Unauthorized' },
  verifyRiderSession: async () => ({ success: false, error: 'Unauthorized' }),
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: () => {},
}));

interface SeededOrder {
  id: string;
  status: string;
  deliveryFee: number;
  /** Placement-frozen payout: 3 km × default ₹12 rider base rate = ₹36. */
  riderEarning: number;
}

const live = isDBConfigured;

(live ? describe : describe.skip)('S2-03 tenant-scoped offers and solo accept (live)', () => {
  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let riderA: string;
  let riderB: string;
  let riderC: string;
  let riderD: string;
  const orderIds: string[] = [];

  async function insertRider(label: string, phone: string): Promise<string> {
    const { data, error } = await admin
      .from('riders')
      .insert({
        username: `s203${label}${Date.now().toString(36)}`,
        phone,
        password_hash: 'hash',
        name: `S203 Rider ${label}`,
        is_active: true,
        is_online: true,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`seed rider ${label} failed: ${error?.message}`);
    return data.id as string;
  }

  async function joinTenant(riderId: string, restaurantId: string): Promise<void> {
    const { error } = await admin
      .from('rider_memberships')
      .insert({ rider_id: riderId, restaurant_id: restaurantId, status: 'active' });
    if (error) throw new Error(`seed membership failed: ${error.message}`);
  }

  async function insertOrder(
    restaurantId: string,
    label: string,
    status: 'preparing' | 'ready',
    deliveryFee: number,
  ): Promise<SeededOrder> {
    const { data, error } = await admin
      .from('orders')
      .insert({
        restaurant_id: restaurantId,
        customer_name: `Customer ${label}`,
        customer_phone: `98${Date.now().toString().slice(-8)}`,
        delivery_address: `Address ${label}`,
        items: [],
        total_amount: 200,
        payment_method: 'cod',
        order_status: status,
        lat: 24.79,
        lng: 85.01,
        distance_km: 3,
        duration_seconds: 600,
        prep_deadline: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
        delivery_fee: deliveryFee,
        rider_base_pay: 36,
        rider_earning: 36,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`seed order ${label} failed: ${error?.message}`);
    const id = data.id as string;
    orderIds.push(id);
    return { id, status, deliveryFee, riderEarning: 36 };
  }

  beforeAll(async () => {
    admin = makeAdmin();
    const tag = tenantTag();
    tenantA = await provisionTenant(admin, `${tag}-a`, 'S2-03 Tenant A');
    tenantB = await provisionTenant(admin, `${tag}-b`, 'S2-03 Tenant B');

    const suffix = Date.now().toString().slice(-7);
    riderA = await insertRider('a', `9${suffix}11`);
    riderB = await insertRider('b', `9${suffix}12`);
    riderC = await insertRider('c', `9${suffix}13`);
    riderD = await insertRider('d', `9${suffix}14`);
    await joinTenant(riderA, tenantA);
    await joinTenant(riderB, tenantB);
    await joinTenant(riderC, tenantA);
    await joinTenant(riderD, tenantA);
  }, 45_000);

  afterAll(async () => {
    if (!admin) return;
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds);
    await admin.from('rider_offer_rejections').delete().in('rider_id', [riderA, riderB, riderC, riderD]);
    await admin
      .from('rider_memberships')
      .delete()
      .in('rider_id', [riderA, riderB, riderC, riderD]);
    await admin.from('riders').delete().in('id', [riderA, riderB, riderC, riderD]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
  }, 45_000);

  it('offers are membership-tenant scoped, PII-free, and accept is solo and tenant-scoped', async () => {
    const orderA = await insertOrder(tenantA, 'A', 'preparing', 48);
    const orderB = await insertOrder(tenantB, 'B', 'ready', 60);

    // 1. A's rider sees only A's order, and the offer card carries no PII.
    const offersA = await getOffersForRider(riderA);
    expect(offersA.success).toBe(true);
    expect(offersA.data?.map((o) => o.id)).toEqual([orderA.id]);
    const offer = offersA.data![0] as unknown as Record<string, unknown>;
    expect(offer).not.toHaveProperty('customer_phone');
    expect(offer).not.toHaveProperty('customer_name');
    expect(offer).not.toHaveProperty('delivery_address');

    // 2. B's rider sees only B's order.
    const offersB = await getOffersForRider(riderB);
    expect(offersB.success).toBe(true);
    expect(offersB.data?.map((o) => o.id)).toEqual([orderB.id]);

    // 3. A's rider cannot accept B's order id -> "not found".
    const crossTenant = await acceptOrder(riderA, orderB.id, riderA);
    expect(crossTenant.success).toBe(false);
    expect(crossTenant.error).toBe('Order not found');

    // 4. A's rider accepts A's order; pay is the placement-frozen earning
    //    (₹36 base), never the ₹48 customer delivery fee (#148).
    const accepted = await acceptOrder(riderA, orderA.id, riderA);
    expect(accepted.success).toBe(true);
    expect(accepted.earning).toBe(orderA.riderEarning);

    const [{ data: rowA }, { data: riderRow }] = await Promise.all([
      admin
        .from('orders')
        .select('rider_id, rider_earning, rider_phone, restaurant_id')
        .eq('id', orderA.id)
        .single(),
      admin.from('riders').select('phone').eq('id', riderA).single(),
    ]);
    expect(rowA).toMatchObject({
      rider_id: riderA,
      rider_earning: orderA.riderEarning,
      rider_phone: riderRow?.phone,
      restaurant_id: tenantA,
    });

    // B's order stays unassigned.
    const rowB = await admin.from('orders').select('rider_id').eq('id', orderB.id).single();
    expect(rowB.data?.rider_id).toBeNull();

    // 5. After accept the rider sees the customer's phone while active.
    const active = await getRiderActiveOrders(riderA, riderA);
    expect(active.data).toHaveLength(1);
    expect(active.data[0].customer_phone).toBe(
      (await admin.from('orders').select('customer_phone').eq('id', orderA.id).single()).data
        ?.customer_phone
    );

    // 6. A rider holding an order gets no new offers and cannot take a second.
    const secondA = await insertOrder(tenantA, 'A2', 'ready', 36);
    const noOffers = await getOffersForRider(riderA);
    expect(noOffers.success).toBe(true);
    expect(noOffers.data).toEqual([]);

    const secondAccept = await acceptOrder(riderA, secondA.id, riderA);
    expect(secondAccept.success).toBe(false);
    expect(secondAccept.error).toMatch(/already have an active order/i);
    const secondRow = await admin.from('orders').select('rider_id').eq('id', secondA.id).single();
    expect(secondRow.data?.rider_id).toBeNull();
  }, 60_000);

  it('two riders racing for one order produce exactly one winner and one "taken" refusal', async () => {
    const contested = await insertOrder(tenantA, 'RACE', 'ready', 72);

    const [first, second] = await Promise.all([
      acceptOrder(riderC, contested.id, riderC),
      acceptOrder(riderD, contested.id, riderD),
    ]);

    const results = [first, second];
    expect(results.filter((r) => r.success)).toHaveLength(1);
    const loser = results.find((r) => !r.success);
    expect(loser?.error).toMatch(/already taken|no longer available/i);

    const winnerRow = await admin
      .from('orders')
      .select('rider_id')
      .eq('id', contested.id)
      .single();
    expect([riderC, riderD]).toContain(winnerRow.data?.rider_id);
  }, 60_000);
});
