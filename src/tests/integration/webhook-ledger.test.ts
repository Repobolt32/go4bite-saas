import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { provisionTenant, tenantTag } from './tenancy/tenant-helpers';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

const isDBConfigured =
  supabaseUrl &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder' &&
  anonKey !== '' &&
  !anonKey.includes('your-anon-key');

describe.skipIf(!isDBConfigured)('I-2 webhook ledger status lifecycle (live DB)', () => {
  const admin: SupabaseClient = createClient(supabaseUrl, serviceKey);
  const anon: SupabaseClient = createClient(supabaseUrl, anonKey);
  const tag = tenantTag();
  const testEventId = `evt_int_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const tenantIds: string[] = [];
  let tenantA = '';
  let tenantB = '';

  beforeAll(async () => {
    if (!isDBConfigured) return;
    tenantA = await provisionTenant(admin, `zz-ledger-a-${tag}`, `${tag} ledger A`);
    tenantB = await provisionTenant(admin, `zz-ledger-b-${tag}`, `${tag} ledger B`);
    tenantIds.push(tenantA, tenantB);
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    await admin.from('webhook_events').delete().like('event_id', 'evt_int_%');
    await admin.from('webhook_events').delete().like('event_id', 'evt_shared_%');
    if (tenantIds.length > 0) {
      await admin.from('restaurant_settings_v2').delete().in('restaurant_id', tenantIds);
      await admin.from('restaurants').delete().in('id', tenantIds);
    }
  });

  it('lifecycle transitions: claimed -> in_flight -> reclaim on timeout -> processed -> duplicate', async () => {
    // 1. First claim: claimed
    const { data: claim1 } = await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: testEventId,
      p_event_type: 'payment.captured',
      p_payload: { test: true },
    });
    expect(claim1).toBe('claimed');

    // 2. Immediate re-claim while processing: in_flight
    const { data: claim2 } = await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: testEventId,
      p_event_type: 'payment.captured',
      p_payload: { test: true },
    });
    expect(claim2).toBe('in_flight');

    // 3. Backdate updated_at > 10 min: reclaim
    const pastTime = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    await admin
      .from('webhook_events')
      .update({ updated_at: pastTime })
      .eq('restaurant_id', tenantA)
      .eq('event_id', testEventId);

    const { data: claim3 } = await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: testEventId,
      p_event_type: 'payment.captured',
      p_payload: { test: true },
    });
    expect(claim3).toBe('reclaim');

    // 4. Finalize as processed: re-claim returns duplicate
    const { data: finProcessed } = await admin.rpc('finalize_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: testEventId,
      p_status: 'processed',
    });
    expect(finProcessed).toBe(true);

    const { data: claim4 } = await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: testEventId,
      p_event_type: 'payment.captured',
    });
    expect(claim4).toBe('duplicate');

    // 5. Finalize as failed: reclaim succeeds
    const failEventId = `evt_int_fail_${Date.now()}`;
    await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: failEventId,
      p_event_type: 'payment.captured',
    });
    await admin.rpc('finalize_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: failEventId,
      p_status: 'failed',
      p_last_error: 'transient 500',
    });

    const { data: claimFailRetry } = await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: failEventId,
      p_event_type: 'payment.captured',
    });
    expect(claimFailRetry).toBe('reclaim');
  });

  it('persists an ack note on processed events and increments attempts on reclaim', async () => {
    const noteEventId = `evt_int_note_${Date.now()}`;
    await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: noteEventId,
      p_event_type: 'payment.failed',
    });
    await admin.rpc('finalize_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: noteEventId,
      p_status: 'failed',
      p_last_error: 'transient 500',
    });
    await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: noteEventId,
      p_event_type: 'payment.failed',
    });

    const { data: finProcessed } = await admin.rpc('finalize_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: noteEventId,
      p_status: 'processed',
      p_last_error: 'payment.failed: no order for razorpay_order_id=rzp_orphan',
    });
    expect(finProcessed).toBe(true);

    const { data: row } = await admin
      .from('webhook_events')
      .select('status, last_error, attempts')
      .eq('restaurant_id', tenantA)
      .eq('event_id', noteEventId)
      .single();
    expect(row?.status).toBe('processed');
    expect(row?.last_error).toBe('payment.failed: no order for razorpay_order_id=rzp_orphan');
    expect(row?.attempts).toBe(2);
  });

  it('deduplicates the same provider event id per tenant independently (S4-08)', async () => {
    const sharedId = `evt_shared_${Date.now()}`;

    // The same provider event id is claimed once at each restaurant.
    const { data: claimA } = await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: sharedId,
      p_event_type: 'payment.captured',
    });
    const { data: claimB } = await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantB,
      p_event_id: sharedId,
      p_event_type: 'payment.captured',
    });
    expect(claimA).toBe('claimed');
    expect(claimB).toBe('claimed');

    // A redelivery at A is a duplicate only after A processes it; B is still
    // independently in flight.
    await admin.rpc('finalize_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: sharedId,
      p_status: 'processed',
    });
    const { data: duplicateA } = await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: sharedId,
      p_event_type: 'payment.captured',
    });
    expect(duplicateA).toBe('duplicate');

    const { data: claimB2 } = await admin.rpc('claim_webhook_event', {
      p_restaurant_id: tenantB,
      p_event_id: sharedId,
      p_event_type: 'payment.captured',
    });
    expect(claimB2).toBe('in_flight');

    const { data: rows } = await admin
      .from('webhook_events')
      .select('restaurant_id, event_id, status')
      .eq('event_id', sharedId)
      .order('restaurant_id', { ascending: true });
    expect(rows).toHaveLength(2);
    expect(new Set(rows?.map((r) => r.restaurant_id))).toEqual(new Set([tenantA, tenantB]));
  });

  it('denies anon access to table and functions', async () => {
    const { error: selectErr } = await anon.from('webhook_events').select('*').limit(1);
    expect(selectErr).not.toBeNull();

    const { error: rpcErr } = await anon.rpc('claim_webhook_event', {
      p_restaurant_id: tenantA,
      p_event_id: 'evt_anon_test',
      p_event_type: 'test',
    });
    expect(rpcErr).not.toBeNull();
  });
});
