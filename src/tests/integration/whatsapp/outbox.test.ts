import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';

/**
 * VC-2.1: WhatsApp outbox triggers, RPCs, and integration proof.
 *
 * All synthetic records are tagged with TAG and cleaned up in afterAll.
 */
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  '';
const isDBConfigured =
  Boolean(supabaseUrl) &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder';

const TAG = `VC21-${Date.now().toString(36)}`;

describe.skipIf(!isDBConfigured)('VC-2.1: WhatsApp outbox migration proof (DB)', () => {
  let admin: SupabaseClient;
  let anon: SupabaseClient;
  let menuItem: { id: string; price: number } | null = null;
  let tenantId = '';
  const orderIds: string[] = [];
  const customerPhones: string[] = [];
  let seq = 0;

  beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey);
    anon = createClient(supabaseUrl, anonKey || serviceKey);

    const { data: item, error: itemErr } = await admin
      .from('menu_items')
      .select('id, price, restaurant_id')
      .limit(1)
      .single();
    if (itemErr || !item) throw new Error(`seed menu_item: ${itemErr?.message}`);
    menuItem = { id: item.id as string, price: Number(item.price) };

    // S1-01: order creation takes the server tenant as p_restaurant_id.
    tenantId = (item.restaurant_id as string | null) ?? '';
    if (!tenantId) {
      const { data: tenant, error: tenantErr } = await admin
        .from('restaurants')
        .select('id')
        .limit(1)
        .single();
      if (tenantErr || !tenant) throw new Error(`seed tenant: ${tenantErr?.message}`);
      tenantId = tenant.id as string;
    }
  });

  afterAll(async () => {
    if (!isDBConfigured) return;

    const { data: tagOrders } = await admin
      .from('orders')
      .select('id')
      .ilike('customer_name', `${TAG}%`);
    const allOrderIds = Array.from(
      new Set([...orderIds, ...(tagOrders ?? []).map((r) => r.id as string)]),
    );

    if (allOrderIds.length > 0) {
      await admin.from('whatsapp_outbox').delete().in('order_id', allOrderIds);
      await admin.from('order_items').delete().in('order_id', allOrderIds);
      await admin.from('orders').delete().in('id', allOrderIds);
    }

    if (customerPhones.length > 0) {
      await admin.from('customers').delete().in('phone', customerPhones);
    }
  });

  function nextPhone(): string {
    seq += 1;
    const phone = `9891${String(Date.now()).slice(-4)}${String(seq).padStart(2, '0')}`;
    customerPhones.push(phone);
    return phone;
  }

  async function createTestOrder(overrides: Record<string, unknown> = {}) {
    const item = menuItem!;
    const phone = nextPhone();
    const args = {
      p_order: {
        customer_name: `${TAG}_Cust_${seq}`,
        customer_phone: phone,
        delivery_address: '100 WhatsApp Lane, Test City',
        items: [{ id: item.id, name: 'Dish', price: item.price, quantity: 1 }],
        total_amount: item.price,
        tax_amount: 0,
        tax_rate: 0,
        payment_method: 'cod',
        payment_status: 'pending',
        order_status: 'confirmed',
        delivery_code_required: false,
        whatsapp_opt_in: true,
        ...overrides,
      },
      p_items: [
        {
          menu_item_id: item.id,
          price_at_order: item.price,
          quantity: 1,
        },
      ],
      p_restaurant_id: tenantId,
    };

    const { data, error } = await admin.rpc('create_order_with_items', args);
    if (error || !data) throw new Error(`create_order_with_items: ${error?.message}`);
    const id = data as string;
    orderIds.push(id);
    return id;
  }

  it('1. Consenting COD confirmed order enqueues exactly one outbox row in pending status', async () => {
    const orderId = await createTestOrder({
      whatsapp_opt_in: true,
      payment_method: 'cod',
      order_status: 'confirmed',
    });

    // Verify order columns
    const { data: order, error: orderErr } = await admin
      .from('orders')
      .select('whatsapp_opt_in, whatsapp_opt_in_at')
      .eq('id', orderId)
      .single();
    expect(orderErr).toBeNull();
    expect(order?.whatsapp_opt_in).toBe(true);
    expect(order?.whatsapp_opt_in_at).not.toBeNull();

    // Verify outbox row created by trigger
    const { data: outboxRows, error: outboxErr } = await admin
      .from('whatsapp_outbox')
      .select('*')
      .eq('order_id', orderId);

    expect(outboxErr).toBeNull();
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows![0].event_type).toBe('order_confirmation');
    expect(outboxRows![0].status).toBe('pending');
    expect(outboxRows![0].attempts).toBe(0);
    expect(outboxRows![0].sent_at).toBeNull();
  });

  it('2. Repeated status updates on that order preserve exactly one outbox row (deduplication)', async () => {
    const orderId = await createTestOrder({
      whatsapp_opt_in: true,
      payment_method: 'cod',
      order_status: 'confirmed',
    });

    // Update to preparing
    const { error: prepErr } = await admin
      .from('orders')
      .update({ order_status: 'preparing' })
      .eq('id', orderId);
    expect(prepErr).toBeNull();

    // Update to out_for_delivery with pickup_otp_verified_at to satisfy orders_out_for_delivery_requires_proof
    const { error: outErr } = await admin
      .from('orders')
      .update({
        order_status: 'out_for_delivery',
        pickup_otp_verified_at: new Date().toISOString(),
      })
      .eq('id', orderId);
    expect(outErr).toBeNull();

    const { data: outboxRows, error: outboxErr } = await admin
      .from('whatsapp_outbox')
      .select('*')
      .eq('order_id', orderId);

    expect(outboxErr).toBeNull();
    expect(outboxRows).toHaveLength(1);
  });

  it('3. Non-consenting order (whatsapp_opt_in = false) creates 0 outbox rows', async () => {
    const orderId = await createTestOrder({
      whatsapp_opt_in: false,
      payment_method: 'cod',
      order_status: 'confirmed',
    });

    const { data: order } = await admin
      .from('orders')
      .select('whatsapp_opt_in, whatsapp_opt_in_at')
      .eq('id', orderId)
      .single();
    expect(order?.whatsapp_opt_in).toBe(false);
    expect(order?.whatsapp_opt_in_at).toBeNull();

    const { data: outboxRows } = await admin
      .from('whatsapp_outbox')
      .select('*')
      .eq('order_id', orderId);

    expect(outboxRows).toHaveLength(0);
  });

  it('4. Cancelled order creates 0 outbox rows', async () => {
    const orderId = await createTestOrder({
      whatsapp_opt_in: true,
      payment_method: 'cod',
      order_status: 'cancelled',
    });

    const { data: outboxRows } = await admin
      .from('whatsapp_outbox')
      .select('*')
      .eq('order_id', orderId);

    expect(outboxRows).toHaveLength(0);
  });

  it('5. Online unpaid order (payment_status = pending) creates 0 outbox rows', async () => {
    const orderId = await createTestOrder({
      whatsapp_opt_in: true,
      payment_method: 'razorpay',
      payment_status: 'pending',
      order_status: 'created',
    });

    const { data: outboxRows } = await admin
      .from('whatsapp_outbox')
      .select('*')
      .eq('order_id', orderId);

    expect(outboxRows).toHaveLength(0);
  });

  it('6. Online order transitioned to paid and confirmed creates exactly 1 outbox row', async () => {
    const orderId = await createTestOrder({
      whatsapp_opt_in: true,
      payment_method: 'razorpay',
      payment_status: 'pending',
      order_status: 'created',
    });

    // Check initially 0
    const { data: beforeRows } = await admin
      .from('whatsapp_outbox')
      .select('*')
      .eq('order_id', orderId);
    expect(beforeRows).toHaveLength(0);

    // Transition to paid and confirmed
    const { error: updateErr } = await admin
      .from('orders')
      .update({ payment_status: 'paid', order_status: 'confirmed' })
      .eq('id', orderId);
    expect(updateErr).toBeNull();

    // Trigger should have enqueued exactly 1 row
    const { data: afterRows, error: afterErr } = await admin
      .from('whatsapp_outbox')
      .select('*')
      .eq('order_id', orderId);

    expect(afterErr).toBeNull();
    expect(afterRows).toHaveLength(1);
    expect(afterRows![0].status).toBe('pending');
    expect(afterRows![0].event_type).toBe('order_confirmation');
  });

  it('7. Enqueue error safety: bad or random UUID returns void without throwing', async () => {
    const fakeId = randomUUID();
    const { error: randomErr } = await admin.rpc('enqueue_whatsapp_confirmation', {
      p_order_id: fakeId,
      p_event_type: 'order_confirmation',
    });
    expect(randomErr).toBeNull();

    // Also verify inserting order commits even if enqueue encounters unexpected inputs
    const orderId = await createTestOrder({
      whatsapp_opt_in: true,
      payment_method: 'cod',
      order_status: 'confirmed',
    });
    expect(orderId).toBeDefined();
  });

  it('8. Atomic claim: claim_whatsapp_outbox transitions pending row to sending with attempts = 1, and concurrent claims return disjoint rows', async () => {
    // Create two consenting COD orders to have 2 pending outbox rows
    const _idA = await createTestOrder({
      whatsapp_opt_in: true,
      payment_method: 'cod',
      order_status: 'confirmed',
    });
    const _idB = await createTestOrder({
      whatsapp_opt_in: true,
      payment_method: 'cod',
      order_status: 'confirmed',
    });

    // Claim one row
    const { data: singleClaim, error: singleErr } = await admin.rpc(
      'claim_whatsapp_outbox',
      { p_limit: 1 },
    );
    expect(singleErr).toBeNull();
    expect(singleClaim).toHaveLength(1);
    const claimedRow = singleClaim![0];
    expect(claimedRow.status).toBe('sending');
    expect(claimedRow.attempts).toBe(1);

    // Concurrent claim calls with limit 1 should pick disjoint rows
    const [claimRes1, claimRes2] = await Promise.all([
      admin.rpc('claim_whatsapp_outbox', { p_limit: 1 }),
      admin.rpc('claim_whatsapp_outbox', { p_limit: 1 }),
    ]);

    expect(claimRes1.error).toBeNull();
    expect(claimRes2.error).toBeNull();

    const ids1 = (claimRes1.data ?? []).map((r: { id: string }) => r.id);
    const ids2 = (claimRes2.data ?? []).map((r: { id: string }) => r.id);

    // At least one should have picked the second row
    const allClaimedIds = [...ids1, ...ids2];
    const uniqueIds = new Set(allClaimedIds);
    expect(uniqueIds.size).toBe(allClaimedIds.length); // completely disjoint, no overlaps
  });

  it('9. Finish: finish_whatsapp_outbox updates sending row to sent with sent_at, and is a no-op on non-sending rows', async () => {
    const orderId = await createTestOrder({
      whatsapp_opt_in: true,
      payment_method: 'cod',
      order_status: 'confirmed',
    });

    // Claim the row so it is in 'sending'
    const { data: claimRows } = await admin.rpc('claim_whatsapp_outbox', { p_limit: 10 });
    const row = claimRows?.find((r: { order_id: string }) => r.order_id === orderId);
    expect(row).toBeDefined();
    expect(row.status).toBe('sending');

    const providerMsgId = `wamid.HBgL${Date.now()}`;
    // Finish with 'sent'
    const { error: finishErr } = await admin.rpc('finish_whatsapp_outbox', {
      p_id: row.id,
      p_status: 'sent',
      p_error: null,
      p_provider_message_id: providerMsgId,
    });
    expect(finishErr).toBeNull();

    // Verify outbox row
    const { data: finishedRow } = await admin
      .from('whatsapp_outbox')
      .select('*')
      .eq('id', row.id)
      .single();
    expect(finishedRow?.status).toBe('sent');
    expect(finishedRow?.sent_at).not.toBeNull();
    expect(finishedRow?.provider_message_id).toBe(providerMsgId);

    // Subsequent claim does not pick it up
    const { data: claimAfter } = await admin.rpc('claim_whatsapp_outbox', { p_limit: 10 });
    const reClaimed = claimAfter?.find((r: { id: string }) => r.id === row.id);
    expect(reClaimed).toBeUndefined();

    // Calling finish on a non-sending row is a no-op
    const { error: noopErr } = await admin.rpc('finish_whatsapp_outbox', {
      p_id: row.id,
      p_status: 'failed',
      p_error: 'some_error',
    });
    expect(noopErr).toBeNull();

    // Status remains 'sent'
    const { data: stillSentRow } = await admin
      .from('whatsapp_outbox')
      .select('*')
      .eq('id', row.id)
      .single();
    expect(stillSentRow?.status).toBe('sent');
    expect(stillSentRow?.last_error).toBeNull();
  });

  it('10. Anon client access to whatsapp_outbox table and RPCs is denied', async () => {
    // 1. Anon table read denied
    const { error: tableErr } = await anon.from('whatsapp_outbox').select('*');
    expect(tableErr).not.toBeNull();

    // 2. Anon enqueue RPC denied
    const { error: enqueueErr } = await anon.rpc('enqueue_whatsapp_confirmation', {
      p_order_id: randomUUID(),
      p_event_type: 'order_confirmation',
    });
    expect(enqueueErr).not.toBeNull();

    // 3. Anon claim RPC denied
    const { error: claimErr } = await anon.rpc('claim_whatsapp_outbox', { p_limit: 1 });
    expect(claimErr).not.toBeNull();

    // 4. Anon finish RPC denied
    const { error: finishErr } = await anon.rpc('finish_whatsapp_outbox', {
      p_id: randomUUID(),
      p_status: 'sent',
    });
    expect(finishErr).not.toBeNull();
  });
});
