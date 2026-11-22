import { describe, it, expect, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';

// HUNT-008: two parallel settles for the same rider+week must not double-credit.
// 10 iterations x 2 parallel settle_rider_week(50) calls → total_settled == 50.
// Tagged fixture only; settlements deleted before rider (live FK is RESTRICT).
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const isDBConfigured =
  supabaseUrl && !supabaseUrl.includes('your-project') && serviceKey !== '' && serviceKey !== 'placeholder';

const TAG = `ZZ-VERIFY-H008-${Date.now()}`;
let admin: SupabaseClient;
let riderId = '';

async function settle(params: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await admin.rpc('settle_rider_week' as any, params);
  expect(error).toBeNull();
}

describe.skipIf(!isDBConfigured)('HUNT-008 atomic settlement (live)', () => {
  it('parallel settles converge to a single credit over 10 iterations', async () => {
    admin = createClient(supabaseUrl, serviceKey);

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the settlement fixture');
    const { data: tenant, error: tenantError } = await admin
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyTenantId)
      .single();
    if (tenantError || !tenant) throw new Error(`seed tenant: ${tenantError?.message}`);
    const tenantId = tenant.id as string;

    const { data: rider, error: riderError } = await admin
      .from('riders')
      .insert({
        name: `${TAG}_R`,
        phone: `9995${TAG.slice(-5)}`,
        username: `${TAG}_r`.toLowerCase(),
        password_hash: await bcrypt.hash('test123', 10),
        is_active: true,
        is_online: true,
        total_settled: 0,
        total_earnings: 0,
        total_deliveries: 0,
      })
      .select('id')
      .single();
    expect(riderError).toBeNull();
    riderId = (rider as { id: string }).id;

    const { error: membershipError } = await admin.from('rider_memberships').insert({
      restaurant_id: tenantId,
      rider_id: riderId,
      status: 'active',
    });
    expect(membershipError).toBeNull();

    const args = {
      p_restaurant_id: tenantId,
      p_rider_id: riderId,
      p_week_start: '2026-06-15',
      p_week_end: '2026-06-21',
      p_total_deliveries: 2,
      p_total_earnings: 50,
      p_total_bonus: 0,
      p_total_amount: 50,
      p_notes: TAG,
    };
    for (let i = 0; i < 10; i++) {
      await Promise.all([settle(args), settle(args)]);
    }

    const { data: row } = await admin.from('riders').select('total_settled').eq('id', riderId).single();
    const { data: ledger } = await admin.from('rider_settlements').select('total_amount').eq('rider_id', riderId);
    const sum = (ledger as Array<{ total_amount: number }>).reduce((a, s) => a + Number(s.total_amount), 0);
    expect(Number((row as { total_settled: number }).total_settled)).toBe(50);
    expect(sum).toBe(50);
  }, 120000);

  afterAll(async () => {
    if (!isDBConfigured || !riderId) return;
    const svc = createClient(supabaseUrl, serviceKey);
    await svc.from('rider_settlements').delete().eq('rider_id', riderId);
    await svc.from('riders').delete().eq('id', riderId);
    const { count: rc } = await svc.from('riders').select('id', { count: 'exact', head: true }).eq('id', riderId);
    const { count: sc } = await svc
      .from('rider_settlements')
      .select('id', { count: 'exact', head: true })
      .eq('rider_id', riderId);
    expect(rc ?? -1).toBe(0);
    expect(sc ?? -1).toBe(0);
  });
});
