// @vitest-environment node
/**
 * S4-04 — tenant-bound rider sessions and the membership gate.
 *
 * Uses the real jose sign/verify path (no '@/lib/auth' mock) and mocks only the
 * DB/tenant lookups, so the claims, path binding, and epoch comparison are the
 * production code under test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

interface MembershipRow {
  id: string;
  restaurant_id: string;
  status: string;
  membership_epoch: number;
}

const state = vi.hoisted(() => ({
  slug: 'spice-garden' as string | null,
  memberships: {
    'spice-garden': '11111111-1111-4111-8111-111111111111',
    'pizza-place': '22222222-2222-4222-8222-222222222222',
  } as Record<string, string>,
  membership: {
    id: 'membership-a',
    restaurant_id: '11111111-1111-4111-8111-111111111111',
    status: 'active',
    membership_epoch: 3,
  } as MembershipRow | null,
  membershipError: null as unknown,
}));

vi.mock('@/lib/tenant', () => {
  class TenantResolutionError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'TenantResolutionError';
    }
  }
  return {
    TenantResolutionError,
    getTenantSlugFromHeaders: async () => state.slug,
    requireTenant: async () => {
      if (!state.slug || !state.memberships[state.slug]) {
        throw new TenantResolutionError('unknown tenant');
      }
      return {
        id: state.memberships[state.slug],
        slug: state.slug,
        name: 'Tenant',
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      };
    },
  };
});

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: (tenantId: string) => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data: state.membershipError
            ? null
            : state.membership && state.membership.restaurant_id === tenantId
              ? state.membership
              : null,
          error: state.membershipError,
        }),
      }),
    }),
  }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: { token_version: 0, is_active: true },
            error: null,
          }),
        }),
      }),
    }),
  },
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));

process.env.JWT_SECRET = 'rider-session-binding-test-secret-0123456789abcdef';

const RIDER_ID = '33333333-3333-4333-8333-333333333333';
const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

async function mint(overrides: {
  tenantId?: string | null;
  membershipEpoch?: number | null;
  tokenVersion?: number;
} = {}): Promise<string> {
  const { signRiderSession } = await import('@/lib/auth');
  return signRiderSession(
    {
      id: RIDER_ID,
      name: 'Ravi',
      phone: '+911234567890',
      tenantId: overrides.tenantId === undefined ? TENANT_A : overrides.tenantId,
      membershipEpoch:
        overrides.membershipEpoch === undefined ? 3 : overrides.membershipEpoch,
    },
    overrides.tokenVersion ?? 0
  );
}

async function gate(token: string) {
  const { requireRiderMembership } = await import('@/lib/auth');
  return requireRiderMembership(token);
}

describe('S4-04 rider membership gate', () => {
  beforeEach(() => {
    state.slug = 'spice-garden';
    state.membership = {
      id: 'membership-a',
      restaurant_id: TENANT_A,
      status: 'active',
      membership_epoch: 3,
    };
    state.membershipError = null;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('accepts a token whose tenant and membership epoch match an active membership', async () => {
    const result = await gate(await mint());
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.tenantId).toBe(TENANT_A);
    expect(result.membership).toEqual({
      id: 'membership-a',
      restaurantId: TENANT_A,
      epoch: 3,
    });
  });

  it('rejects a stale epoch after disconnect/logout bumped the membership', async () => {
    state.membership = { ...state.membership!, membership_epoch: 4 };
    const result = await gate(await mint({ membershipEpoch: 3 }));
    expect(result).toMatchObject({ success: false, error: 'Unauthorized' });
  });

  it('rejects a disconnected membership', async () => {
    state.membership = { ...state.membership!, status: 'disconnected' };
    const result = await gate(await mint());
    expect(result).toMatchObject({ success: false, error: 'Unauthorized' });
  });

  it('rejects a token minted at another restaurant on this restaurant path', async () => {
    state.slug = 'pizza-place';
    state.membership = {
      id: 'membership-b',
      restaurant_id: TENANT_B,
      status: 'active',
      membership_epoch: 3,
    };
    const result = await gate(await mint({ tenantId: TENANT_A }));
    expect(result).toMatchObject({ success: false, error: 'Unauthorized' });
  });

  it('rejects a pre-membership identity token for delivery actions', async () => {
    const result = await gate(await mint({ membershipEpoch: null }));
    expect(result).toMatchObject({ success: false, error: 'Unauthorized' });
  });

  it('rejects a token with no restaurant claim', async () => {
    const result = await gate(await mint({ tenantId: null }));
    expect(result).toMatchObject({ success: false, error: 'Unauthorized' });
  });

  it('uses the token tenant at the apex (no slug)', async () => {
    state.slug = null;
    const result = await gate(await mint({ tenantId: TENANT_A }));
    expect(result.success).toBe(true);
    if (result.success) expect(result.tenantId).toBe(TENANT_A);
  });
});
