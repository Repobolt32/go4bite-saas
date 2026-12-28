// @vitest-environment node
/**
 * S3 — COD prepaid-only and customer-unreachable (live).
 *
 * Runs only against a throwaway Supabase; skipped when no database is
 * configured. Both tenants are provisioned with a rider and an active
 * membership so a cross-tenant report or cancellation cannot pass by accident.
 * Assertions read the order row, report row, return row/clock, customer flag,
 * rider totals, and provider-facing money fields — not just RPC return values.
 */
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { makeAdmin, tenantTag, provisionTenant, isDBConfigured } from './tenant-helpers';

const TAG = `unreach${Date.now().toString(36)}`;

let seq = 0;
const orderIds: string[] = [];
const riderIds: string[] = [];
const membershipIds: string[] = [];
const batchIds: string[] = [];

let admin: SupabaseClient;
let tenantA = '';
let tenantB = '';

const suite = isDBConfigured ? describe : describe.skip;

async function seedRider(suffix: string): Promise<string> {
  const unique = `${TAG}${seq++}`;
  const { data, error } = await admin
    .from('riders')
    .insert({
      name: unique,
      phone: `${unique}-${suffix}`,
      username: `${unique}_${suffix}`.toLowerCase(),
      password_hash: await bcrypt.hash('unreachable-test-pass', 4),
      is_active: true,
      is_online: true,
      total_deliveries: 0,
      total_earnings: 0,
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed rider failed: ${error?.message}`);
  riderIds.push(data.id as string);
  return data.id as string;
}

async function seedMembership(riderId: string, restaurantId: string): Promise<void> {
  const { data, error } = await admin
    .from('rider_memberships')
    .insert({ rider_id: riderId, restaurant_id: restaurantId, status: 'active' })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed membership failed: ${error?.message}`);
  membershipIds.push(data.id as string);
}

/** Fresh rider with an active membership so the max-2 active-order cap never leaks between tests. */
async function riderAt(restaurantId: string, label: string): Promise<string> {
  const riderId = await seedRider(label);
  await seedMembership(riderId, restaurantId);
  return riderId;
}

async function seedOrder(
  tenantId: string,
  riderId: string,
  overrides: Record<string, unknown> = {},
) {
  const phone = `9${(Date.now() + seq++).toString().slice(-9)}`;
  const { data, error } = await admin
    .from('orders')
    .insert({
      customer_name: TAG,
      customer_phone: phone,
      delivery_address: 'S3 unreachable test',
      items: [{ id: 'x', name: 'Dish', price: 500, quantity: 1 }],
      total_amount: 550,
      delivery_fee: 50,
      discount_amount: 0,
      payment_method: 'online',
      payment_status: 'paid',
      order_status: 'out_for_delivery',
      pickup_otp_verified_at: new Date().toISOString(),
      restaurant_id: tenantId,
      rider_id: riderId,
      rider_earning: 50,
      distance_km: 2,
      lat: 24.79,
      lng: 85.01,
      delivery_code_required: false,
      razorpay_payment_id: `pay_${TAG}_${seq++}`,
      ...overrides,
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed order failed: ${error?.message}`);
  orderIds.push(data.id as string);
  return { id: data.id as string, phone };
}

async function readOrder(id: string) {
  const { data, error } = await admin
    .from('orders')
    .select(
      'order_status, cancelled_by, cancel_reason, cancellation_stage, cancellation_fee_amount, cancellation_refund_amount, rider_earning, payment_status, leave_at_door_at, leave_at_door_lat, leave_at_door_lng, batch_id, batch_index',
    )
    .eq('id', id)
    .single();
  if (error || !data) throw new Error(`read order failed: ${error?.message}`);
  return data;
}

async function readReport(orderId: string) {
  const { data, error } = await admin
    .from('order_unreachable_reports')
    .select('id, status, report_kind, first_call_at, reported_at, cancel_due_at, retry_call_at, resolved_by')
    .eq('order_id', orderId)
    .maybeSingle();
  if (error) throw new Error(`read report failed: ${error?.message}`);
  return data;
}

async function readReturn(orderId: string) {
  const { data, error } = await admin
    .from('order_returns')
    .select('id, status, return_leg_earning, clock_started_at')
    .eq('order_id', orderId)
    .maybeSingle();
  if (error) throw new Error(`read return failed: ${error?.message}`);
  return data;
}

async function riderTotals(riderId: string) {
  const { data, error } = await admin
    .from('riders')
    .select('total_deliveries, total_earnings')
    .eq('id', riderId)
    .single();
  if (error || !data) throw new Error(`read rider failed: ${error?.message}`);
  return { deliveries: Number(data.total_deliveries), earnings: Number(data.total_earnings) };
}

async function setPolicy(tenantId: string, patch: Record<string, unknown>) {
  const { error } = await admin
    .from('restaurant_settings_v2')
    .upsert({ restaurant_id: tenantId, ...patch }, { onConflict: 'restaurant_id' });
  if (error) throw new Error(`settings upsert failed: ${error.message}`);
}

async function callTap(orderId: string, tenantId: string, riderId: string, retry = false) {
  const { data, error } = await admin.rpc('record_customer_call', {
    p_restaurant_id: tenantId,
    p_order_id: orderId,
    p_rider_id: riderId,
    p_lat: 24.79,
    p_lng: 85.01,
    p_is_retry: retry,
  });
  if (error) throw new Error(`record_customer_call failed: ${error.message}`);
  return Array.isArray(data) ? data[0] : data;
}

async function openReport(
  orderId: string,
  tenantId: string,
  riderId: string,
  kind: 'unreachable' | 'refused' = 'unreachable',
) {
  const { data, error } = await admin.rpc('open_unreachable_report', {
    p_restaurant_id: tenantId,
    p_order_id: orderId,
    p_rider_id: riderId,
    p_kind: kind,
    p_lat: 24.79,
    p_lng: 85.01,
  });
  if (error) throw new Error(`open_unreachable_report failed: ${error.message}`);
  return Array.isArray(data) ? data[0] : data;
}

async function resolve(
  orderId: string,
  tenantId: string,
  riderId: string | null,
  opts: {
    actor?: string;
    resolution?: string;
    kind?: string;
    note?: string | null;
    refund?: number;
    fee?: number;
    clock?: string | null;
    prepaidOnly?: boolean;
    requireReport?: boolean;
  } = {},
) {
  const { data, error } = await admin.rpc('resolve_customer_unreachable', {
    p_restaurant_id: tenantId,
    p_order_id: orderId,
    p_rider_id: riderId,
    p_actor: opts.actor ?? 'system',
    p_resolution: opts.resolution ?? 'cancelled',
    p_report_kind: opts.kind ?? 'unreachable',
    p_note: opts.note ?? null,
    p_refund_amount: opts.refund ?? 300,
    p_cancellation_fee: opts.fee ?? 200,
    p_clock_started_at: opts.clock === undefined ? new Date().toISOString() : opts.clock,
    p_set_prepaid_only: opts.prepaidOnly ?? false,
    p_require_report: opts.requireReport ?? true,
  });
  if (error) throw new Error(`resolve_customer_unreachable failed: ${error.message}`);
  return Array.isArray(data) ? data[0] : data;
}

suite('S3 customer-unreachable (live)', () => {
  beforeAll(async () => {
    admin = makeAdmin();
    tenantA = await provisionTenant(admin, `zz${tenantTag()}a`, `${TAG} A`);
    tenantB = await provisionTenant(admin, `zz${tenantTag()}b`, `${TAG} B`);
    await setPolicy(tenantA, {
      cod_enabled: true,
      leave_at_door_enabled: true,
      cancellation_fee_type: 'percentage',
      cancellation_fee: 40,
    });
    await setPolicy(tenantB, {
      cod_enabled: false,
      leave_at_door_enabled: false,
      cancellation_fee_type: 'percentage',
      cancellation_fee: 40,
    });
  });

  beforeEach(() => {
    // Each test seeds its own orders; nothing to reset here.
  });

  afterAll(async () => {
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds);
    if (batchIds.length > 0) await admin.from('batches').delete().in('id', batchIds);
    if (membershipIds.length > 0) await admin.from('rider_memberships').delete().in('id', membershipIds);
    if (riderIds.length > 0) await admin.from('riders').delete().in('id', riderIds);
    if (tenantA) await admin.from('restaurants').delete().eq('id', tenantA);
    if (tenantB) await admin.from('restaurants').delete().eq('id', tenantB);
  });

  it('COD is a per-tenant setting; the settings rows differ', async () => {
    const { data } = await admin
      .from('restaurant_settings_v2')
      .select('restaurant_id, cod_enabled, leave_at_door_enabled')
      .in('restaurant_id', [tenantA, tenantB]);
    const byId = new Map((data ?? []).map((r) => [r.restaurant_id, r]));
    expect(byId.get(tenantA)?.cod_enabled).toBe(true);
    expect(byId.get(tenantB)?.cod_enabled).toBe(false);
  });

  it('prepaid unreachable: call, report, wait, stage-3 money, return, report cancelled', async () => {
    const rider = await riderAt(tenantA, 'prepaid');
    const { id } = await seedOrder(tenantA, rider);
    await callTap(id, tenantA, rider);
    const report = await openReport(id, tenantA, rider);
    expect(report.status).toBe('ok');
    expect(report.cancel_due_at).toBeTruthy();
    // The order stays out for delivery while the report is open.
    expect((await readOrder(id)).order_status).toBe('out_for_delivery');

    const before = await riderTotals(rider);
    const resolved = await resolve(id, tenantA, rider, {
      actor: 'rider',
      refund: 300,
      fee: 200,
    });
    expect(resolved.outcome).toBe('cancelled');

    const order = await readOrder(id);
    expect(order.order_status).toBe('cancelled');
    expect(order.cancelled_by).toBe('customer_unreachable');
    expect(order.cancellation_stage).toBe(3);
    expect(Number(order.cancellation_fee_amount)).toBe(200);
    expect(Number(order.cancellation_refund_amount)).toBe(300);
    expect(Number(order.rider_earning)).toBe(50);
    expect(order.payment_status).toBe('requires_refund');

    const ret = await readReturn(id);
    expect(ret?.status).toBe('pending');
    expect(Number(ret?.return_leg_earning)).toBe(0);
    expect(ret?.clock_started_at).toBeTruthy();

    expect((await readReport(id))?.status).toBe('cancelled');
    const after = await riderTotals(rider);
    // Rider earnings aggregate is credited by settlement, not here; the order
    // carries the pay-once line.
    expect(after.deliveries).toBe(before.deliveries);
  });

  it('COD unreachable: no refund, rider paid once, return created, phone prepaid-only', async () => {
    const rider = await riderAt(tenantA, 'cod');
    const { id, phone } = await seedOrder(tenantA, rider, {
      payment_method: 'cod',
      payment_status: 'pending',
      razorpay_payment_id: null,
    });
    await callTap(id, tenantA, rider);
    await openReport(id, tenantA, rider);

    const resolved = await resolve(id, tenantA, rider, {
      refund: 300,
      fee: 200,
      prepaidOnly: true,
    });
    expect(resolved.outcome).toBe('cancelled');

    const order = await readOrder(id);
    expect(order.cancelled_by).toBe('customer_unreachable');
    expect(Number(order.cancellation_fee_amount)).toBe(0);
    expect(Number(order.cancellation_refund_amount)).toBe(0);
    expect(Number(order.rider_earning)).toBe(50);
    expect(order.payment_status).not.toBe('requires_refund');

    expect((await readReturn(id))?.status).toBe('pending');

    const { data: customer } = await admin
      .from('customers')
      .select('prepaid_only, prepaid_only_order_id')
      .eq('restaurant_id', tenantA)
      .eq('phone', phone)
      .maybeSingle();
    expect(customer?.prepaid_only).toBe(true);
    expect(customer?.prepaid_only_order_id).toBe(id);
  });

  it('a prepaid-only phone at tenant A is unaffected at tenant B', async () => {
    const phone = `9${(Date.now() + 31).toString().slice(-9)}`;
    await admin.from('customers').insert({
      restaurant_id: tenantA,
      phone,
      prepaid_only: true,
      prepaid_only_at: new Date().toISOString(),
    });
    const { data: atA } = await admin
      .from('customers')
      .select('prepaid_only')
      .eq('restaurant_id', tenantA)
      .eq('phone', phone)
      .single();
    const { data: atB } = await admin
      .from('customers')
      .select('prepaid_only')
      .eq('restaurant_id', tenantB)
      .eq('phone', phone)
      .maybeSingle();
    expect(atA?.prepaid_only).toBe(true);
    expect(atB).toBeNull();
  });

  it('customer reached aborts the cancellation without money movement', async () => {
    const rider = await riderAt(tenantA, 'reached');
    const { id } = await seedOrder(tenantA, rider);
    await callTap(id, tenantA, rider);
    await openReport(id, tenantA, rider);
    const { data } = await admin.rpc('mark_customer_reached', {
      p_restaurant_id: tenantA,
      p_order_id: id,
      p_rider_id: rider,
      p_actor: 'rider',
    });
    expect((Array.isArray(data) ? data[0] : data)?.status).toBe('ok');
    expect((await readReport(id))?.status).toBe('reached');
    expect((await readOrder(id)).order_status).toBe('out_for_delivery');

    // A later resolver call finds no open report and writes nothing.
    const resolved = await resolve(id, tenantA, rider);
    expect(resolved.outcome).toBe('no_report');
    expect((await readOrder(id)).order_status).toBe('out_for_delivery');
  });

  it('an owner refusal closes with no refund, rider pay, and the prepaid flag', async () => {
    const rider = await riderAt(tenantA, 'refused');
    const { id, phone } = await seedOrder(tenantA, rider, {
      payment_method: 'cod',
      payment_status: 'pending',
      razorpay_payment_id: null,
    });
    await openReport(id, tenantA, rider, 'refused');
    const resolved = await resolve(id, tenantA, null, {
      actor: 'owner',
      resolution: 'owner_resolved',
      kind: 'refused',
      refund: 0,
      fee: 0,
      prepaidOnly: true,
    });
    expect(resolved.outcome).toBe('cancelled');
    const order = await readOrder(id);
    expect(order.cancel_reason).toBe('customer_refused');
    expect(Number(order.cancellation_refund_amount)).toBe(0);
    const { data: customer } = await admin
      .from('customers')
      .select('prepaid_only')
      .eq('restaurant_id', tenantA)
      .eq('phone', phone)
      .maybeSingle();
    expect(customer?.prepaid_only).toBe(true);
  });

  it('leave-at-door: prepaid delivery records proof, pays once, and closes the report', async () => {
    const rider = await riderAt(tenantA, 'lad');
    const { id } = await seedOrder(tenantA, rider);
    await callTap(id, tenantA, rider);
    await openReport(id, tenantA, rider);
    const before = await riderTotals(rider);

    const { error } = await admin.rpc('deliver_order_leave_at_door', {
      p_restaurant_id: tenantA,
      p_order_id: id,
      p_rider_id: rider,
      p_lat: 24.79,
      p_lng: 85.01,
    });
    expect(error).toBeNull();

    const order = await readOrder(id);
    expect(order.order_status).toBe('delivered');
    expect(order.leave_at_door_at).toBeTruthy();
    expect(order.leave_at_door_lat).toBeCloseTo(24.79);
    expect(Number(order.rider_earning)).toBe(50);
    expect((await readReport(id))?.status).toBe('leave_at_door');

    const after = await riderTotals(rider);
    expect(after.deliveries).toBe(before.deliveries + 1);
    expect(after.earnings).toBeCloseTo(before.earnings + 50);
  });

  it('leave-at-door refuses a COD order', async () => {
    const rider = await riderAt(tenantA, 'lad-cod');
    const { id } = await seedOrder(tenantA, rider, {
      payment_method: 'cod',
      payment_status: 'pending',
      razorpay_payment_id: null,
    });
    const { error } = await admin.rpc('deliver_order_leave_at_door', {
      p_restaurant_id: tenantA,
      p_order_id: id,
      p_rider_id: rider,
      p_lat: 24.79,
      p_lng: 85.01,
    });
    expect(error?.message).toMatch(/prepaid only/i);
    expect((await readOrder(id)).order_status).toBe('out_for_delivery');
  });

  it('batch: stop 2 is blocked without a report and allowed with an open one; the return clock waits', async () => {
    const rider = await riderAt(tenantA, 'batch1');
    const batchId = crypto.randomUUID();
    const { error: batchError } = await admin
      .from('batches')
      .insert({ id: batchId, rider_id: rider, restaurant_id: tenantA });
    if (batchError) throw new Error(`seed batch failed: ${batchError.message}`);
    batchIds.push(batchId);
    const stop1 = await seedOrder(tenantA, rider, {
      batch_id: batchId,
      batch_index: 1,
      delivery_code_required: false,
    });
    const stop2 = await seedOrder(tenantA, rider, {
      batch_id: batchId,
      batch_index: 2,
      delivery_code_required: false,
    });

    // Stop 2 alone is refused.
    const blocked = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: stop2.id,
      p_rider_id: rider,
    });
    expect(blocked.error?.message).toMatch(/deliver stop 1 first/i);

    // Stop 1 unreachable -> stop 2 may deliver.
    await callTap(stop1.id, tenantA, rider);
    const report = await openReport(stop1.id, tenantA, rider);
    expect(report.cancel_due_at).toBeNull();
    const delivered = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: stop2.id,
      p_rider_id: rider,
    });
    expect(delivered.error).toBeNull();

    // Cancel stop 1 now; stop 2 is already delivered, so the clock starts now.
    const resolved = await resolve(stop1.id, tenantA, rider);
    expect(resolved.outcome).toBe('cancelled');
    const ret = await readReturn(stop1.id);
    expect(ret?.status).toBe('pending');
    expect(ret?.clock_started_at).toBeTruthy();

    // The unreachable stop still pays the rider once and creates the return.
    expect(Number((await readOrder(stop1.id)).rider_earning)).toBe(50);
  });

  it('batch: cancel during stop 2 defers the return clock until stop 2 is delivered', async () => {
    const rider = await riderAt(tenantA, 'batch2');
    const batchId = crypto.randomUUID();
    const { error: batchError } = await admin
      .from('batches')
      .insert({ id: batchId, rider_id: rider, restaurant_id: tenantA });
    if (batchError) throw new Error(`seed batch failed: ${batchError.message}`);
    batchIds.push(batchId);
    const stop1 = await seedOrder(tenantA, rider, {
      batch_id: batchId,
      batch_index: 1,
      delivery_code_required: false,
    });
    const stop2 = await seedOrder(tenantA, rider, {
      batch_id: batchId,
      batch_index: 2,
      delivery_code_required: false,
    });

    await callTap(stop1.id, tenantA, rider);
    await openReport(stop1.id, tenantA, rider);
    const resolved = await resolve(stop1.id, tenantA, null, {
      actor: 'owner',
      resolution: 'owner_resolved',
      clock: null,
    });
    expect(resolved.outcome).toBe('cancelled');
    const deferred = await readReturn(stop1.id);
    expect(deferred?.status).toBe('pending');
    expect(deferred?.clock_started_at).toBeNull();

    // Delivering the survivor starts the deferred clock.
    const delivered = await admin.rpc('deliver_order', {
      p_restaurant_id: tenantA,
      p_order_id: stop2.id,
      p_rider_id: rider,
    });
    expect(delivered.error).toBeNull();
    const started = await readReturn(stop1.id);
    expect(started?.clock_started_at).toBeTruthy();
  });

  it('batch: leave-at-door delivers prepaid stop 2 after stop 1 is cancelled', async () => {
    const rider = await riderAt(tenantA, 'batch-lad');
    const batchId = crypto.randomUUID();
    const { error: batchError } = await admin
      .from('batches')
      .insert({ id: batchId, rider_id: rider, restaurant_id: tenantA });
    if (batchError) throw new Error(`seed batch failed: ${batchError.message}`);
    batchIds.push(batchId);
    const stop1 = await seedOrder(tenantA, rider, {
      batch_id: batchId,
      batch_index: 1,
      delivery_code_required: false,
    });
    const stop2 = await seedOrder(tenantA, rider, {
      batch_id: batchId,
      batch_index: 2,
      delivery_code_required: false,
    });

    await callTap(stop1.id, tenantA, rider);
    await openReport(stop1.id, tenantA, rider);
    const resolved = await resolve(stop1.id, tenantA, null, {
      actor: 'owner',
      resolution: 'owner_resolved',
      clock: null,
    });
    expect(resolved.outcome).toBe('cancelled');

    const delivered = await admin.rpc('deliver_order_leave_at_door', {
      p_restaurant_id: tenantA,
      p_order_id: stop2.id,
      p_rider_id: rider,
      p_lat: 24.79,
      p_lng: 85.01,
    });
    expect(delivered.error).toBeNull();
    expect((await readOrder(stop2.id)).order_status).toBe('delivered');
    expect((await readReturn(stop1.id))?.clock_started_at).toBeTruthy();
  });

  it('a cross-tenant rider or tenant cannot resolve another tenant order', async () => {
    const rider = await riderAt(tenantA, 'x-a');
    const foreignRider = await riderAt(tenantB, 'x-b');
    const { id } = await seedOrder(tenantA, rider);
    await callTap(id, tenantA, rider);
    await openReport(id, tenantA, rider);

    const wrongTenant = await resolve(id, tenantB, null, { actor: 'owner' });
    expect(wrongTenant.outcome).toBe('not_found');

    const wrongRider = await resolve(id, tenantA, foreignRider, { actor: 'rider' });
    expect(wrongRider.outcome).toBe('not_found');
    expect((await readOrder(id)).order_status).toBe('out_for_delivery');
  });

  it('two concurrent resolutions produce exactly one cancellation', async () => {
    const rider = await riderAt(tenantA, 'concurrent');
    const { id } = await seedOrder(tenantA, rider);
    await callTap(id, tenantA, rider);
    await openReport(id, tenantA, rider);

    const [first, second] = await Promise.all([
      resolve(id, tenantA, rider, { actor: 'rider' }),
      resolve(id, tenantA, null, { actor: 'owner', resolution: 'owner_resolved' }),
    ]);
    const outcomes = [first.outcome, second.outcome].sort();
    expect(outcomes.filter((o) => o === 'cancelled')).toHaveLength(1);
    expect((await readOrder(id)).order_status).toBe('cancelled');
  });
});
