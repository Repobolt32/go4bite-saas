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
import pg from 'pg';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';

import { createOrder, cancelOrder } from '@/app/actions/orderActions';
import { getCancelPreview, getOrderById } from '@/app/actions/trackActions';
import {
  getOrdersForOwner,
  ownerRejectOrder,
  ownerUnableToFulfil,
  initiateRefund,
  recoverStuckRefunds,
  updateOperatingHours,
  updatePrepTime,
} from '@/app/actions/ownerActions';
import { updateOrderStatus } from '@/app/actions/adminActions';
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
        refund: async (paymentId: string, opts: { amount: number; speed?: string }) => {
          state.refundCalls.push({ tenantId, paymentId, amount: opts.amount });
          state.refunded.set(paymentId, (state.refunded.get(paymentId) ?? 0) + opts.amount);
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
  verifyAdminSession: async () => ({ success: true, session: { role: 'admin' } }),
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

  function orderPatch(tenantId: string, patch: Record<string, unknown> = {}) {
    return {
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
      created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      paid_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      ...patch,
    };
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
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', [tenantA, tenantB]);
    await admin.from('offers').delete().in('restaurant_id', [tenantA, tenantB]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
    provider.state.paymentAmounts.clear();
    provider.state.refunded.clear();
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
        lat: 24.79,
        lng: 85.01,
        idempotency_key: `same-key-${tag}`,
      });

      asTenantPath(slugA);
      const orderA = await createOrder(input(itemA.data!));
      expect(orderA.success).toBe(true);
      if (!orderA.success) throw new Error(orderA.error);
      expect(orderA.data?.id).toBeTruthy();

      asTenantPath(slugB);
      const orderB = await createOrder(input(itemB.data!));
      expect(orderB.success).toBe(true);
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

      const utf = await ownerUnableToFulfil(orderA, 'Out of stock');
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
        payment_status: 'requires_refund',
      });
      expect(Number(stored.cancellation_refund_amount)).toBe(340);
      expect(Number(stored.cancellation_fee_amount)).toBe(0);

      const refund = await initiateRefund(orderId);
      expect(refund.success).toBe(true);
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
      expect(Number(stored.cancellation_fee_amount)).toBe(30);
      expect(Number(stored.cancellation_refund_amount)).toBe(310);

      const refund = await initiateRefund(orderId);
      expect(refund.success).toBe(true);
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, amount: 31000 });
    }, 30000);

    it('owner reject: full refund with no fee', async () => {
      const paymentId = `pay_a_reject_${tag}`;
      const orderId = await seedOrder(tenantA, { razorpay_payment_id: paymentId });
      const result = await ownerRejectOrder(orderId, 'Too busy right now');
      expect(result.success).toBe(true);

      const stored = await readOrder(orderId);
      expect(stored).toMatchObject({ order_status: 'cancelled', cancelled_by: 'owner' });
      expect(Number(stored.cancellation_fee_amount)).toBe(0);
      expect(Number(stored.cancellation_refund_amount)).toBe(340);
      expect(lastRefund()).toMatchObject({ tenantId: tenantA, paymentId, amount: 34000 });
    }, 30000);

    it('owner Unable-to-Fulfil: full refund with no fee and audit fields', async () => {
      const paymentId = `pay_a_utf_${tag}`;
      const orderId = await seedOrder(tenantA, {
        order_status: 'preparing',
        accepted_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        razorpay_payment_id: paymentId,
      });
      const result = await ownerUnableToFulfil(orderId, 'Out of stock');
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
      expect(Number(stored.cancellation_refund_amount)).toBe(220);

      const refund = await initiateRefund(orderId);
      expect(refund.success).toBe(true);
      expect(lastRefund()).toMatchObject({ tenantId: tenantB, amount: 22000 });
      asTenantPath(slugA);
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
      body: string;
      secret: string;
      eventId: string;
    }) {
      const req = new NextRequest('http://localhost/api/webhook/razorpay', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-razorpay-signature': signWebhook(args.body, args.secret),
          'x-razorpay-event-id': args.eventId,
        },
        body: args.body,
      });
      return razorpayWebhook(req);
    }

    it("verifies and processes a payment with the order tenant's secret only", async () => {
      const orderA = `pay_wh_a_${tag}`;
      const rzpOrderA = `order_wh_a_${tag}`;
      const idA = await seedOrder(tenantA, {
        payment_status: 'pending',
        order_status: 'confirmed',
        razorpay_order_id: rzpOrderA,
        razorpay_payment_id: null,
      });
      const orderB = `pay_wh_b_${tag}`;
      const rzpOrderB = `order_wh_b_${tag}`;
      const idB = await seedOrder(tenantB, {
        payment_status: 'pending',
        order_status: 'confirmed',
        razorpay_order_id: rzpOrderB,
        razorpay_payment_id: null,
      });
      provider.state.paymentAmounts.set(orderA, 34000);
      provider.state.paymentAmounts.set(orderB, 34000);

      const body = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: { id: orderA, order_id: rzpOrderA, amount: 34000, status: 'captured' },
          },
        },
      });

      // Wrong tenant secret is rejected outright.
      const wrong = await postWebhook({
        body,
        secret: provider.state.secrets.get(tenantB)!,
        eventId: `evt_wrong_${tag}`,
      });
      expect(wrong.status).toBe(400);

      // A's secret processes A's event; B stays untouched.
      const ok = await postWebhook({
        body,
        secret: provider.state.secrets.get(tenantA)!,
        eventId: `evt_a_${tag}`,
      });
      expect(ok.status).toBe(200);
      expect((await readOrder(idA)).payment_status).toBe('paid');
      expect((await readOrder(idB)).payment_status).toBe('pending');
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
