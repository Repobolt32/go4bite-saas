// @vitest-environment node
/**
 * S2-01 — rider membership and join codes (live, two tenants).
 *
 * Runs only against a throwaway Supabase configured through
 * NEXT_PUBLIC_SUPABASE_URL + a service key; skipped when no database is
 * configured. Both tenants hold a rider so an empty-database pass cannot hide
 * a cross-tenant leak.
 *
 * Drives the real server actions at the action boundary:
 *   rider joins A -> refused at B -> disconnects -> joins B.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  disconnectRiderMembership,
  generateRiderJoinCode,
  redeemRiderJoinCode,
} from '@/app/actions/riderMembershipActions';
import { getAllRiders } from '@/app/actions/riderManagementActions';
import {
  isDBConfigured,
  makeAdmin,
  provisionTenant,
  tenantTag,
} from '../tenancy/tenant-helpers';
import { RIDER_ALREADY_ACTIVE_ERROR } from '@/lib/riderMembership';

const provider = vi.hoisted(() => ({
  slug: '',
  riderId: '',
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: async () => ({ success: true, session: { role: 'admin' } }),
  verifyRiderToken: async () =>
    provider.riderId
      ? {
          success: true,
          session: { id: provider.riderId, name: 'Live Rider', phone: '9000000000' },
        }
      : { success: false, error: 'Unauthorized' },
  // S4-04: redemption re-mints the session with the new membership epoch.
  reissueRiderSession: async () => 'reissued-live-token',
}));

vi.mock('next/headers', () => ({
  headers: async () => {
    const h = new Headers();
    if (provider.slug) h.set('x-go4bite-tenant', provider.slug);
    return h;
  },
  cookies: async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: () => {},
}));

function asOwnerAt(slug: string) {
  provider.slug = slug;
}

function asRiderAt(riderId: string, slug: string) {
  provider.riderId = riderId;
  provider.slug = slug;
}

const live = isDBConfigured;

(live ? describe : describe.skip)('S2-01 rider membership and join codes (live)', () => {
  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let slugA: string;
  let slugB: string;
  let riderA: string;
  let riderB: string;

  beforeAll(async () => {
    admin = makeAdmin();
    const tag = tenantTag();
    slugA = `${tag}-a`;
    slugB = `${tag}-b`;
    tenantA = await provisionTenant(admin, slugA, 'Membership Tenant A');
    tenantB = await provisionTenant(admin, slugB, 'Membership Tenant B');

    const suffix = Date.now().toString().slice(-7);
    const insertRider = async (label: string, phone: string) => {
      const { data, error } = await admin
        .from('riders')
        .insert({
          username: `${tag}${label}`,
          phone,
          password_hash: 'hash',
          name: `Live Rider ${label}`,
          is_active: true,
          is_online: false,
        })
        .select('id')
        .single();
      if (error || !data) throw new Error(`seed rider failed: ${error?.message}`);
      return data.id as string;
    };

    riderA = await insertRider('a', `9${suffix}01`);
    riderB = await insertRider('b', `9${suffix}02`);
  }, 30_000);

  afterAll(async () => {
    if (!admin) return;
    await admin.from('riders').delete().in('id', [riderA, riderB]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
  }, 30_000);

  it('joins A, is refused at B, disconnects, and joins B; the owner lists only their tenant members', async () => {
    // Rider B joins B first, so both tenants hold a rider throughout.
    asOwnerAt(slugB);
    const codeB = await generateRiderJoinCode();
    expect(codeB.success).toBe(true);

    asRiderAt(riderB, slugB);
    const riderBJoined = await redeemRiderJoinCode('token-b', codeB.data!.code);
    expect(riderBJoined.success).toBe(true);

    // Rider A joins A.
    asOwnerAt(slugA);
    const codeA = await generateRiderJoinCode();
    expect(codeA.success).toBe(true);
    expect(codeA.data?.code).toMatch(/^\d{6}$/);

    asRiderAt(riderA, slugA);
    const joinedA = await redeemRiderJoinCode('token-a', codeA.data!.code);
    expect(joinedA.success).toBe(true);
    expect(joinedA.data?.restaurantId).toBe(tenantA);

    const membershipA = await admin
      .from('rider_memberships')
      .select('restaurant_id, status, membership_epoch')
      .eq('rider_id', riderA)
      .single();
    expect(membershipA.data).toMatchObject({ restaurant_id: tenantA, status: 'active' });

    // Owner rider list is tenant-scoped: A sees A's rider, B sees B's rider.
    asOwnerAt(slugA);
    const listA = await getAllRiders();
    expect(listA.success).toBe(true);
    expect(listA.data?.map((r) => r.id)).toEqual([riderA]);

    asOwnerAt(slugB);
    const listB = await getAllRiders();
    expect(listB.success).toBe(true);
    expect(listB.data?.map((r) => r.id)).toEqual([riderB]);

    // The same rider is refused at B with the stable disconnect-first message,
    // and no B membership is created.
    const codeB2 = await generateRiderJoinCode();
    expect(codeB2.success).toBe(true);

    asRiderAt(riderA, slugB);
    const refusedAtB = await redeemRiderJoinCode('token-a', codeB2.data!.code);
    expect(refusedAtB.success).toBe(false);
    expect(refusedAtB.error).toBe(RIDER_ALREADY_ACTIVE_ERROR);

    const membershipsA = await admin
      .from('rider_memberships')
      .select('restaurant_id, status')
      .eq('rider_id', riderA);
    expect(membershipsA.data).toEqual([{ restaurant_id: tenantA, status: 'active' }]);

    // Disconnect from A, then join B.
    asRiderAt(riderA, slugA);
    const disconnected = await disconnectRiderMembership('token-a');
    expect(disconnected.success).toBe(true);

    const afterDisconnect = await admin
      .from('rider_memberships')
      .select('status, membership_epoch, ended_at')
      .eq('rider_id', riderA)
      .eq('restaurant_id', tenantA)
      .single();
    expect(afterDisconnect.data?.status).toBe('disconnected');
    expect(afterDisconnect.data?.ended_at).not.toBeNull();
    expect(afterDisconnect.data?.membership_epoch).toBe(2);

    const riderIdentity = await admin
      .from('riders')
      .select('token_version')
      .eq('id', riderA)
      .single();
    expect(riderIdentity.data?.token_version).toBe(0);

    asRiderAt(riderA, slugB);
    const joinedB = await redeemRiderJoinCode('token-a', codeB2.data!.code);
    expect(joinedB.success).toBe(true);
    expect(joinedB.data?.restaurantId).toBe(tenantB);

    const finalMemberships = await admin
      .from('rider_memberships')
      .select('restaurant_id, status')
      .eq('rider_id', riderA)
      .order('restaurant_id');
    expect(finalMemberships.data).toEqual(
      expect.arrayContaining([
        { restaurant_id: tenantA, status: 'disconnected' },
        { restaurant_id: tenantB, status: 'active' },
      ])
    );
  }, 60_000);
});
