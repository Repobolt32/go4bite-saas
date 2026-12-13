// @vitest-environment node
/**
 * S4-02 account-based admin auth: tenant email/password login, membership
 * gating, membership-only logout, and account-wide password revocation.
 *
 * The action layer is exercised with an in-memory request context (tenant
 * header + cookie jar) and an in-memory database double that records every
 * write, so the tests assert the payloads the action would persist.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import bcrypt from 'bcryptjs';

const state = vi.hoisted(() => ({
  tenant: null as { id: string; slug: string; name: string } | null,
  account: null as {
    id: string;
    email: string;
    password_hash: string;
    token_version: number;
    status: string;
  } | null,
  member: null as { role: string; status: string; token_version: number } | null,
  memberships: [] as { restaurant_id: string; token_version: number }[],
  restaurantMembers: [] as { restaurant_id: string; role: string; status: string }[],
  restaurants: [] as { id: string; name: string; slug: string | null; status: string }[],
  targetTenant: null as {
    id: string;
    slug: string;
    name: string;
    status: string;
    timezone: string;
    currency: string;
  } | null,
  totpConfirmed: false,
  accountUpdates: [] as Record<string, unknown>[],
  membershipUpdates: [] as Record<string, unknown>[],
  failAccountRead: false,
  failMembershipList: false,
  failRestaurantList: false,
}));

vi.mock('@/lib/tenant', () => {
  class TenantResolutionError extends Error {}
  return {
    requireTenant: async () => {
      if (!state.tenant) throw new TenantResolutionError('Unknown restaurant');
      return state.tenant;
    },
    resolveTenantBySlug: async (slug: string) => {
      if (!state.targetTenant) return null;
      return state.targetTenant.slug === slug ? state.targetTenant : null;
    },
    TenantResolutionError,
  };
});

function accountQuery() {
  return {
    select: () => ({
      eq: () => ({
        maybeSingle: async () => {
          if (state.failAccountRead) return { data: null, error: { code: 'XX000' } };
          return { data: state.account, error: null };
        },
      }),
    }),
    update: (patch: Record<string, unknown>) => ({
      eq: async () => {
        state.accountUpdates.push(patch);
        return { error: null };
      },
    }),
  };
}

function membersQuery() {
  return {
    select: (columns: string) => ({
      eq: async () => {
        if (columns.includes('role')) {
          return state.failMembershipList
            ? { data: null, error: { code: 'XX000' } }
            : { data: state.restaurantMembers, error: null };
        }
        return { data: state.memberships, error: null };
      },
    }),
  };
}

function restaurantsQuery() {
  return {
    select: () => ({
      in: async () =>
        state.failRestaurantList
          ? { data: null, error: { code: 'XX000' } }
          : { data: state.restaurants, error: null },
    }),
  };
}

function totpQuery() {
  return {
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data: { confirmed_at: state.totpConfirmed ? '2026-12-13T00:00:00Z' : null },
          error: null,
        }),
      }),
    }),
  };
}

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'accounts') return accountQuery();
      if (table === 'restaurant_members') return membersQuery();
      if (table === 'restaurants') return restaurantsQuery();
      if (table === 'owner_totp') return totpQuery();
      throw new Error(`unexpected table ${table}`);
    },
    rpc: async () => ({ data: null, error: null }),
  },
}));

const tenantDbMocks = vi.hoisted(() => ({
  select: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: () => ({
    select: tenantDbMocks.select,
    update: tenantDbMocks.update,
  }),
}));

const cookieJar = vi.hoisted(() => ({
  set: vi.fn(),
  delete: vi.fn(),
  get: vi.fn(),
}));
const headerGet = vi.hoisted(() => vi.fn((name: string) => (name === 'x-real-ip' ? '198.51.100.7' : null)));

vi.mock('next/headers', () => ({
  cookies: async () => cookieJar,
  headers: async () => ({ get: headerGet }),
}));

vi.mock('@/lib/license', () => ({
  checkLicense: vi.fn().mockResolvedValue({ state: 'active' }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn().mockReturnValue({ allowed: true }),
}));

const throttleMocks = vi.hoisted(() => ({
  consumeAuthAttempt: vi.fn(),
  clearAuthAttempts: vi.fn(),
}));

vi.mock('@/lib/authThrottle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/authThrottle')>();
  return {
    ...actual,
    consumeAuthAttempt: throttleMocks.consumeAuthAttempt,
    clearAuthAttempts: throttleMocks.clearAuthAttempts,
  };
});

const authMocks = vi.hoisted(() => ({
  signAdminSession: vi.fn().mockResolvedValue('mock-admin-token'),
  verifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  signAdminSession: authMocks.signAdminSession,
  verifyAdminSession: authMocks.verifyAdminSession,
}));

vi.mock('@/lib/breachedPassword', () => ({
  checkBreachedPassword: vi.fn().mockResolvedValue('safe'),
}));

import {
  login,
  logout,
  changePassword,
  verifyAccountPassword,
  listAdminRestaurants,
  switchAdminRestaurant,
} from '@/app/actions/authActions';
import { checkLicense } from '@/lib/license';

const PASSWORD = 'CorrectHorseBatteryStaple123!';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
const ACCOUNT_ID = '11111111-1111-1111-1111-111111111111';
const TENANT_ID = '22222222-2222-2222-2222-222222222222';

function resetState() {
  state.tenant = { id: TENANT_ID, slug: 'spice-garden', name: 'Spice Garden' };
  state.account = {
    id: ACCOUNT_ID,
    email: 'asha@example.test',
    password_hash: PASSWORD_HASH,
    token_version: 3,
    status: 'active',
  };
  state.member = { role: 'owner', status: 'active', token_version: 7 };
  state.memberships = [{ restaurant_id: TENANT_ID, token_version: 7 }];
  state.restaurantMembers = [
    { restaurant_id: TENANT_ID, role: 'owner', status: 'active' },
  ];
  state.restaurants = [
    { id: TENANT_ID, name: 'Spice Garden', slug: 'spice-garden', status: 'active' },
  ];
  state.targetTenant = null;
  state.totpConfirmed = false;
  state.accountUpdates = [];
  state.membershipUpdates = [];
  state.failAccountRead = false;
  state.failMembershipList = false;
  state.failRestaurantList = false;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long';
  resetState();
  throttleMocks.consumeAuthAttempt.mockResolvedValue({
    allowed: true,
    remaining: 4,
    retryAfterSeconds: 0,
  });
  throttleMocks.clearAuthAttempts.mockResolvedValue(undefined);
  tenantDbMocks.select.mockImplementation(() => ({
    eq: () => ({
      maybeSingle: async () => ({ data: state.member, error: null }),
    }),
  }));
  tenantDbMocks.update.mockImplementation(
    (_table: string, patch: Record<string, unknown>) => ({
      eq: async () => {
        state.membershipUpdates.push(patch);
        return { error: null };
      },
    })
  );
  authMocks.verifyAdminSession.mockResolvedValue({
    success: true,
    session: {
      role: 'admin',
      accountId: ACCOUNT_ID,
      tenantId: TENANT_ID,
      memberRole: 'owner',
    },
  });
});

describe('login (account + membership)', () => {
  it('mints a session bound to the account and restaurant epochs', async () => {
    const result = await login('asha@example.test', PASSWORD);

    expect(result.success).toBe(true);
    expect(authMocks.signAdminSession).toHaveBeenCalledWith({
      accountId: ACCOUNT_ID,
      tenantId: TENANT_ID,
      membershipTokenVersion: 7,
      accountTokenVersion: 3,
    });
    expect(cookieJar.set).toHaveBeenCalledWith(
      '__Host-admin_session',
      'mock-admin-token',
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'strict', path: '/' })
    );
  });

  it('normalizes the email before lookup (case-insensitive)', async () => {
    const result = await login('  ASHA@Example.Test ', PASSWORD);
    expect(result.success).toBe(true);
  });

  it('rejects a wrong password with the generic error and sets no session', async () => {
    const result = await login('asha@example.test', 'not-the-password');
    expect(result).toEqual({ success: false, error: 'Invalid email or password' });
    expect(authMocks.signAdminSession).not.toHaveBeenCalled();
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('rejects an unknown email with the same generic error', async () => {
    state.account = null;
    const result = await login('nobody@example.test', PASSWORD);
    expect(result).toEqual({ success: false, error: 'Invalid email or password' });
    expect(authMocks.signAdminSession).not.toHaveBeenCalled();
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('rejects a disabled account', async () => {
    state.account!.status = 'disabled';
    const result = await login('asha@example.test', PASSWORD);
    expect(result).toEqual({ success: false, error: 'Invalid email or password' });
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('rejects an account with no membership at the URL restaurant', async () => {
    state.member = null;
    const result = await login('asha@example.test', PASSWORD);
    expect(result).toEqual({ success: false, error: 'Invalid email or password' });
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('rejects a disabled membership', async () => {
    state.member!.status = 'disabled';
    const result = await login('asha@example.test', PASSWORD);
    expect(result).toEqual({ success: false, error: 'Invalid email or password' });
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('fails closed when the path restaurant is unknown or suspended', async () => {
    state.tenant = null;
    const result = await login('asha@example.test', PASSWORD);
    expect(result).toEqual({ success: false, error: 'Invalid email or password' });
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('returns a TOTP challenge (no cookie) when the tenant has a confirmed TOTP row', async () => {
    state.totpConfirmed = true;
    const result = await login('asha@example.test', PASSWORD);
    expect(result.success).toBe(true);
    expect(result.data?.requiresTotp).toBe(true);
    expect(result.data?.challengeToken).toEqual(expect.any(String));
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('throttles per account (hashed email) as well as per IP and tenant-global', async () => {
    await login('asha@example.test', PASSWORD);

    const keys = throttleMocks.consumeAuthAttempt.mock.calls.map((call) => call[0] as string);
    expect(keys.some((key) => key.includes('admin:login:ip:'))).toBe(true);
    expect(keys.some((key) => key === `tenant:${TENANT_ID}:admin:login:global`)).toBe(true);
    const accountKey = keys.find((key) => key.includes('admin:login:account:'));
    expect(accountKey).toMatch(/^tenant:[0-9a-f-]+:admin:login:account:[0-9a-f]{64}$/);
    // The raw email never appears in a throttle key.
    expect(accountKey?.includes('asha')).toBe(false);

    const cleared = throttleMocks.clearAuthAttempts.mock.calls[0][0] as string[];
    expect(cleared.some((key) => key.includes('admin:login:ip:'))).toBe(true);
    expect(cleared.some((key) => key.includes('admin:login:account:'))).toBe(true);
  });

  it('refuses login when no JWT secret is configured', async () => {
    delete process.env.JWT_SECRET;
    delete process.env.JWT_ADMIN_SECRET;
    const result = await login('asha@example.test', PASSWORD);
    expect(result).toEqual({ success: false, error: 'Server configuration error' });
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('keeps grace-period login so the owner can renew, and blocks a locked license', async () => {
    vi.mocked(checkLicense).mockResolvedValueOnce({ state: 'grace' } as never);
    await expect(login('asha@example.test', PASSWORD)).resolves.toMatchObject({ success: true });

    vi.mocked(checkLicense).mockResolvedValueOnce({
      state: 'locked',
      message: 'Plan expired or deactivated. Contact support to renew.',
    } as never);
    const locked = await login('asha@example.test', PASSWORD);
    expect(locked.success).toBe(false);
    expect(locked.error).toContain('renew');
  });
});

describe('verifyAccountPassword', () => {
  it('accepts the account password and rejects another', async () => {
    await expect(verifyAccountPassword(ACCOUNT_ID, PASSWORD)).resolves.toBe(true);
    await expect(verifyAccountPassword(ACCOUNT_ID, 'wrong')).resolves.toBe(false);
  });

  it('rejects a disabled account', async () => {
    state.account!.status = 'disabled';
    await expect(verifyAccountPassword(ACCOUNT_ID, PASSWORD)).resolves.toBe(false);
  });
});

describe('logout (membership-only revocation)', () => {
  it('bumps only the current membership epoch and clears the cookie', async () => {
    const result = await logout();
    expect(result).toEqual({ success: true });
    expect(state.membershipUpdates).toEqual([{ token_version: 8 }]);
    expect(state.accountUpdates).toEqual([]);
    expect(cookieJar.delete).toHaveBeenCalledWith('__Host-admin_session');
  });
});

describe('changePassword (account-wide revocation)', () => {
  const NEW_PASSWORD = 'BrandNewSecurePassword2026!';

  it('rejects without a session', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const result = await changePassword(PASSWORD, NEW_PASSWORD);
    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(state.accountUpdates).toEqual([]);
  });

  it('rejects a wrong current password', async () => {
    const result = await changePassword('wrong-current', NEW_PASSWORD);
    expect(result).toEqual({ success: false, error: 'Current password is incorrect' });
    expect(state.accountUpdates).toEqual([]);
  });

  it('enforces the password policy before writing', async () => {
    const result = await changePassword(PASSWORD, 'short');
    expect(result.success).toBe(false);
    expect(result.error).toContain('at least 12 characters');
    expect(state.accountUpdates).toEqual([]);
  });

  it('bumps the account and every membership epoch, persists the new hash, and clears the cookie', async () => {
    const result = await changePassword(PASSWORD, NEW_PASSWORD);

    expect(result).toEqual({ success: true });
    expect(state.accountUpdates[0]).toEqual({ token_version: 4 });
    expect(state.accountUpdates[1]).toEqual({
      password_hash: expect.stringMatching(/^\$2/),
    });
    expect(state.membershipUpdates).toEqual([{ token_version: 8 }]);
    expect(cookieJar.delete).toHaveBeenCalledWith('__Host-admin_session');
  });
});

const TARGET_ID = '33333333-3333-3333-3333-333333333333';
const TARGET_TENANT = {
  id: TARGET_ID,
  slug: 'pizza-place',
  name: 'Pizza Place',
  status: 'active',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
};
const SWITCH_DENIED = 'You do not have access to that restaurant';

describe('listAdminRestaurants (switcher list)', () => {
  it('lists active memberships on active restaurants and marks the current restaurant', async () => {
    state.restaurantMembers = [
      { restaurant_id: TENANT_ID, role: 'owner', status: 'active' },
      { restaurant_id: TARGET_ID, role: 'staff', status: 'active' },
      { restaurant_id: 'disabled-member', role: 'owner', status: 'disabled' },
      { restaurant_id: 'suspended-tenant', role: 'owner', status: 'active' },
    ];
    state.restaurants = [
      { id: TENANT_ID, name: 'Spice Garden', slug: 'spice-garden', status: 'active' },
      { id: TARGET_ID, name: 'Pizza Place', slug: 'pizza-place', status: 'active' },
      { id: 'disabled-member', name: 'Disabled Diner', slug: 'disabled-diner', status: 'active' },
      { id: 'suspended-tenant', name: 'Closed Cafe', slug: 'closed-cafe', status: 'suspended' },
    ];

    const result = await listAdminRestaurants();

    expect(result.success).toBe(true);
    expect(result.data?.currentSlug).toBe('spice-garden');
    expect(result.data?.restaurants).toHaveLength(2);
    expect(result.data?.restaurants).toEqual(
      expect.arrayContaining([
        { slug: 'spice-garden', name: 'Spice Garden', role: 'owner' },
        { slug: 'pizza-place', name: 'Pizza Place', role: 'staff' },
      ])
    );
  });

  it('returns Unauthorized when the session is invalid', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    await expect(listAdminRestaurants()).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
  });

  it('reports a transient database failure as unavailable', async () => {
    state.failMembershipList = true;
    await expect(listAdminRestaurants()).resolves.toMatchObject({
      success: false,
      error: 'Service Unavailable',
      unavailable: true,
    });
  });
});

describe('switchAdminRestaurant (re-scope the session)', () => {
  beforeEach(() => {
    state.targetTenant = { ...TARGET_TENANT };
    state.member = { role: 'staff', status: 'active', token_version: 5 };
  });

  it('mints a target-bound token with the target membership epoch and current account epoch', async () => {
    const result = await switchAdminRestaurant('pizza-place');

    expect(result).toEqual({ success: true, data: { slug: 'pizza-place' } });
    expect(authMocks.signAdminSession).toHaveBeenCalledWith({
      accountId: ACCOUNT_ID,
      tenantId: TARGET_ID,
      membershipTokenVersion: 5,
      accountTokenVersion: 3,
    });
    expect(cookieJar.set).toHaveBeenCalledWith(
      '__Host-admin_session',
      'mock-admin-token',
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'strict', path: '/' })
    );
    // A switch never bumps an epoch.
    expect(state.membershipUpdates).toEqual([]);
    expect(state.accountUpdates).toEqual([]);
  });

  it('fails closed for an unknown slug and leaves the session untouched', async () => {
    state.targetTenant = null;
    const result = await switchAdminRestaurant('not-a-restaurant');

    expect(result).toEqual({ success: false, error: SWITCH_DENIED });
    expect(authMocks.signAdminSession).not.toHaveBeenCalled();
    expect(cookieJar.set).not.toHaveBeenCalled();
    expect(cookieJar.delete).not.toHaveBeenCalled();
  });

  it('fails closed for a suspended restaurant and leaves the session untouched', async () => {
    state.targetTenant = { ...TARGET_TENANT, status: 'suspended' };
    const result = await switchAdminRestaurant('pizza-place');

    expect(result).toEqual({ success: false, error: SWITCH_DENIED });
    expect(authMocks.signAdminSession).not.toHaveBeenCalled();
    expect(cookieJar.set).not.toHaveBeenCalled();
    expect(cookieJar.delete).not.toHaveBeenCalled();
  });

  it('fails closed with no target membership and leaves the session untouched', async () => {
    state.member = null;
    const result = await switchAdminRestaurant('pizza-place');

    expect(result).toEqual({ success: false, error: SWITCH_DENIED });
    expect(authMocks.signAdminSession).not.toHaveBeenCalled();
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('fails closed with a disabled target membership and leaves the session untouched', async () => {
    state.member = { role: 'staff', status: 'disabled', token_version: 5 };
    const result = await switchAdminRestaurant('pizza-place');

    expect(result).toEqual({ success: false, error: SWITCH_DENIED });
    expect(authMocks.signAdminSession).not.toHaveBeenCalled();
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('refuses an unauthenticated caller', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const result = await switchAdminRestaurant('pizza-place');

    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(authMocks.signAdminSession).not.toHaveBeenCalled();
    expect(cookieJar.set).not.toHaveBeenCalled();
  });

  it('reports a transient account read failure as unavailable', async () => {
    state.failAccountRead = true;
    await expect(switchAdminRestaurant('pizza-place')).resolves.toMatchObject({
      success: false,
      error: 'Service Unavailable',
      unavailable: true,
    });
    expect(authMocks.signAdminSession).not.toHaveBeenCalled();
    expect(cookieJar.set).not.toHaveBeenCalled();
  });
});
