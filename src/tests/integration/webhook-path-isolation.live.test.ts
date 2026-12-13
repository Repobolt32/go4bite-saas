// @vitest-environment node
/**
 * S4-08 — path-scoped Razorpay webhooks and per-tenant replay ledger (live).
 *
 * Exercises the real route handler, the real path-tenant resolution, the real
 * tenant-scoped ledger RPCs, and real order rows in a throwaway Supabase. The
 * Razorpay provider client is a deterministic fake injected at the provider
 * module boundary (as in the S1-09 suite); credential resolution is stubbed to
 * return each tenant's own webhook secret so the signature is real.
 *
 * Skipped when no database is configured. Never points at a live deployment.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';

import { POST as razorpayWebhook } from '@/app/api/webhook/razorpay/route';
import { isDBConfigured, makeAdmin, provisionTenant, tenantTag } from './tenancy/tenant-helpers';

const provider = vi.hoisted(() => {
  const state = {
    secrets: new Map<string, string>(),
    paymentAmounts: new Map<string, number>(),
  };
  return { state };
});

vi.mock('@/lib/razorpayCredentials', () => ({
  PaymentTenantError: class PaymentTenantError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'PaymentTenantError';
    }
  },
  getDeploymentTenantId: async () => null,
  resolveRazorpayCredentials: async (tenantId: string | null) => ({
    keyId: `rzp_test_${tenantId?.slice(0, 8) ?? 'none'}`,
    keySecret: 'test-key-secret',
    webhookSecret: tenantId ? provider.state.secrets.get(tenantId) ?? '' : '',
  }),
  isRazorpayConfigured: async () => true,
  resetRazorpayTenantCache: () => {},
}));

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: async (tenantId: string | null) => {
    if (!tenantId) throw new Error('getRazorpayClient: tenantId is required');
    return {
      payments: {
        fetch: async (paymentId: string) => {
          const amount = provider.state.paymentAmounts.get(paymentId);
          if (amount === undefined) throw new Error(`unknown payment ${paymentId}`);
          return { id: paymentId, status: 'captured', amount, amount_refunded: 0 };
        },
      },
    };
  },
  resetRazorpayClientCache: () => {},
}));

function signWebhook(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

describe.skipIf(!isDBConfigured)('S4-08 path-scoped webhook isolation (live)', () => {
  const tag = tenantTag();
  const slugA = `zz-s408-a-${tag}`;
  const slugB = `zz-s408-b-${tag}`;
  const phone = '9900040801';

  let admin: SupabaseClient;
  let tenantA = '';
  let tenantB = '';
  const seededOrderIds: string[] = [];

  function orderRow(tenantId: string, patch: Record<string, unknown> = {}) {
    return {
      id: randomUUID(),
      restaurant_id: tenantId,
      customer_name: `S4-08 ${tag}`,
      customer_phone: phone,
      delivery_address: 'S4-08 test address',
      items: [{ name: 'Test Dish', price: 340, quantity: 1 }],
      total_amount: 340,
      delivery_fee: 0,
      discount_amount: 0,
      tax_amount: 0,
      tax_rate: 0,
      payment_method: 'online',
      payment_status: 'pending',
      order_status: 'confirmed',
      created_at: new Date().toISOString(),
      ...patch,
    };
  }

  async function seedOrder(tenantId: string, patch: Record<string, unknown> = {}) {
    const row = orderRow(tenantId, patch);
    const { error } = await admin.from('orders').insert(row as never);
    if (error) throw new Error(`seedOrder failed: ${error.message}`);
    seededOrderIds.push(row.id);
    return row.id as string;
  }

  async function readOrder(id: string) {
    const { data, error } = await admin.from('orders').select('*').eq('id', id).single();
    if (error || !data) throw new Error(`readOrder failed: ${error?.message}`);
    return data as Record<string, unknown>;
  }

  function capturedBody(paymentId: string, rzpOrderId: string) {
    return JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: paymentId, order_id: rzpOrderId, amount: 34000, status: 'captured' },
        },
      },
    });
  }

  async function postWebhook(args: {
    slug: string;
    tenantId: string;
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

  beforeAll(async () => {
    if (!isDBConfigured) return;
    admin = makeAdmin();
    tenantA = await provisionTenant(admin, slugA, `${tag} A`);
    tenantB = await provisionTenant(admin, slugB, `${tag} B`);
    provider.state.secrets.set(tenantA, `whsec_a_${tag}`);
    provider.state.secrets.set(tenantB, `whsec_b_${tag}`);
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    await admin.from('webhook_events').delete().like('event_id', `%${tag}%`);
    if (seededOrderIds.length > 0) {
      await admin.from('orders').delete().in('id', seededOrderIds);
    }
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', [tenantA, tenantB]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
    provider.state.secrets.clear();
    provider.state.paymentAmounts.clear();
  });

  it("criterion 1: a valid capture at spice-garden's path with its secret marks its order paid", async () => {
    const payment = `pay_s408_ok_${tag}`;
    const rzpOrder = `order_s408_ok_${tag}`;
    const orderId = await seedOrder(tenantA, {
      razorpay_order_id: rzpOrder,
      razorpay_payment_id: null,
    });
    provider.state.paymentAmounts.set(payment, 34000);

    const res = await postWebhook({
      slug: slugA,
      tenantId: tenantA,
      body: capturedBody(payment, rzpOrder),
      secret: provider.state.secrets.get(tenantA)!,
      eventId: `evt_s408_ok_${tag}`,
    });

    expect(res.status).toBe(200);
    const order = await readOrder(orderId);
    expect(order.payment_status).toBe('paid');
    expect(order.order_status).toBe('confirmed');
    expect(order.razorpay_payment_id).toBe(payment);
  }, 30000);

  it("criterion 2: the same event at spice-garden's path signed with pizza-place's secret is rejected with 400", async () => {
    const payment = `pay_s408_wrong_${tag}`;
    const rzpOrder = `order_s408_wrong_${tag}`;
    const orderId = await seedOrder(tenantA, {
      razorpay_order_id: rzpOrder,
      razorpay_payment_id: null,
    });
    provider.state.paymentAmounts.set(payment, 34000);

    const res = await postWebhook({
      slug: slugA,
      tenantId: tenantA,
      body: capturedBody(payment, rzpOrder),
      secret: provider.state.secrets.get(tenantB)!,
      eventId: `evt_s408_wrong_${tag}`,
    });

    expect(res.status).toBe(400);
    expect((await readOrder(orderId)).payment_status).toBe('pending');
    const { data: ledger } = await admin
      .from('webhook_events')
      .select('event_id')
      .eq('event_id', `evt_s408_wrong_${tag}`);
    expect(ledger).toEqual([]);
  }, 30000);

  it('criterion 3a: a pizza-place order posted to spice-garden changes nothing', async () => {
    const payment = `pay_s408_cross_${tag}`;
    const rzpOrder = `order_s408_cross_${tag}`;
    const orderB = await seedOrder(tenantB, {
      razorpay_order_id: rzpOrder,
      razorpay_payment_id: null,
    });
    provider.state.paymentAmounts.set(payment, 34000);

    const res = await postWebhook({
      slug: slugA,
      tenantId: tenantA,
      body: capturedBody(payment, rzpOrder),
      secret: provider.state.secrets.get(tenantA)!,
      eventId: `evt_s408_cross_${tag}`,
    });

    expect(res.status).toBe(400);
    expect((await readOrder(orderB)).payment_status).toBe('pending');
    const { data: ledger } = await admin
      .from('webhook_events')
      .select('event_id')
      .eq('event_id', `evt_s408_cross_${tag}`);
    expect(ledger).toEqual([]);
  }, 30000);

  it('criterion 3b: an event for an unknown order is acknowledged without changing anything', async () => {
    const res = await postWebhook({
      slug: slugA,
      tenantId: tenantA,
      body: capturedBody(`pay_s408_unknown_${tag}`, `order_s408_unknown_${tag}`),
      secret: provider.state.secrets.get(tenantA)!,
      eventId: `evt_s408_unknown_${tag}`,
    });

    expect(res.status).toBe(200);
    expect((await res.json()).ignored).toBe('unknown order');
    const { data: ledger } = await admin
      .from('webhook_events')
      .select('event_id')
      .eq('event_id', `evt_s408_unknown_${tag}`);
    expect(ledger).toEqual([]);
  }, 30000);

  it('criterion 4: the same event id processes once per tenant and a redelivery at spice-garden is ignored', async () => {
    const sharedEventId = `evt_s408_shared_${tag}`;
    const paymentA = `pay_s408_shared_a_${tag}`;
    const rzpOrderA = `order_s408_shared_a_${tag}`;
    const paymentB = `pay_s408_shared_b_${tag}`;
    const rzpOrderB = `order_s408_shared_b_${tag}`;
    const orderA = await seedOrder(tenantA, {
      razorpay_order_id: rzpOrderA,
      razorpay_payment_id: null,
    });
    const orderB = await seedOrder(tenantB, {
      razorpay_order_id: rzpOrderB,
      razorpay_payment_id: null,
    });
    provider.state.paymentAmounts.set(paymentA, 34000);
    provider.state.paymentAmounts.set(paymentB, 34000);

    const bodyA = capturedBody(paymentA, rzpOrderA);
    const bodyB = capturedBody(paymentB, rzpOrderB);

    const firstA = await postWebhook({
      slug: slugA,
      tenantId: tenantA,
      body: bodyA,
      secret: provider.state.secrets.get(tenantA)!,
      eventId: sharedEventId,
    });
    const firstB = await postWebhook({
      slug: slugB,
      tenantId: tenantB,
      body: bodyB,
      secret: provider.state.secrets.get(tenantB)!,
      eventId: sharedEventId,
    });

    expect(firstA.status).toBe(200);
    expect(firstB.status).toBe(200);
    expect((await readOrder(orderA)).payment_status).toBe('paid');
    expect((await readOrder(orderB)).payment_status).toBe('paid');

    // Razorpay redelivers to spice-garden: duplicate ack, no second processing.
    const replay = await postWebhook({
      slug: slugA,
      tenantId: tenantA,
      body: bodyA,
      secret: provider.state.secrets.get(tenantA)!,
      eventId: sharedEventId,
    });
    expect(replay.status).toBe(200);
    expect((await replay.json()).duplicate).toBe(true);

    const { data: ledger, error } = await admin
      .from('webhook_events')
      .select('restaurant_id, event_id, status, attempts')
      .eq('event_id', sharedEventId);
    expect(error).toBeNull();
    expect(ledger).toHaveLength(2);
    expect(new Set(ledger?.map((row) => row.restaurant_id))).toEqual(
      new Set([tenantA, tenantB])
    );
    expect(ledger?.every((row) => row.status === 'processed')).toBe(true);
    const rowA = ledger?.find((row) => row.restaurant_id === tenantA);
    const rowB = ledger?.find((row) => row.restaurant_id === tenantB);
    // A duplicate is acknowledged without re-claiming, so attempts stays 1.
    expect(rowA?.attempts).toBe(1);
    expect(rowB?.attempts).toBe(1);
  }, 45000);
});
