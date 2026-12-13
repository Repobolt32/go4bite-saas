// @vitest-environment node
/**
 * S4-06: platform operator login, logout, and platform-only tenant
 * provisioning.
 *
 * The action layer runs with an in-memory request context and an in-memory
 * database double that records every read/write, so the tests assert the exact
 * payloads the action would persist — including the hashed password handed to
 * the atomic provisioning RPC.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import bcrypt from 'bcryptjs';

const state = vi.hoisted(() => ({
  accounts: [] as {
    id: string;
    email: string;
    password_hash: string;
    token_version: number;
    status: string;
  }[],
  platformAdmins: new Map<string, { token_version: number }>(),
  restaurants: [] as { id: string; slug: string }[],
  rpcCalls: [] as { fn: string; params: Record<string, unknown> }[],
  rpcResponse: { data: null, error: null } as {
    data: unknown;
    error: { message?: string } | null;
  },
  platformUpdates: [] as { accountId: string; patch: Record<string, unknown> }[],
  cookie: undefined as string | undefined,
  cookieDeletes: [] as string[],
  rateLimited: false,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from(table: string) {
      if (table === 'accounts') {
        return {
          select: () => ({
            eq: (_column: string, email: string) => ({
              maybeSingle: async () => {
                const account = state.accounts.find(
                  (row) => row.email.toLowerCase() === String(email).toLowerCase()
                );
                return { data: account ?? null, error: null };
              },
            }),
          }),
        };
      }
      if (table === 'platform_admins') {
        return {
          select: () => ({
            eq: (_column: string, accountId: string) => ({
              maybeSingle: async () => ({
                data: state.platformAdmins.get(accountId) ?? null,
                error: null,
              }),
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: async (_column: string, accountId: string) => {
              state.platformUpdates.push({ accountId, patch });
              return { error: null };
            },
          }),
        };
      }
      if (table === 'restaurants') {
        return {
          select: () => ({
            eq: (_column: string, slug: string) => ({
              maybeSingle: async () => ({
                data: state.restaurants.find((row) => row.slug === slug) ?? null,
                error: null,
              }),
            }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    rpc: async (fn: string, params: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, params });
      return state.rpcResponse;
    },
  },
}));

const authMocks = vi.hoisted(() => ({
  signPlatformSession: vi.fn().mockResolvedValue('mock-platform-token'),
  verifyPlatformSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  signPlatformSession: authMocks.signPlatformSession,
  verifyPlatformSession: authMocks.verifyPlatformSession,
}));

vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => (name === 'x-real-ip' ? '203.0.113.9' : null) }),
  cookies: async () => ({
    get: (name: string) => (name === '__Host-platform_session' && state.cookie ? { value: state.cookie } : undefined),
    set: (name: string, value: string) => {
      if (name === '__Host-platform_session') state.cookie = value;
    },
    delete: (name: string) => {
      state.cookieDeletes.push(name);
      if (name === '__Host-platform_session') state.cookie = undefined;
    },
  }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: () => ({ allowed: !state.rateLimited }),
}));

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  platformLogin,
  platformLogout,
  provisionTenant,
} from '@/app/actions/platformActions';

const PASSWORD = 'PlatformOwnerPassword2026!';
const ACCOUNT_ID = '11111111-1111-1111-1111-111111111111';
const PLATFORM_ADMIN_ID = '22222222-2222-2222-2222-222222222222';

function seedAccount(overrides: Partial<(typeof state.accounts)[number]> = {}) {
  state.accounts = [
    {
      id: ACCOUNT_ID,
      email: 'operator@example.test',
      password_hash: bcrypt.hashSync(PASSWORD, 4),
      token_version: 0,
      status: 'active',
      ...overrides,
    },
  ];
}

function allowPlatformSession(accountId = PLATFORM_ADMIN_ID) {
  authMocks.verifyPlatformSession.mockResolvedValue({
    success: true,
    session: { role: 'platform', accountId, tokenVersion: 2 },
  });
}

const validInput = {
  slug: 'spice-garden',
  name: 'Spice Garden',
  ownerEmail: 'asha@example.test',
  ownerPassword: PASSWORD,
};

const originalEnv = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long';
  delete process.env.JWT_PLATFORM_SECRET;
  state.accounts = [];
  state.platformAdmins = new Map();
  state.restaurants = [];
  state.rpcCalls = [];
  state.rpcResponse = { data: null, error: null };
  state.platformUpdates = [];
  state.cookie = undefined;
  state.cookieDeletes = [];
  state.rateLimited = false;
  authMocks.signPlatformSession.mockResolvedValue('mock-platform-token');
});

afterEach(() => {
  process.env = { ...originalEnv };
});

describe('platformLogin', () => {
  it('mints a platform session only for an active account with a platform_admins row', async () => {
    seedAccount();
    state.platformAdmins.set(ACCOUNT_ID, { token_version: 4 });

    const result = await platformLogin('  Operator@Example.Test ', PASSWORD);

    expect(result).toEqual({ success: true });
    expect(authMocks.signPlatformSession).toHaveBeenCalledWith({
      accountId: ACCOUNT_ID,
      tokenVersion: 4,
    });
    expect(state.cookie).toBe('mock-platform-token');
  });

  it('rejects a tenant admin account (no platform_admins row) with the generic error and no cookie', async () => {
    seedAccount();

    const result = await platformLogin('operator@example.test', PASSWORD);

    expect(result).toEqual({ success: false, error: 'Invalid email or password' });
    expect(authMocks.signPlatformSession).not.toHaveBeenCalled();
    expect(state.cookie).toBeUndefined();
  });

  it('rejects a wrong password, a disabled account, and a rate-limited IP without minting a session', async () => {
    seedAccount();
    state.platformAdmins.set(ACCOUNT_ID, { token_version: 0 });

    expect(await platformLogin('operator@example.test', 'wrong-password')).toEqual({
      success: false,
      error: 'Invalid email or password',
    });

    seedAccount({ status: 'disabled' });
    expect(await platformLogin('operator@example.test', PASSWORD)).toEqual({
      success: false,
      error: 'Invalid email or password',
    });

    seedAccount();
    state.rateLimited = true;
    expect(await platformLogin('operator@example.test', PASSWORD)).toEqual({
      success: false,
      error: 'Too many login attempts. Please try again in 1 minute.',
    });

    expect(authMocks.signPlatformSession).not.toHaveBeenCalled();
    expect(state.cookie).toBeUndefined();
  });
});

describe('platformLogout', () => {
  it('bumps the platform epoch and clears the platform cookie', async () => {
    allowPlatformSession();

    const result = await platformLogout();

    expect(result).toEqual({ success: true });
    expect(state.platformUpdates).toEqual([
      { accountId: PLATFORM_ADMIN_ID, patch: { token_version: 3 } },
    ]);
    expect(state.cookie).toBeUndefined();
    expect(state.cookieDeletes).toContain('__Host-platform_session');
  });
});

describe('provisionTenant', () => {
  it('rejects a caller without a platform session and performs no write', async () => {
    authMocks.verifyPlatformSession.mockResolvedValue({
      success: false,
      error: 'Unauthorized',
    });

    const result = await provisionTenant(validInput);

    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('rejects reserved slugs (including /platform), bad slugs, invalid emails, and weak passwords before any write', async () => {
    allowPlatformSession();

    const cases: { input: typeof validInput; error: RegExp }[] = [
      { input: { ...validInput, slug: 'platform' }, error: /reserved/i },
      { input: { ...validInput, slug: 'admin' }, error: /reserved/i },
      { input: { ...validInput, slug: 'Not A Slug' }, error: /lowercase letters/i },
      { input: { ...validInput, ownerEmail: 'not-an-email' }, error: /valid owner email/i },
      { input: { ...validInput, ownerPassword: 'short' }, error: /at least 12 characters/i },
      { input: { ...validInput, name: '   ' }, error: /name is required/i },
    ];

    for (const { input, error } of cases) {
      const result = await provisionTenant(input);
      expect(result.success, JSON.stringify(input)).toBe(false);
      expect(result.error ?? '', JSON.stringify(input)).toMatch(error);
    }

    expect(state.rpcCalls).toHaveLength(0);
    expect(state.restaurants).toHaveLength(0);
  });

  it('rejects a duplicate slug with a clear message and creates nothing', async () => {
    allowPlatformSession();
    state.restaurants = [{ id: 'existing-id', slug: 'spice-garden' }];

    const result = await provisionTenant(validInput);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already exists/i);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('calls the atomic provisioning RPC with a bcrypt hash, normalized inputs, and no database credentials', async () => {
    allowPlatformSession();
    state.rpcResponse = {
      data: { restaurant_id: 'restaurant-1', account_id: 'account-1', account_created: true },
      error: null,
    };

    const result = await provisionTenant({
      ...validInput,
      slug: ' Spice-Garden ',
      name: ' Spice Garden ',
      ownerEmail: ' ASHA@Example.Test ',
    });

    expect(result).toEqual({
      success: true,
      data: {
        slug: 'spice-garden',
        restaurantId: 'restaurant-1',
        accountId: 'account-1',
        accountCreated: true,
      },
    });

    expect(state.rpcCalls).toHaveLength(1);
    const { fn, params } = state.rpcCalls[0];
    expect(fn).toBe('provision_tenant');
    expect(params.p_slug).toBe('spice-garden');
    expect(params.p_name).toBe('Spice Garden');
    expect(params.p_owner_email).toBe('asha@example.test');
    expect(params.p_settings).toEqual({});
    expect(params.p_menu).toEqual([]);
    // The RPC receives a hash, never the plaintext, and no URL/service key.
    expect(params.p_owner_password_hash).not.toBe(PASSWORD);
    expect(await bcrypt.compare(PASSWORD, String(params.p_owner_password_hash))).toBe(true);
    expect(Object.keys(params).sort()).toEqual([
      'p_menu',
      'p_name',
      'p_owner_email',
      'p_owner_password_hash',
      'p_settings',
      'p_slug',
    ]);
  });

  it('reuses an existing owner account (account_created false) and reports success', async () => {
    allowPlatformSession();
    state.rpcResponse = {
      data: { restaurant_id: 'restaurant-2', account_id: ACCOUNT_ID, account_created: false },
      error: null,
    };

    const result = await provisionTenant({ ...validInput, slug: 'pizza-place' });

    expect(result.success).toBe(true);
    expect(result.data?.accountCreated).toBe(false);
    expect(result.data?.accountId).toBe(ACCOUNT_ID);
  });

  it('maps a duplicate-slug RPC race to a clear error', async () => {
    allowPlatformSession();
    state.rpcResponse = {
      data: null,
      error: { message: 'provision_tenant: slug "spice-garden" already exists' },
    };

    const result = await provisionTenant(validInput);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already exists/i);
  });
});
