// @vitest-environment node
/**
 * S2-11 — tenant-scoped rider location, push filtering, and offer rejections
 * (live, two tenants).
 *
 * Runs only against a throwaway Supabase configured through
 * NEXT_PUBLIC_SUPABASE_URL + a service key; skipped when no database is
 * configured. Both tenants hold a rider, an active membership, an active
 * out_for_delivery order, and a push subscription, so an empty-database pass
 * cannot hide a cross-tenant leak.
 *
 * Drives the real shared location writer, the real push fan-out, and the real
 * rejectOffer action, then asserts the database rows and the delivered push
 * payloads.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { recordRiderLocation } from '@/lib/riderLocationWrite';
import { notifyRidersOfOrder } from '@/lib/riderPush';
import { rejectOffer } from '@/app/actions/riderActions.server';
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

interface SeededOrder {
  id: string;
}

const live = isDBConfigured;

(live ? describe : describe.skip)('S2-11 tenant-scoped rider location and push (live)', () => {
  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let riderA: string;
  let riderB: string;
  const orderIds: string[] = [];

  async function insertRider(label: string, phone: string): Promise<string> {
    const { data, error } = await admin
      .from('riders')
      .insert({
        username: `s211${label}${Date.now().toString(36)}`,
        phone,
        password_hash: 'hash',
        name: `S211 Rider ${label}`,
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
    options: { riderId?: string; status?: string } = {},
  ): Promise<SeededOrder> {
    const { data, error } = await admin
      .from('orders')
      .insert({
        restaurant_id: restaurantId,
        rider_id: options.riderId ?? null,
        rider_accepted_at: options.riderId ? new Date().toISOString() : null,
        customer_name: `Customer ${label}`,
        customer_phone: `98${Date.now().toString().slice(-8)}`,
        delivery_address: `Address ${label}`,
        items: [],
        total_amount: 200,
        payment_method: 'cod',
        order_status: options.status ?? 'out_for_delivery',
        pickup_otp_verified_at:
          (options.status ?? 'out_for_delivery') === 'out_for_delivery'
            ? new Date().toISOString()
            : null,
        lat: 24.79,
        lng: 85.01,
        distance_km: 3,
        duration_seconds: 600,
        delivery_fee: 42,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`seed order ${label} failed: ${error?.message}`);
    const id = data.id as string;
    orderIds.push(id);
    return { id };
  }

  async function insertSubscription(riderId: string, token: string): Promise<void> {
    const { error } = await admin
      .from('push_subscriptions')
      .insert({ rider_id: riderId, platform: 'native', token });
    if (error) throw new Error(`seed push subscription failed: ${error.message}`);
  }

  beforeAll(async () => {
    admin = makeAdmin();
    const tag = tenantTag();
    tenantA = await provisionTenant(admin, `${tag}-a`, 'S2-11 Tenant A');
    tenantB = await provisionTenant(admin, `${tag}-b`, 'S2-11 Tenant B');

    const suffix = Date.now().toString().slice(-7);
    riderA = await insertRider('a', `9${suffix}21`);
    riderB = await insertRider('b', `9${suffix}22`);
    await joinTenant(riderA, tenantA);
    await joinTenant(riderB, tenantB);

    process.env.FCM_PROJECT_ID = 's211-proj';
    process.env.FCM_CLIENT_EMAIL = 'push@s211.iam.gserviceaccount.com';
    process.env.FCM_PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\nX\n-----END PRIVATE KEY-----';
  }, 45_000);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.from('rider_locations').delete().in('rider_id', [riderA, riderB]);
    await admin.from('rider_offer_rejections').delete().in('rider_id', [riderA, riderB]);
    await admin.from('push_subscriptions').delete().in('rider_id', [riderA, riderB]);
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds);
    await admin.from('rider_memberships').delete().in('rider_id', [riderA, riderB]);
    await admin.from('riders').delete().in('id', [riderA, riderB]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
  }, 45_000);

  it('writes the tenant on location rows and stamps only that tenant active orders', async () => {
    const orderA = await insertOrder(tenantA, 'A', { riderId: riderA });
    const orderB = await insertOrder(tenantB, 'B', { riderId: riderB });

    const writeA = await recordRiderLocation(riderA, 24.79, 85.01, tenantA);
    expect(writeA).toEqual({ success: true });

    const rowA = await admin
      .from('rider_locations')
      .select('restaurant_id, rider_id')
      .eq('rider_id', riderA)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    expect(rowA.error).toBeNull();
    expect(rowA.data).toMatchObject({ restaurant_id: tenantA, rider_id: riderA });

    const stampedA = await admin
      .from('orders')
      .select('latest_lat, latest_lng')
      .eq('id', orderA.id)
      .single();
    expect(stampedA.data).toMatchObject({ latest_lat: 24.79, latest_lng: 85.01 });

    // B's active order was never stamped by A's ping.
    const untouchedB = await admin
      .from('orders')
      .select('latest_lat, latest_lng')
      .eq('id', orderB.id)
      .single();
    expect(untouchedB.data?.latest_lat).toBeNull();
    expect(untouchedB.data?.latest_lng).toBeNull();

    const writeB = await recordRiderLocation(riderB, 24.8, 85.02, tenantB);
    expect(writeB).toEqual({ success: true });
    const rowB = await admin
      .from('rider_locations')
      .select('restaurant_id')
      .eq('rider_id', riderB)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    expect(rowB.data?.restaurant_id).toBe(tenantB);
  }, 60_000);

  it('refuses a location ping from a rider whose membership is another tenant', async () => {
    await recordRiderLocation(riderA, 24.79, 85.01, tenantA);

    const crossTenant = await recordRiderLocation(riderA, 24.79, 85.01, tenantB);
    expect(crossTenant.success).toBe(false);

    const rows = await admin
      .from('rider_locations')
      .select('id')
      .eq('rider_id', riderA)
      .eq('restaurant_id', tenantB);
    expect(rows.data).toEqual([]);
  }, 60_000);

  it('pushes an offer only to riders whose active membership is the order tenant', async () => {
    const orderA = await insertOrder(tenantA, 'PUSH-A', { status: 'ready' });

    const tokenA = `s211-token-a-${Date.now()}`;
    const tokenB = `s211-token-b-${Date.now()}`;
    await insertSubscription(riderA, tokenA);
    await insertSubscription(riderB, tokenB);

    // Intercept only the FCM send; Supabase's own DB requests also use global
    // fetch and must reach the real network.
    const realFetch = globalThis.fetch;
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://fcm.googleapis.com/')) {
        sent.push(String(init?.body ?? ''));
        return { ok: true, status: 200 } as Response;
      }
      return realFetch(input as RequestInfo, init);
    }));

    await notifyRidersOfOrder(orderA.id);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(tokenA);
    expect(sent[0]).not.toContain(tokenB);
  }, 60_000);

  it('records offer rejections with the rider active tenant and refuses a foreign order', async () => {
    const orderA = await insertOrder(tenantA, 'REJECT-A', { status: 'ready' });
    const orderB = await insertOrder(tenantB, 'REJECT-B', { status: 'ready' });

    const ok = await rejectOffer(riderA, orderA.id);
    expect(ok.success).toBe(true);

    const row = await admin
      .from('rider_offer_rejections')
      .select('restaurant_id, rider_id, order_id')
      .eq('rider_id', riderA)
      .eq('order_id', orderA.id)
      .maybeSingle();
    expect(row.data).toMatchObject({
      restaurant_id: tenantA,
      rider_id: riderA,
      order_id: orderA.id,
    });

    const crossTenant = await rejectOffer(riderA, orderB.id);
    expect(crossTenant.success).toBe(false);
    expect(crossTenant.error).toBe('Order not found');

    const foreign = await admin
      .from('rider_offer_rejections')
      .select('order_id')
      .eq('rider_id', riderA)
      .eq('order_id', orderB.id);
    expect(foreign.error).toBeNull();
    expect(foreign.data).toEqual([]);
  }, 60_000);
});
