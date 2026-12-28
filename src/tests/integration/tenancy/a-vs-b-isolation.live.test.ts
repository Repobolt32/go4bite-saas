// @vitest-environment node
/**
 * S1-09 — tenant A-vs-B isolation and cancellation money matrix (live).
 *
 * Runs only against a throwaway Supabase (SUPABASE_DB_URL for the SQL half and
 * NEXT_PUBLIC_SUPABASE_URL + service key for the action half); skipped when no
 * database is configured. Never points at a live deployment.
 *
 * Both tenants are provisioned and hold data for every assertion, so a suite
 * that passes with tenant B absent cannot pass here.
 *
 * Razorpay is a deterministic fake injected at the provider-module boundary:
 * `getRazorpayClient(tenantId)` returns a per-tenant client that records which
 * tenant's credentials executed each refund.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';

import { createOrder, cancelOrder } from '@/app/actions/orderActions';
import { getCancelPreview, getOrderById } from '@/app/actions/trackActions';
import {
  getOrdersForOwner,
  ownerRejectOrder,
  cancelOrderByOwner,
  recoverStuckRefunds,
  confirmFoodReturn,
  updateOperatingHours,
  updatePrepTime,
} from '@/app/actions/ownerActions';
import { updateOrderStatus } from '@/app/actions/adminActions';
import { settleWeeklyPayout } from '@/app/actions/settlementActions';
import { getCurrentWeekRange } from '@/lib/weekRange';
import { POST as razorpayWebhook } from '@/app/api/webhook/razorpay/route';
import { makeAdmin, isDBConfigured, tenantTag, provisionTenant, seedCatalog } from '../tenancy/tenant-helpers';

const rawDbUrl = process.env.SUPABASE_DB_URL || '';
const dbUrl = rawDbUrl.includes(':5432') ? rawDbUrl.replace(':5432', ':6543') : rawDbUrl;
const isSqlConfigured = dbUrl.length > 0 && !dbUrl.includes('your-project');
const live = isDBConfigured && isSqlConfigured;

const provider = vi.hoisted(() => {
  const state = {
    slug: '',
    phone: '',
    orderIds: [] as string[],
    paymentAmounts: new Map<string, number>(),
    refunded: new Map<string, number>(),
    refundEntries: new Map<string, Array<{ status: string; amount: number }>>(),
    secrets: new Map<string, string>(),
    refundCalls: [] as Array<{ tenantId: string; paymentId: string; amount: number }>,
  };

  function clientFor(tenantId: string | null) {
    if (!tenantId) throw new Error('getRazorpayClient: tenantId is required');
    return {
      tenantId,
      payments: {
        fetch: async (paymentId: string) => {
          const amount = state.paymentAmounts.get(paymentId);
          if (amount === undefined) throw new Error(`unknown payment ${paymentId}`);
          return {
            id: paymentId,
            status: 'captured',
            amount,
            amount_refunded: state.refunded.get(paymentId) ?? 0,
          };
        },
        // Issue #41: executeRefund reads the provider's refund list before
        // retrying, so the fake must expose a reconcilable list.
        fetchMultipleRefund: async (paymentId: string) => ({
          items: state.refundEntries.get(paymentId) ?? [],
        }),
        refund: async (paymentId: string, opts: { amount: number; speed?: string }) => {
          state.refundCalls.push({ tenantId, paymentId, amount: opts.amount });
          state.refunded.set(paymentId, (state.refunded.get(paymentId) ?? 0) + opts.amount);
          const entries = state.refundEntries.get(paymentId) ?? [];
          entries.push({ status: 'processed', amount: opts.amount });
          state.refundEntries.set(paymentId, entries);
          return { id: `rfnd_${paymentId}`, status: 'processed', amount: opts.amount };
        },
      },
    };
  }

  return { state, clientFor };
});

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: async (tenantId: string | null) => provider.clientFor(tenantId),
  resetRazorpayClientCache: () => {},
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  PaymentTenantError: class PaymentTenantError extends Error {},
  getDeploymentTenantId: async () => null,
  resolveRazorpayCredentials: async (tenantId: string) => ({
    keyId: `rzp_test_${tenantId.slice(0, 8)}`,
    keySecret: `secret_${tenantId}`,
    webhookSecret: provider.state.secrets.get(tenantId) ?? '',
  }),
  isRazorpayConfigured: async () => true,
  resetRazorpayTenantCache: () => {},
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: async () =>
    provider.state.phone
      ? {
          success: true,
          session: {
            phone: provider.state.phone,
            phoneVerified: true,
            orderIds: provider.state.orderIds,
          },
        }
      : { success: false },
  signCustomerSession: async () => 'mock-token',
  verifyAdminSession: async () => {
    const { getRequestTenant } = await import('@/lib/requestTenant');
    const tenant = await getRequestTenant();
    return {
      success: true,
      session: { role: 'admin', tenantId: tenant.kind === 'path' ? tenant.tenant.id : undefined },
    };
  },
  verifyRiderSession: async () => ({ success: true, session: { role: 'rider' } }),
  verifyRiderToken: async () => ({ success: true }),
}));

vi.mock('next/headers', () => ({
  headers: async () => {
    const h = new Headers();
    if (provider.state.slug) h.set('x-go4bite-tenant', provider.state.slug);
    return h;
  },
  cookies: async () => ({
    get: (name: string) => (name === 'customer_session' ? { value: 'mock' } : undefined),
    set: () => {},
    delete: () => {},
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: () => {},
  unstable_cache: (fn: unknown) => fn,
}));

function asTenantPath(slug: string) {
  provider.state.slug = slug;
}

function asCustomer(phone: string, orderId: string) {
  provider.state.phone = phone;
  provider.state.orderIds = [orderId];
}

function clearCustomer() {
  provider.state.phone = '';
  provider.state.orderIds = [];
}

function signWebhook(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

describe.skipIf(!live)('S1-09 tenant A-vs-B isolation + money matrix (live)', () => {
  const tag = tenantTag();
  const slugA = `zz-s109-a-${tag}`;
  const slugB = `zz-s109-b-${tag}`;
  const phone = '9900010901';

  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let sqlClient: pg.Client;
  const seededOrderIds: string[] = [];
  const seededRiderIds: string[] = [];
  const seededMembershipIds: string[] = [];

  /**
   * A real rider row: orders.rider_id is a RESTRICT FK, so the id must exist.
   * S2 tests pass their tenant so every rider also holds one active membership,
   * exactly like the dedicated rider suites.
   */
  async function seedRider(suffix: string, restaurantId?: string): Promise<string> {
    const unique = `${tag}-${suffix}`;
    const riderPhone = `RIDER-${unique}`;
    const { data, error } = await admin
      .from('riders')
      .insert({
        name: riderPhone,
        phone: riderPhone,
        username: unique.toLowerCase(),
        password_hash: await bcrypt.hash('avb-rider-pass', 10),
        is_active: true,
        is_online: true,
        total_deliveries: 0,
        total_earnings: 0,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`seedRider failed: ${error?.message}`);
    const riderId = data.id as string;
    seededRiderIds.push(riderId);

    if (restaurantId) {
      const { data: membership, error: membershipError } = await admin
        .from('rider_memberships')
        .insert({ rider_id: riderId, restaurant_id: restaurantId, status: 'active' })
        .select('id')
        .single();
      if (membershipError || !membership) {
        throw new Error(`seedRider membership failed: ${membershipError?.message}`);
      }
      seededMembershipIds.push(membership.id as string);
    }
    return riderId;
  }

  async function riderTotals(riderId: string) {
    const { data, error } = await admin
      .from('riders')
      .select('total_deliveries, total_earnings')
      .eq('id', riderId)
      .single();
    if (error || !data) throw new Error(`riderTotals failed: ${error?.message}`);
    return {
      deliveries: Number(data.total_deliveries),
      earnings: Number(data.total_earnings),
    };
  }

  function orderPatch(tenantId: string, patch: Record<string, unknown> = {}) {
    const base = {
      id: randomUUID(),
      restaurant_id: tenantId,
      customer_name: `A-vs-B ${tag}`,
      customer_phone: phone,
      delivery_address: 'S1-09 test address',
      items: [{ name: 'Same Dish', price: 300, quantity: 1 }],
      total_amount: 340,
      delivery_fee: 40,
      discount_amount: 0,
      tax_amount: 0,
      tax_rate: 0,
      payment_method: 'online',
      payment_status: 'paid',
      order_status: 'confirmed',
      created_at: new Date(Date.now() - 60_000).toISOString(),
      paid_at: new Date(Date.now() - 60_000).toISOString(),
      ...patch,
    };
    // The DB requires pickup proof on every out_for_delivery row.
    if (base.order_status === 'out_for_delivery' && patch.pickup_otp_verified_at === undefined) {
      base.pickup_otp_verified_at = new Date().toISOString();
    }
    return base;
  }

  async function seedOrder(tenantId: string, patch: Record<string, unknown> = {}) {
    const row = orderPatch(tenantId, patch);
    const total = Number(row.total_amount);
    const paymentId = row.razorpay_payment_id as string | null | undefined;
    if (paymentId) provider.state.paymentAmounts.set(paymentId, Math.round(total * 100));

    const { error } = await admin.from('orders').insert(row as never);
    if (error) throw new Error(`seedOrder failed: ${error.message}`);
    seededOrderIds.push(row.id as string);
    return row.id as string;
  }

  async function readOrder(id: string) {
    const { data, error } = await admin.from('orders').select('*').eq('id', id).single();
    if (error || !data) throw new Error(`readOrder failed: ${error?.message}`);
    return data as Record<string, unknown>;
  }

  function lastRefund() {
    return provider.state.refundCalls.at(-1);
  }

  beforeAll(async () => {
    process.env.NEXT_PUBLIC_ENABLE_COD = 'true';
    process.env.E2E_MODE = 'true';

    admin = makeAdmin();
    tenantA = await provisionTenant(admin, slugA, `${tag} A`);
    tenantB = await provisionTenant(admin, slugB, `${tag} B`);
    // Path-tenant checkout prices from the restaurant's own coordinates;
    // provision_tenant leaves them null until the owner configures location.
    const { error: coordsError } = await admin
      .from('restaurants')
      .update({ latitude: 24.79, longitude: 85.01 })
      .in('id', [tenantA, tenantB]);
    if (coordsError) throw new Error(`tenant coordinates seed failed: ${coordsError.message}`);

    // Distinct money policies per tenant: A flat 30, B percentage 40.
    const { error: settingsError } = await admin.from('restaurant_settings_v2').upsert(
      [
        {
          restaurant_id: tenantA,
          cancellation_fee_type: 'flat',
          cancellation_fee: 30,
          auto_reject_minutes: 30,
        },
        {
          restaurant_id: tenantB,
          cancellation_fee_type: 'percentage',
          cancellation_fee: 40,
          auto_reject_minutes: 30,
        },
      ] as never,
      { onConflict: 'restaurant_id' },
    );
    if (settingsError) throw new Error(`settings seed failed: ${settingsError.message}`);

    provider.state.secrets.set(tenantA, `whsec_a_${tag}`);
    provider.state.secrets.set(tenantB, `whsec_b_${tag}`);

    sqlClient = new pg.Client({
      connectionString: dbUrl,
      ssl: { rejectUnauthorized: false },
    });
    await sqlClient.connect();
  });

  afterAll(async () => {
    clearCustomer();
    asTenantPath('');
    if (sqlClient) {
      try {
        await sqlClient.end();
      } catch {
        // already closed
      }
    }
    if (!live) return;

    if (seededOrderIds.length > 0) {
      await admin.from('webhook_events').delete().like('event_id', `%${tag}%`);
      await admin.from('order_returns').delete().in('order_id', seededOrderIds);
      await admin.from('orders').delete().in('id', seededOrderIds);
    }
    // orders.rider_id and rider_settlements.rider_id/restaurant_id are ON
    // DELETE RESTRICT: delete settlements first, then memberships, then riders.
    if (seededRiderIds.length > 0) {
      const { error: settlementError } = await admin
        .from('rider_settlements')
        .delete()
        .in('rider_id', seededRiderIds);
      if (settlementError) {
        throw new Error(`settlement cleanup failed: ${settlementError.message}`);
      }
    }
    if (seededMembershipIds.length > 0) {
      await admin.from('rider_memberships').delete().in('id', seededMembershipIds);
    }
    if (seededRiderIds.length > 0) {
      const { error: riderError } = await admin.from('riders').delete().in('id', seededRiderIds);
      if (riderError) throw new Error(`rider cleanup failed: ${riderError.message}`);
    }
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', [tenantA, tenantB]);
    await admin.from('offers').delete().in('restaurant_id', [tenantA, tenantB]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
    provider.state.paymentAmounts.clear();
    provider.state.refunded.clear();
    provider.state.refundEntries.clear();
    provider.state.refundCalls.length = 0;
    delete process.env.NEXT_PUBLIC_ENABLE_COD;
    delete process.env.E2E_MODE;
  });

  describe('checkout and order creation', () => {
    it('creates an order under the path tenant and keeps the same idempotency key independent per tenant', async () => {
      const seededA = await seedCatalog(admin, tenantA, `${tag} A`);
      const seededB = await seedCatalog(admin, tenantB, `${tag} B`);
      const itemA = await admin
        .from('menu_items')
        .select('id, name, price')
        .eq('id', seededA.itemId)
        .single();
      const itemB = await admin
        .from('menu_items')
        .select('id, name, price')
        .eq('id', seededB.itemId)
        .single();
      expect(itemA.error).toBeNull();
      expect(itemB.error).toBeNull();

      const input = (item: { id: string; name: string; price: number }) => ({
        customer_name: `A-vs-B ${tag}`,
        customer_phone: phone,
        delivery_address: 'S1-09 checkout address',
        payment_method: 'cod' as const,
        items: [
          {
            id: item.id,
            name: item.name,
            price: Number(item.price),
            category: 'Main Course' as never,
            tags: [],
            is_available: true,
            quantity: 1,
          },
        ],
        total_amount: Number(item.price),
        lat: 24.82,
        lng: 85.03,
        idempotency_key: `same-key-${tag}`,
      });

      asTenantPath(slugA);
      const orderA = await createOrder(input(itemA.data!));
      expect(orderA.success, orderA.success ? '' : orderA.error).toBe(true);
      if (!orderA.success) throw new Error(orderA.error);
      expect(orderA.data?.id).toBeTruthy();

      asTenantPath(slugB);
      const orderB = await createOrder(input(itemB.data!));
      expect(orderB.success, orderB.success ? '' : orderB.error).toBe(true);
      if (!orderB.success) throw new Error(orderB.error);
      expect(orderB.data?.id).toBeTruthy();
      expect(orderB.data?.id).not.toBe(orderA.data?.id);

      const a = await readOrder(orderA.data!.id);
      const b = await readOrder(orderB.data!.id);
      expect(a.restaurant_id).toBe(tenantA);
      expect(b.restaurant_id).toBe(tenantB);
      seededOrderIds.push(orderA.data!.id, orderB.data!.id);
    }, 30000);
  });

  describe('read isolation', () => {
    let orderA: string;
    let orderB: string;

    beforeAll(async () => {
      orderA = await seedOrder(tenantA);
      orderB = await seedOrder(tenantB);
    });

    it('cancel preview is scoped to the path tenant', async () => {
      asCustomer(phone, orderA);
      asTenantPath(slugA);
      const own = await getCancelPreview(orderA);
      expect(own.success).toBe(true);
      expect(own.data).toMatchObject({ stage: 0, cancellationFee: 0, refundAmount: 340 });

      asTenantPath(slugB);
      const cross = await getCancelPreview(orderA);
      expect(cross).toEqual({ success: false, error: 'Order not found' });
    });

    it('tracking is scoped to the path tenant', async () => {
      asCustomer(phone, orderA);
      asTenantPath(slugA);
      const own = await getOrderById(orderA);
      if (!own.success) throw new Error('expected own-tenant tracking to resolve');
      expect(own.order.id).toBe(orderA);

      asTenantPath(slugB);
      const cross = await getOrderById(orderA);
      expect(cross.success).toBe(false);
      if (!cross.success) expect(cross.reason).toBe('not_found');
    });

    it('owner order list shows only the path tenant orders', async () => {
      asTenantPath(slugA);
      const listA = await getOrdersForOwner();
      if (!listA.success) throw new Error(listA.error);
      const idsA = ((listA.data ?? []) as Array<{ id: string }>).map((o) => o.id);
      expect(idsA).toContain(orderA);
      expect(idsA).not.toContain(orderB);

      asTenantPath(slugB);
      const listB = await getOrdersForOwner();
      if (!listB.success) throw new Error(listB.error);
      const idsB = ((listB.data ?? []) as Array<{ id: string }>).map((o) => o.id);
      expect(idsB).toContain(orderB);
      expect(idsB).not.toContain(orderA);
    });

    it('owner transitions refuse an order from another tenant', async () => {
      asTenantPath(slugB);
      const rejected = await ownerRejectOrder(orderA, 'Too busy right now');
      expect(rejected.success).toBe(false);

      const utf = await cancelOrderByOwner(orderA, 'Out of stock');
      expect(utf.success).toBe(false);

      const untouched = await readOrder(orderA);
      expect(untouched.order_status).toBe('confirmed');
      expect(provider.state.refundCalls).toHaveLength(0);
    });
  });

  describe('cancellation money matrix — preview equals applied refund, no gateway deduction', () => {
    beforeAll(() => {
      asTenantPath(slugA);
    });

    it('stage 0 customer cancel: full refund, no fee', async () => {
      const orderId = await seedOrder(tenantA, { razorpay_payment_id: `pay_a_s0_${tag}` });
      asCustomer(phone, orderId);

      const preview = await getCancelPreview(orderId);
      expect(preview.success && preview.data).toMatchObject({
        stage: 0,
        cancellationFee: 0,
        refundAmount: 340,
      });

      const cancel = await cancelOrder(orderId, 'Changed my mind');
      expect(cancel.success).toBe(true);
      const stored = await readOrder(orderId);
      expect(stored).toMatchObject({
        order_status: 'cancelled',
        cancelled_by: 'customer',
        cancellation_stage: 0,
        payment_status: 'refunded',
      });
      expect(Number(stored.cancellation_refund_amount)).toBe(340);
      expect(Number(stored.cancellation_fee_amount)).toBe(0);

      // The cancellation executes the refund immediately for a captured,
      // cancelable order (no separate initiateRefund step).
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, amount: 34000 });
    }, 30000);

    it('stage 1 customer cancel: pays the flat policy fee only, gateway fee untouched', async () => {
      const orderId = await seedOrder(tenantA, {
        order_status: 'preparing',
        accepted_at: new Date(Date.now() - 60 * 60_000).toISOString(),
        razorpay_payment_id: `pay_a_s1_${tag}`,
      });
      asCustomer(phone, orderId);

      const preview = await getCancelPreview(orderId);
      expect(preview.success && preview.data).toMatchObject({
        stage: 1,
        cancellationFee: 30,
        refundAmount: 310,
      });

      const cancel = await cancelOrder(orderId, 'Plans changed');
      expect(cancel.success).toBe(true);
      const stored = await readOrder(orderId);
      expect(stored.cancellation_stage).toBe(1);
      expect(stored.payment_status).toBe('refunded');
      expect(Number(stored.cancellation_fee_amount)).toBe(30);
      expect(Number(stored.cancellation_refund_amount)).toBe(310);
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, amount: 31000 });
    }, 30000);

    it('owner reject: full refund with no fee', async () => {
      const paymentId = `pay_a_reject_${tag}`;
      // The owner bell opens 30 seconds after payment and closes after 5
      // minutes; seed an order inside that window.
      const insideBell = new Date(Date.now() - 60_000).toISOString();
      const orderId = await seedOrder(tenantA, {
        razorpay_payment_id: paymentId,
        created_at: insideBell,
        paid_at: insideBell,
      });
      const result = await ownerRejectOrder(orderId, 'Too busy right now');
      expect(result.success, result.success ? '' : result.error).toBe(true);

      const stored = await readOrder(orderId);
      expect(stored).toMatchObject({ order_status: 'cancelled', cancelled_by: 'owner' });
      expect(Number(stored.cancellation_fee_amount)).toBe(0);
      expect(Number(stored.cancellation_refund_amount)).toBe(340);
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, paymentId, amount: 34000 });
    }, 30000);

    it('owner cancellation: full refund with no fee and audit fields', async () => {
      const paymentId = `pay_a_utf_${tag}`;
      const orderId = await seedOrder(tenantA, {
        order_status: 'preparing',
        accepted_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        razorpay_payment_id: paymentId,
      });
      const result = await cancelOrderByOwner(orderId, 'Out of stock');
      expect(result.success).toBe(true);

      const stored = await readOrder(orderId);
      expect(stored).toMatchObject({
        order_status: 'cancelled',
        cancelled_by: 'owner',
        utf_by: 'owner',
        utf_reason: 'Out of stock',
      });
      expect(Number(stored.cancellation_fee_amount)).toBe(0);
      expect(Number(stored.cancellation_refund_amount)).toBe(340);
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, paymentId, amount: 34000 });
    }, 30000);

    it('dashboard/admin cancel before Accept: full refund, no fee', async () => {
      const paymentId = `pay_a_admin_${tag}`;
      const orderId = await seedOrder(tenantA, { razorpay_payment_id: paymentId });
      const result = await updateOrderStatus(orderId, 'cancelled', 'Customer called');
      expect(result.success).toBe(true);

      const stored = await readOrder(orderId);
      expect(stored).toMatchObject({ order_status: 'cancelled', cancelled_by: 'admin' });
      expect(Number(stored.cancellation_fee_amount)).toBe(0);
      expect(Number(stored.cancellation_refund_amount)).toBe(340);
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, paymentId, amount: 34000 });
    }, 30000);

    it('COD cancel: no refund, no collectible fee, the order closes', async () => {
      const callsBefore = provider.state.refundCalls.length;
      const orderId = await seedOrder(tenantA, {
        payment_method: 'cod',
        payment_status: 'pending',
        order_status: 'preparing',
        accepted_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        razorpay_payment_id: null,
      });
      asCustomer(phone, orderId);

      const cancel = await cancelOrder(orderId, 'Changed my mind');
      expect(cancel.success).toBe(true);
      const stored = await readOrder(orderId);
      expect(stored.order_status).toBe('cancelled');
      expect(stored.cancellation_stage).toBe(1);
      expect(Number(stored.cancellation_fee_amount)).toBe(0);
      expect(Number(stored.cancellation_refund_amount)).toBe(0);
      expect(provider.state.refundCalls).toHaveLength(callsBefore);
    }, 30000);

    it('tenant B percentage policy applies to B orders without touching A', async () => {
      asTenantPath(slugB);
      const orderId = await seedOrder(tenantB, {
        order_status: 'preparing',
        accepted_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        razorpay_payment_id: `pay_b_s1_${tag}`,
      });
      asCustomer(phone, orderId);

      // B policy: 40% of discounted food 300 = 120; refund 340 - 120 = 220.
      const preview = await getCancelPreview(orderId);
      expect(preview.success && preview.data).toMatchObject({
        stage: 1,
        cancellationFee: 120,
        refundAmount: 220,
      });

      const cancel = await cancelOrder(orderId, 'Plans changed');
      expect(cancel.success).toBe(true);
      const stored = await readOrder(orderId);
      expect(stored.payment_status).toBe('refunded');
      expect(Number(stored.cancellation_refund_amount)).toBe(220);
      expect(lastRefund()).toMatchObject({ tenantId: tenantB, amount: 22000 });
      asTenantPath(slugA);
    }, 30000);
  });

  describe('S2-06 stage-2/3 cancellation money and return creation', () => {
    it('stage 2: fee applies, delivery fee is refunded, rider unpaid, no return record', async () => {
      asTenantPath(slugA);
      const paymentId = `pay_a_s2_${tag}`;
      const riderId = await seedRider('s2', tenantA);
      const orderId = await seedOrder(tenantA, {
        order_status: 'ready',
        accepted_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        rider_id: riderId,
        rider_earning: 40,
        razorpay_payment_id: paymentId,
      });
      asCustomer(phone, orderId);
      const before = await riderTotals(riderId);
      const callsBefore = provider.state.refundCalls.length;

      // Tenant A's policy is a flat ₹30; stage 2 refunds the delivery fee too.
      const preview = await getCancelPreview(orderId);
      expect(preview.success && preview.data).toMatchObject({
        stage: 2,
        cancellationFee: 30,
        keptDeliveryFee: 0,
        refundAmount: 310,
      });

      const cancel = await cancelOrder(orderId, 'Changed my mind');
      expect(cancel.success).toBe(true);

      const stored = await readOrder(orderId);
      expect(stored).toMatchObject({
        order_status: 'cancelled',
        cancelled_by: 'customer',
        cancellation_stage: 2,
      });
      expect(Number(stored.cancellation_fee_amount)).toBe(30);
      expect(Number(stored.cancellation_refund_amount)).toBe(310);
      // refund = paid - fee; the delivery fee is included, not retained.
      expect(Number(stored.cancellation_refund_amount)).toBe(Number(stored.total_amount) - 30);
      // Accept had stored the delivery fee as the earning; stage 2 clears it so
      // the settlement can never pay a trip that never started.
      expect(Number(stored.rider_earning)).toBe(0);

      // No return obligation and no return code is created at stage 2.
      const { data: returns, error: returnsError } = await admin
        .from('order_returns')
        .select('id')
        .eq('order_id', orderId);
      expect(returnsError).toBeNull();
      expect(returns ?? []).toHaveLength(0);
      const { data: otps, error: otpsError } = await admin
        .from('order_return_otps')
        .select('order_id')
        .eq('order_id', orderId);
      expect(otpsError).toBeNull();
      expect(otps ?? []).toHaveLength(0);

      // The rider is paid nothing: no aggregate credit.
      expect(await riderTotals(riderId)).toEqual(before);

      // Preview and provider refund agree with the stored amount.
      expect(provider.state.refundCalls.length).toBe(callsBefore + 1);
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, paymentId, amount: 31000 });
    }, 30000);

    it('stage 3: refund = paid - fee - delivery (no GST), held until the return resolves', async () => {
      asTenantPath(slugA);
      const paymentId = `pay_a_s3_${tag}`;
      const riderId = await seedRider('s3', tenantA);
      // Tax-exclusive order: ₹300 food + ₹45 delivery + ₹15 GST = ₹360 paid.
      // The ₹15 GST must be refunded, never subtracted (ADR-0012).
      const orderId = await seedOrder(tenantA, {
        order_status: 'out_for_delivery',
        accepted_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        rider_id: riderId,
        // #148/#150: the cancel strips return and peak pay and keeps the frozen
        // base pay (45; 45+3+2 = 50 before cancel), so these assertions prove
        // the settlement lines were written here.
        rider_base_pay: 45,
        rider_return_pay: 3,
        rider_peak_pay: 2,
        rider_earning: 50,
        delivery_fee: 45,
        total_amount: 360,
        tax_amount: 15,
        tax_rate: 5,
        restaurant_id: tenantA,
        razorpay_payment_id: paymentId,
      });
      asCustomer(phone, orderId);

      // Another tenant cannot preview (or cancel) this order.
      asTenantPath(slugB);
      const cross = await getCancelPreview(orderId);
      expect(cross).toEqual({ success: false, error: 'Order not found' });
      asTenantPath(slugA);

      const preview = await getCancelPreview(orderId);
      expect(preview.success && preview.data).toMatchObject({
        stage: 3,
        cancellationFee: 30,
        keptDeliveryFee: 45,
        foodGst: 15,
        refundAmount: 285,
      });

      const callsBefore = provider.state.refundCalls.length;
      const cancel = await cancelOrder(orderId, 'Rider too far');
      expect(cancel.success).toBe(true);

      const stored = await readOrder(orderId);
      expect(stored).toMatchObject({
        order_status: 'cancelled',
        cancellation_stage: 3,
        payment_status: 'requires_refund',
      });
      expect(Number(stored.cancellation_fee_amount)).toBe(30);
      expect(Number(stored.cancellation_refund_amount)).toBe(285);
      // The rider keeps frozen base pay only; return and peak pay are stripped.
      expect(Number(stored.rider_earning)).toBe(45);
      expect(Number(stored.rider_return_pay)).toBe(0);
      expect(Number(stored.rider_peak_pay)).toBe(0);

      // The refund is held: no provider call before the food comes back.
      expect(provider.state.refundCalls.length).toBe(callsBefore);

      const { data: ret } = await admin
        .from('order_returns')
        .select('status, rider_id, return_leg_earning')
        .eq('order_id', orderId)
        .single();
      expect(ret?.status).toBe('pending');
      expect(ret?.rider_id).toBe(riderId);
      // No return-leg pay exists.
      expect(Number(ret?.return_leg_earning)).toBe(0);

      const { data: otp } = await admin
        .from('order_return_otps')
        .select('otp_code, otp_code_enc')
        .eq('order_id', orderId)
        .single();
      expect(otp?.otp_code).toMatch(/^[0-9a-f]{64}$/);
      expect(otp?.otp_code_enc).toMatch(/^v1\./);

      // Resolving the return releases exactly the held amount.
      const confirmed = await confirmFoodReturn(orderId);
      expect(confirmed.success).toBe(true);

      const { data: resolved } = await admin
        .from('order_returns')
        .select('status')
        .eq('order_id', orderId)
        .single();
      expect(resolved?.status).toBe('returned');
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, paymentId, amount: 28500 });
      expect((await readOrder(orderId)).payment_status).toBe('refunded');
    }, 30000);

    it('COD stage 3: no fee, no refund, but the return obligation is created', async () => {
      asTenantPath(slugA);
      const riderId = await seedRider('cod', tenantA);
      const orderId = await seedOrder(tenantA, {
        order_status: 'out_for_delivery',
        accepted_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        rider_id: riderId,
        rider_earning: 45,
        delivery_fee: 45,
        payment_method: 'cod',
        payment_status: 'pending',
        razorpay_payment_id: null,
      });
      asCustomer(phone, orderId);

      const callsBefore = provider.state.refundCalls.length;
      const cancel = await cancelOrder(orderId, 'Rider too far');
      expect(cancel.success).toBe(true);

      const stored = await readOrder(orderId);
      expect(stored.order_status).toBe('cancelled');
      expect(stored.cancellation_stage).toBe(3);
      expect(Number(stored.cancellation_fee_amount)).toBe(0);
      expect(Number(stored.cancellation_refund_amount)).toBe(0);
      expect(provider.state.refundCalls.length).toBe(callsBefore);

      const { data: ret } = await admin
        .from('order_returns')
        .select('status, rider_id, return_leg_earning')
        .eq('order_id', orderId)
        .single();
      expect(ret?.status).toBe('pending');
      expect(ret?.rider_id).toBe(riderId);
      expect(Number(ret?.return_leg_earning)).toBe(0);
    }, 30000);
  });

  describe('S2-08 owner cancellation at stage 2', () => {
    it('refuses after dispatch and after delivery', async () => {
      asTenantPath(slugA);
      const riderId = await seedRider('utf-refuse', tenantA);
      const dispatched = await seedOrder(tenantA, {
        order_status: 'out_for_delivery',
        accepted_at: new Date(Date.now() - 20 * 60_000).toISOString(),
        rider_id: riderId,
        delivery_fee: 40,
        rider_earning: 40,
      });
      const delivered = await seedOrder(tenantA, {
        order_status: 'delivered',
        accepted_at: new Date(Date.now() - 40 * 60_000).toISOString(),
        rider_id: riderId,
        delivery_fee: 40,
        rider_earning: 40,
      });
      const callsBefore = provider.state.refundCalls.length;

      for (const orderId of [dispatched, delivered]) {
        const result = await cancelOrderByOwner(orderId, 'Out of stock');
        expect(result.success).toBe(false);
        const stored = await readOrder(orderId);
        expect(stored.order_status).not.toBe('cancelled');
        expect(stored.utf_at).toBeNull();
      }
      expect(provider.state.refundCalls).toHaveLength(callsBefore);
    }, 30000);

    it('A-vs-B: a cross-tenant id is not found; the owner cancels A and the frozen rider payout enters settlement', async () => {
      asTenantPath(slugA);
      const paymentId = `pay_a_utf2_${tag}`;
      const riderA = await seedRider('utf2-a', tenantA);
      const riderB = await seedRider('utf2-b', tenantB);
      const orderA = await seedOrder(tenantA, {
        order_status: 'preparing',
        accepted_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        rider_id: riderA,
        delivery_fee: 40,
        // Frozen payout differs from the fee charged to the customer.
        rider_earning: 65,
        razorpay_payment_id: paymentId,
      });
      const orderB = await seedOrder(tenantB, {
        order_status: 'preparing',
        accepted_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        rider_id: riderB,
        delivery_fee: 40,
        rider_earning: 40,
      });

      // Tenant B cannot declare A's order unable to fulfil.
      const callsBefore = provider.state.refundCalls.length;
      asTenantPath(slugB);
      const cross = await cancelOrderByOwner(orderA, 'Out of stock');
      expect(cross).toEqual({ success: false, error: 'Order not found' });
      expect((await readOrder(orderA)).order_status).toBe('preparing');
      expect(provider.state.refundCalls).toHaveLength(callsBefore);
      // B's own order was not touched either.
      expect((await readOrder(orderB)).order_status).toBe('preparing');

      // A's owner exits with the rider still assigned.
      asTenantPath(slugA);
      const result = await cancelOrderByOwner(orderA, 'Out of stock');
      expect(result.success).toBe(true);

      const stored = await readOrder(orderA);
      expect(stored).toMatchObject({
        order_status: 'cancelled',
        cancelled_by: 'owner',
        cancellation_stage: 2,
        utf_by: 'owner',
        utf_reason: 'Out of stock',
      });
      expect(Number(stored.cancellation_fee_amount)).toBe(0);
      expect(Number(stored.cancellation_refund_amount)).toBe(340);
      expect(Number(stored.rider_earning)).toBe(65);
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, paymentId, amount: 34000 });

      // No return obligation: the food never left the restaurant.
      const { data: returns, error: returnsError } = await admin
        .from('order_returns')
        .select('id')
        .eq('order_id', orderA);
      expect(returnsError).toBeNull();
      expect(returns ?? []).toHaveLength(0);
      const { data: otps, error: otpsError } = await admin
        .from('order_return_otps')
        .select('order_id')
        .eq('order_id', orderA);
      expect(otpsError).toBeNull();
      expect(otps ?? []).toHaveLength(0);

      // B's rider is unaffected.
      expect((await readOrder(orderB)).rider_earning).toBe(40);
      expect((await readOrder(orderB)).order_status).toBe('preparing');

      // The owner-caused delivery fee is included in the weekly settlement.
      const { weekStart, weekEnd } = getCurrentWeekRange();
      const settlementResult = await settleWeeklyPayout({ riderId: riderA, weekStart, weekEnd });
      expect(settlementResult.success).toBe(true);

      const { data: settlement, error: settlementError } = await admin
        .from('rider_settlements')
        .select('total_earnings, total_amount, total_deliveries')
        .eq('restaurant_id', tenantA)
        .eq('rider_id', riderA)
        .eq('week_start', weekStart)
        .single();
      expect(settlementError).toBeNull();
      expect(Number(settlement?.total_earnings)).toBe(65);
      expect(Number(settlement?.total_amount)).toBe(65);
      expect(Number(settlement?.total_deliveries)).toBe(0);
    }, 30000);
  });

  describe('S2-09 tenant-scoped settlement and money matrix', () => {
    it('settles only the path tenant: delivered, stage 3, owner UTF minus penalties; never a return leg', async () => {
      asTenantPath(slugA);
      const riderA = await seedRider('settle-a', tenantA);
      const riderB = await seedRider('settle-b', tenantB);
      const now = new Date().toISOString();

      const deliveredA = await seedOrder(tenantA, {
        order_status: 'delivered',
        rider_id: riderA,
        rider_earning: 40,
        delivery_fee: 40,
        delivered_at: now,
      });
      await seedOrder(tenantA, {
        order_status: 'cancelled',
        cancelled_by: 'customer',
        cancellation_stage: 3,
        rider_id: riderA,
        rider_earning: 40,
        delivery_fee: 40,
        updated_at: now,
      });
      await seedOrder(tenantA, {
        order_status: 'cancelled',
        cancelled_by: 'owner',
        cancellation_stage: 2,
        utf_at: now,
        utf_reason: 'Out of stock',
        rider_id: riderA,
        rider_earning: 40,
        delivery_fee: 40,
        updated_at: now,
      });
      // Customer stage 2: the rider never dispatched, so it must not pay even
      // if a stale earning is present.
      await seedOrder(tenantA, {
        order_status: 'cancelled',
        cancelled_by: 'customer',
        cancellation_stage: 2,
        rider_id: riderA,
        rider_earning: 50,
        delivery_fee: 50,
        updated_at: now,
      });
      await seedOrder(tenantB, {
        order_status: 'delivered',
        rider_id: riderB,
        rider_earning: 99,
        delivery_fee: 99,
        delivered_at: now,
      });
      await seedOrder(tenantB, {
        order_status: 'cancelled',
        cancelled_by: 'customer',
        cancellation_stage: 3,
        rider_id: riderB,
        rider_earning: 99,
        delivery_fee: 99,
        updated_at: now,
      });

      // A completed return with a leg earning and an owner penalty: the leg is
      // never paid, the penalty is deducted.
      const { error: returnError } = await admin.from('order_returns').insert({
        order_id: deliveredA,
        rider_id: riderA,
        restaurant_id: tenantA,
        status: 'returned',
        return_leg_earning: 30,
        penalty_amount: 10,
        penalty_reason: 'Food spilled in transit',
        evidence_url: 'https://example.test/evidence.jpg',
        confirmed_at: now,
      } as never);
      expect(returnError).toBeNull();

      const { weekStart, weekEnd } = getCurrentWeekRange();

      // A's path settles A's rider from A's data only.
      asTenantPath(slugA);
      const settlementA = await settleWeeklyPayout({ riderId: riderA, weekStart, weekEnd });
      expect(settlementA.success).toBe(true);
      const { data: rowA } = await admin
        .from('rider_settlements')
        .select('restaurant_id, total_earnings, total_amount, total_deliveries')
        .eq('restaurant_id', tenantA)
        .eq('rider_id', riderA)
        .eq('week_start', weekStart)
        .single();
      expect(rowA).toMatchObject({ restaurant_id: tenantA });
      // delivered 40 + stage-3 40 + owner-UTF 40 - penalty 10 = 110.
      // The customer stage-2 (50) and the return leg (30) pay nothing.
      expect(Number(rowA?.total_earnings)).toBe(110);
      expect(Number(rowA?.total_amount)).toBe(110);
      expect(Number(rowA?.total_deliveries)).toBe(1);

      // B's path settles B's rider from B's data only.
      asTenantPath(slugB);
      const settlementB = await settleWeeklyPayout({ riderId: riderB, weekStart, weekEnd });
      expect(settlementB.success).toBe(true);
      const { data: rowB } = await admin
        .from('rider_settlements')
        .select('restaurant_id, total_earnings, total_amount')
        .eq('restaurant_id', tenantB)
        .eq('rider_id', riderB)
        .eq('week_start', weekStart)
        .single();
      expect(rowB).toMatchObject({ restaurant_id: tenantB });
      expect(Number(rowB?.total_amount)).toBe(198);

      // No settlement row crosses tenants for A's rider.
      const { data: aRows } = await admin
        .from('rider_settlements')
        .select('restaurant_id')
        .eq('rider_id', riderA)
        .eq('week_start', weekStart);
      expect(aRows).toEqual([{ restaurant_id: tenantA }]);

      // The new key permits the same rider+week at a second restaurant.
      const { error: keyError } = await admin.from('rider_settlements').insert({
        restaurant_id: tenantB,
        rider_id: riderA,
        week_start: weekStart,
        week_end: weekEnd,
        total_deliveries: 0,
        total_earnings: 0,
        total_bonus: 0,
        total_amount: 0,
        notes: `key-${tag}`,
      } as never);
      expect(keyError).toBeNull();
      await admin
        .from('rider_settlements')
        .delete()
        .eq('rider_id', riderA)
        .eq('restaurant_id', tenantB);
    }, 30000);

    it('settles a penalty-heavy week as a negative net (rider owes)', async () => {
      asTenantPath(slugA);
      const rider = await seedRider('settle-neg', tenantA);
      const now = new Date().toISOString();
      const delivered = await seedOrder(tenantA, {
        order_status: 'delivered',
        rider_id: rider,
        rider_earning: 10,
        delivery_fee: 10,
        delivered_at: now,
      });
      const { error: returnError } = await admin.from('order_returns').insert({
        order_id: delivered,
        rider_id: rider,
        restaurant_id: tenantA,
        status: 'returned',
        return_leg_earning: 30,
        penalty_amount: 70,
        penalty_reason: 'Food spoiled',
        evidence_url: 'https://example.test/negative.jpg',
        confirmed_at: now,
      } as never);
      expect(returnError).toBeNull();

      const { weekStart, weekEnd } = getCurrentWeekRange();
      const result = await settleWeeklyPayout({ riderId: rider, weekStart, weekEnd });
      expect(result.success).toBe(true);

      const { data: row, error: rowError } = await admin
        .from('rider_settlements')
        .select('restaurant_id, total_earnings, total_amount, total_deliveries')
        .eq('restaurant_id', tenantA)
        .eq('rider_id', rider)
        .eq('week_start', weekStart)
        .single();
      expect(rowError).toBeNull();
      // delivered 10, return leg 30 ignored, penalty 70 => -60.
      expect(Number(row?.total_earnings)).toBe(-60);
      expect(Number(row?.total_amount)).toBe(-60);
      expect(Number(row?.total_deliveries)).toBe(1);

      const { data: riderRow } = await admin
        .from('riders')
        .select('total_settled')
        .eq('id', rider)
        .single();
      expect(Number(riderRow?.total_settled)).toBe(-60);
    }, 30000);
  });

  describe('refund execution and recovery use the order tenant credentials', () => {
    it('recovery refunds each tenant through its own client', async () => {
      const paymentA = `pay_recover_a_${tag}`;
      const paymentB = `pay_recover_b_${tag}`;
      const old = new Date(Date.now() - 60 * 60_000).toISOString();
      const orderA = await seedOrder(tenantA, {
        payment_status: 'requires_refund',
        order_status: 'cancelled',
        razorpay_payment_id: paymentA,
        cancellation_stage: 0,
        cancellation_refund_amount: 340,
        updated_at: old,
      });
      const orderB = await seedOrder(tenantB, {
        payment_status: 'requires_refund',
        order_status: 'cancelled',
        razorpay_payment_id: paymentB,
        cancellation_stage: 0,
        cancellation_refund_amount: 340,
        updated_at: old,
      });

      provider.state.refundCalls.length = 0;
      const result = await recoverStuckRefunds();
      expect(result.success).toBe(true);

      const byTenant = new Map(provider.state.refundCalls.map((c) => [c.tenantId, c]));
      expect(byTenant.get(tenantA)).toMatchObject({ paymentId: paymentA, amount: 34000 });
      expect(byTenant.get(tenantB)).toMatchObject({ paymentId: paymentB, amount: 34000 });

      expect((await readOrder(orderA)).payment_status).toBe('refunded');
      expect((await readOrder(orderB)).payment_status).toBe('refunded');
    }, 30000);
  });

  describe('payment webhook isolation', () => {
    async function postWebhook(args: {
      slug: string;
      body: string;
      secret: string;
      eventId: string;
    }) {
      const req = new NextRequest(`http://localhost/${args.slug}/api/webhook/razorpay`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-go4bite-tenant': args.slug,
          'x-razorpay-signature': signWebhook(args.body, args.secret),
          'x-razorpay-event-id': args.eventId,
        },
        body: args.body,
      });
      return razorpayWebhook(req);
    }

    function capturedBody(args: {
      paymentId: string;
      rzpOrderId: string;
      amount?: number;
    }) {
      return JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: args.paymentId,
              order_id: args.rzpOrderId,
              amount: args.amount ?? 34000,
              status: 'captured',
            },
          },
        },
      });
    }

    it('refunds the captured residual when the webhook arrives after owner cancellation', async () => {
      asTenantPath(slugA);
      const paymentId = `pay_owner_late_${tag}`;
      const rzpOrderId = `order_owner_late_${tag}`;
      const orderId = await seedOrder(tenantA, {
        order_status: 'ready',
        payment_status: 'pending',
        paid_at: null,
        razorpay_order_id: rzpOrderId,
        razorpay_payment_id: null,
      });

      expect((await cancelOrderByOwner(orderId, 'Oven broke')).success).toBe(true);
      provider.state.paymentAmounts.set(paymentId, 34000);
      provider.state.refunded.set(paymentId, 5000);

      const response = await postWebhook({
        slug: slugA,
        body: capturedBody({ paymentId, rzpOrderId }),
        secret: provider.state.secrets.get(tenantA)!,
        eventId: `evt_owner_late_${tag}`,
      });
      expect(response.status).toBe(200);
      expect(await readOrder(orderId)).toMatchObject({
        order_status: 'cancelled',
        payment_status: 'requires_refund',
        cancellation_refund_amount: 340,
      });

      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60_000);
      try {
        expect((await recoverStuckRefunds()).success).toBe(true);
      } finally {
        clock.mockRestore();
      }
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, paymentId, amount: 29000 });
      expect((await readOrder(orderId)).payment_status).toBe('refunded');
    }, 30000);

    it("S4-08: a path tenant's own secret marks only its order paid", async () => {
      const paymentA = `pay_wh_a_${tag}`;
      const rzpOrderA = `order_wh_a_${tag}`;
      const idA = await seedOrder(tenantA, {
        payment_status: 'pending',
        order_status: 'confirmed',
        razorpay_order_id: rzpOrderA,
        razorpay_payment_id: null,
      });
      const paymentB = `pay_wh_b_${tag}`;
      const rzpOrderB = `order_wh_b_${tag}`;
      const idB = await seedOrder(tenantB, {
        payment_status: 'pending',
        order_status: 'confirmed',
        razorpay_order_id: rzpOrderB,
        razorpay_payment_id: null,
      });
      provider.state.paymentAmounts.set(paymentA, 34000);
      provider.state.paymentAmounts.set(paymentB, 34000);

      const bodyA = capturedBody({ paymentId: paymentA, rzpOrderId: rzpOrderA });
      const bodyB = capturedBody({ paymentId: paymentB, rzpOrderId: rzpOrderB });

      // A's order posted to A's path with A's secret is processed.
      const ok = await postWebhook({
        slug: slugA,
        body: bodyA,
        secret: provider.state.secrets.get(tenantA)!,
        eventId: `evt_a_${tag}`,
      });
      expect(ok.status).toBe(200);
      expect((await readOrder(idA)).payment_status).toBe('paid');
      expect((await readOrder(idB)).payment_status).toBe('pending');

      // B's order at B's path is unaffected by A's event and processes with B.
      const okB = await postWebhook({
        slug: slugB,
        body: bodyB,
        secret: provider.state.secrets.get(tenantB)!,
        eventId: `evt_b_${tag}`,
      });
      expect(okB.status).toBe(200);
      expect((await readOrder(idB)).payment_status).toBe('paid');
    }, 30000);

    it("S4-08: a signature from another restaurant is rejected and changes nothing", async () => {
      const payment = `pay_wh_wrong_${tag}`;
      const rzpOrder = `order_wh_wrong_${tag}`;
      const orderId = await seedOrder(tenantA, {
        payment_status: 'pending',
        order_status: 'confirmed',
        razorpay_order_id: rzpOrder,
        razorpay_payment_id: null,
      });
      provider.state.paymentAmounts.set(payment, 34000);

      const body = capturedBody({ paymentId: payment, rzpOrderId: rzpOrder });
      const wrong = await postWebhook({
        slug: slugA,
        body,
        secret: provider.state.secrets.get(tenantB)!,
        eventId: `evt_wrong_${tag}`,
      });

      expect(wrong.status).toBe(400);
      expect((await readOrder(orderId)).payment_status).toBe('pending');
      const { data: ledger } = await admin
        .from('webhook_events')
        .select('event_id')
        .eq('event_id', `evt_wrong_${tag}`);
      expect(ledger).toEqual([]);
    }, 30000);

    it("S4-08: another restaurant's order is rejected at this path without a state change", async () => {
      const payment = `pay_wh_cross_${tag}`;
      const rzpOrder = `order_wh_cross_${tag}`;
      const orderB = await seedOrder(tenantB, {
        payment_status: 'pending',
        order_status: 'confirmed',
        razorpay_order_id: rzpOrder,
        razorpay_payment_id: null,
      });
      provider.state.paymentAmounts.set(payment, 34000);

      const body = capturedBody({ paymentId: payment, rzpOrderId: rzpOrder });
      const cross = await postWebhook({
        slug: slugA,
        body,
        secret: provider.state.secrets.get(tenantA)!,
        eventId: `evt_cross_${tag}`,
      });

      expect(cross.status).toBe(400);
      expect((await readOrder(orderB)).payment_status).toBe('pending');
      const { data: ledger } = await admin
        .from('webhook_events')
        .select('event_id')
        .eq('event_id', `evt_cross_${tag}`);
      expect(ledger).toEqual([]);
    }, 30000);

    it('S4-08: an unknown order is acknowledged without changing anything', async () => {
      const body = capturedBody({
        paymentId: `pay_wh_unknown_${tag}`,
        rzpOrderId: `order_wh_unknown_${tag}`,
      });
      const res = await postWebhook({
        slug: slugA,
        body,
        secret: provider.state.secrets.get(tenantA)!,
        eventId: `evt_unknown_${tag}`,
      });

      expect(res.status).toBe(200);
      expect((await res.json()).ignored).toBe('unknown order');
      const { data: ledger } = await admin
        .from('webhook_events')
        .select('event_id')
        .eq('event_id', `evt_unknown_${tag}`);
      expect(ledger).toEqual([]);
    }, 30000);

    it('S4-08: the same event id processes once per tenant and a redelivery is ignored', async () => {
      const sharedEventId = `evt_shared_${tag}`;
      const paymentA = `pay_shared_a_${tag}`;
      const rzpOrderA = `order_shared_a_${tag}`;
      const paymentB = `pay_shared_b_${tag}`;
      const rzpOrderB = `order_shared_b_${tag}`;
      const idA = await seedOrder(tenantA, {
        payment_status: 'pending',
        order_status: 'confirmed',
        razorpay_order_id: rzpOrderA,
        razorpay_payment_id: null,
      });
      const idB = await seedOrder(tenantB, {
        payment_status: 'pending',
        order_status: 'confirmed',
        razorpay_order_id: rzpOrderB,
        razorpay_payment_id: null,
      });
      provider.state.paymentAmounts.set(paymentA, 34000);
      provider.state.paymentAmounts.set(paymentB, 34000);

      const bodyA = capturedBody({ paymentId: paymentA, rzpOrderId: rzpOrderA });
      const bodyB = capturedBody({ paymentId: paymentB, rzpOrderId: rzpOrderB });

      expect(
        (
          await postWebhook({
            slug: slugA,
            body: bodyA,
            secret: provider.state.secrets.get(tenantA)!,
            eventId: sharedEventId,
          })
        ).status
      ).toBe(200);
      expect(
        (
          await postWebhook({
            slug: slugB,
            body: bodyB,
            secret: provider.state.secrets.get(tenantB)!,
            eventId: sharedEventId,
          })
        ).status
      ).toBe(200);
      expect((await readOrder(idA)).payment_status).toBe('paid');
      expect((await readOrder(idB)).payment_status).toBe('paid');

      // Redelivery at A is a duplicate and does not re-process.
      const replay = await postWebhook({
        slug: slugA,
        body: bodyA,
        secret: provider.state.secrets.get(tenantA)!,
        eventId: sharedEventId,
      });
      expect(replay.status).toBe(200);
      expect((await replay.json()).duplicate).toBe(true);

      const { data: ledger } = await admin
        .from('webhook_events')
        .select('restaurant_id, event_id, status')
        .eq('event_id', sharedEventId);
      expect(ledger).toHaveLength(2);
      expect(new Set(ledger?.map((row) => row.restaurant_id))).toEqual(
        new Set([tenantA, tenantB])
      );
      expect(ledger?.every((row) => row.status === 'processed')).toBe(true);
    }, 30000);
  });

  describe('auto-cancel SQL (real function, backdated rows, rolled back)', () => {
    it('cancels an unaccepted order at release + five minutes and skips an accepted one', async () => {
      await sqlClient.query('BEGIN');
      try {
        const confirmed = await sqlClient.query(
          `INSERT INTO public.orders
             (restaurant_id, customer_name, customer_phone, delivery_address, payment_method,
              payment_status, total_amount, items, order_status, created_at, paid_at,
              razorpay_payment_id)
           VALUES ($1, 'S1-09 auto', $2, 'S1-09 address', 'online', 'paid', 340, '[]'::jsonb,
                   'confirmed', now() - INTERVAL '10 minutes', now() - INTERVAL '10 minutes',
                   $3)
           RETURNING id`,
          [tenantA, phone, `pay_auto_${tag}`]
        );
        const accepted = await sqlClient.query(
          `INSERT INTO public.orders
             (restaurant_id, customer_name, customer_phone, delivery_address, payment_method,
              payment_status, total_amount, items, order_status, created_at, paid_at,
              accepted_at)
           VALUES ($1, 'S1-09 accepted', $2, 'S1-09 address', 'online', 'paid', 340, '[]'::jsonb,
                   'confirmed', now() - INTERVAL '10 minutes', now() - INTERVAL '10 minutes',
                   now() - INTERVAL '9 minutes')
           RETURNING id`,
          [tenantA, phone]
        );

        await sqlClient.query('SELECT public.auto_reject_expired_orders()');

        const rows = await sqlClient.query(
          `SELECT id, order_status, cancelled_by, cancellation_stage,
                  cancellation_refund_amount, payment_status
           FROM public.orders WHERE id = ANY($1::uuid[])`,
          [[confirmed.rows[0].id, accepted.rows[0].id]]
        );
        const byId = new Map(rows.rows.map((r) => [r.id, r]));

        const cancelled = byId.get(confirmed.rows[0].id) as Record<string, unknown>;
        expect(cancelled).toMatchObject({
          order_status: 'cancelled',
          cancelled_by: 'auto',
          cancellation_stage: 0,
          payment_status: 'requires_refund',
        });
        expect(Number(cancelled.cancellation_refund_amount)).toBe(340);
        expect(byId.get(accepted.rows[0].id)).toMatchObject({ order_status: 'confirmed' });
      } finally {
        await sqlClient.query('ROLLBACK');
      }
    }, 30000);
  });

  describe('tenant settings isolation (A-vs-B)', () => {
    it('writes operating hours and prep time only for the path tenant', async () => {
      const { error: seedError } = await admin.from('restaurant_settings_v2').upsert(
        [
          {
            restaurant_id: tenantA,
            open_time: '08:00:00',
            close_time: '20:00:00',
            prep_time_minutes: 10,
          },
          {
            restaurant_id: tenantB,
            open_time: '09:00:00',
            close_time: '21:00:00',
            prep_time_minutes: 20,
          },
        ] as never,
        { onConflict: 'restaurant_id' },
      );
      if (seedError) throw new Error(`settings seed failed: ${seedError.message}`);

      asTenantPath(slugA);
      await expect(updateOperatingHours('10:30', '22:45')).resolves.toEqual({ success: true });
      await expect(updatePrepTime(45)).resolves.toEqual({ success: true });

      const { data, error } = await admin
        .from('restaurant_settings_v2')
        .select('restaurant_id, open_time, close_time, prep_time_minutes')
        .in('restaurant_id', [tenantA, tenantB]);
      expect(error).toBeNull();
      const byTenant = new Map((data ?? []).map((row) => [row.restaurant_id, row]));

      // Tenant A wrote its own row.
      expect(byTenant.get(tenantA)).toMatchObject({
        open_time: '10:30:00',
        close_time: '22:45:00',
        prep_time_minutes: 45,
      });
      // Tenant B's values are untouched.
      expect(byTenant.get(tenantB)).toMatchObject({
        open_time: '09:00:00',
        close_time: '21:00:00',
        prep_time_minutes: 20,
      });
    });

    it('fails closed on an unknown slug and writes neither tenant', async () => {
      const snapshot = async () => {
        const { data, error } = await admin
          .from('restaurant_settings_v2')
          .select('restaurant_id, open_time, close_time, prep_time_minutes')
          .in('restaurant_id', [tenantA, tenantB])
          .order('restaurant_id');
        if (error) throw new Error(`settings snapshot failed: ${error.message}`);
        return data;
      };

      const before = await snapshot();
      asTenantPath(`zz-missing-${tag}`);
      await expect(updateOperatingHours('11:00', '23:00')).resolves.toEqual({
        success: false,
        error: 'Unknown restaurant',
      });
      await expect(updatePrepTime(60)).resolves.toEqual({
        success: false,
        error: 'Unknown restaurant',
      });
      const after = await snapshot();
      expect(after).toEqual(before);
    });
  });
});
