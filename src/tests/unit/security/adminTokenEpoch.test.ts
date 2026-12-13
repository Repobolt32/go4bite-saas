// @vitest-environment node
/**
 * S4-02: admin sessions are bound to one account and one restaurant and are
 * re-validated against live statuses and epochs on every request.
 *
 * The real JWT signer/verifier runs here; only the database and the request
 * context are in-memory doubles.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  tenant: null as { id: string; slug: string; name: string } | null,
  accountStatus: 'active' as string,
  accountEpoch: 0,
  memberStatus: 'active' as string,
  memberRole: 'owner' as string,
  memberEpoch: 0,
  accountReadError: false,
  memberReadError: false,
  cookieStore: {} as Record<string, string>,
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (state.cookieStore[name] ? { value: state.cookieStore[name] } : undefined),
    set: (name: string, value: string) => {
      state.cookieStore[name] = value;
    },
    delete: (name: string) => {
      delete state.cookieStore[name];
    },
  }),
}));

vi.mock('@/lib/tenant', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant')>('@/lib/tenant');
  return {
    ...actual,
    requireTenant: async () => {
      if (!state.tenant) throw new actual.TenantResolutionError('Unknown restaurant');
      return state.tenant;
    },
  };
});

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table !== 'accounts') throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () =>
              state.accountReadError
                ? { data: null, error: { code: 'XX000' } }
                : {
                    data: { status: state.accountStatus, token_version: state.accountEpoch },
                    error: null,
                  },
          }),
        }),
      };
    },
  },
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () =>
          state.memberReadError
            ? { data: null, error: { code: 'XX000' } }
            : {
                data: {
                  role: state.memberRole,
                  status: state.memberStatus,
                  token_version: state.memberEpoch,
                },
                error: null,
              },
      }),
    }),
  }),
}));

import { signAdminSession, verifyAdminSession } from '@/lib/auth';

const ACCOUNT_ID = '11111111-1111-1111-1111-111111111111';
const TENANT_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

async function mint(overrides: Partial<Parameters<typeof signAdminSession>[0]> = {}) {
  return signAdminSession({
    accountId: ACCOUNT_ID,
    tenantId: TENANT_A,
    membershipTokenVersion: 2,
    accountTokenVersion: 5,
    ...overrides,
  });
}

beforeEach(() => {
  process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long';
  state.tenant = { id: TENANT_A, slug: 'spice-garden', name: 'Spice Garden' };
  state.accountStatus = 'active';
  state.accountEpoch = 5;
  state.memberStatus = 'active';
  state.memberRole = 'owner';
  state.memberEpoch = 2;
  state.accountReadError = false;
  state.memberReadError = false;
  state.cookieStore = {};
});

describe('verifyAdminSession', () => {
  it('accepts a session whose tenant, statuses, and epochs all match', async () => {
    state.cookieStore['__Host-admin_session'] = await mint();
    await expect(verifyAdminSession()).resolves.toEqual({
      success: true,
      session: {
        role: 'admin',
        accountId: ACCOUNT_ID,
        tenantId: TENANT_A,
        memberRole: 'owner',
      },
    });
  });

  it('rejects a session minted for another restaurant', async () => {
    state.cookieStore['__Host-admin_session'] = await mint({ tenantId: TENANT_A });
    state.tenant = { id: TENANT_B, slug: 'pizza-place', name: 'Pizza Place' };
    await expect(verifyAdminSession()).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
  });

  it('rejects a disabled account', async () => {
    state.cookieStore['__Host-admin_session'] = await mint();
    state.accountStatus = 'disabled';
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: false });
  });

  it('rejects a disabled membership', async () => {
    state.cookieStore['__Host-admin_session'] = await mint();
    state.memberStatus = 'disabled';
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: false });
  });

  it('rejects after the account epoch is bumped (password change)', async () => {
    state.cookieStore['__Host-admin_session'] = await mint();
    state.accountEpoch = 6;
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: false });
  });

  it('rejects after the membership epoch is bumped (logout)', async () => {
    state.cookieStore['__Host-admin_session'] = await mint();
    state.memberEpoch = 3;
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: false });
  });

  it('rejects a suspended/unknown path tenant', async () => {
    state.cookieStore['__Host-admin_session'] = await mint();
    state.tenant = null;
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: false });
  });

  it('rejects a legacy token without account/tenant/epoch claims', async () => {
    const { SignJWT } = await import('jose');
    const { getRoleSecret, JWT_ISSUER, ROLE_AUDIENCE } = await import('@/lib/jwtSecrets');
    const legacy = await new SignJWT({ role: 'admin', token_version: 0 })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(ROLE_AUDIENCE.admin)
      .setIssuedAt()
      .setExpirationTime('24h')
      .sign(getRoleSecret('admin'));
    state.cookieStore['__Host-admin_session'] = legacy;
    await expect(verifyAdminSession()).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
  });

  it('marks a transient database failure as unavailable, not a bad credential', async () => {
    state.cookieStore['__Host-admin_session'] = await mint();
    state.accountReadError = true;
    await expect(verifyAdminSession()).resolves.toMatchObject({
      success: false,
      error: 'Service Unavailable',
      unavailable: true,
    });
  });

  it('never accepts the retired admin_session cookie', async () => {
    state.cookieStore['admin_session'] = await mint();
    await expect(verifyAdminSession()).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
  });
});
