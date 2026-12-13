// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import bcrypt from 'bcryptjs';

const mockCookieSet = vi.fn();
const mockCookieDelete = vi.fn();

const state = vi.hoisted(() => ({
  account: {
    id: '11111111-1111-1111-1111-111111111111',
    email: 'owner@example.test',
    password_hash: '',
    token_version: 0,
    status: 'active',
  },
  member: { role: 'owner', status: 'active', token_version: 0 },
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockImplementation(async () => ({
    set: mockCookieSet,
    delete: mockCookieDelete,
    get: vi.fn(),
  })),
  headers: vi.fn().mockResolvedValue({ get: () => '203.0.113.9' }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'accounts') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: state.account, error: null }) }),
          }),
        };
      }
      if (table === 'owner_totp') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: { confirmed_at: null }, error: null }) }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    rpc: async () => ({ data: null, error: null }),
  },
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: () => ({
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: state.member, error: null }) }),
    }),
    update: () => ({ eq: async () => ({ error: null }) }),
  }),
}));

vi.mock('@/lib/tenant', () => ({
  requireTenant: async () => ({
    id: '22222222-2222-2222-2222-222222222222',
    slug: 'spice-garden',
    name: 'Spice Garden',
  }),
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/license', () => ({
  checkLicense: vi.fn().mockResolvedValue({ state: 'active' }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: () => ({ allowed: true }),
}));

vi.mock('@/lib/authThrottle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/authThrottle')>();
  return {
    ...actual,
    consumeAuthAttempt: vi.fn().mockResolvedValue({ allowed: true, remaining: 4, retryAfterSeconds: 0 }),
    clearAuthAttempts: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return {
    ...actual,
    signAdminSession: vi.fn().mockResolvedValue('signed-admin-token'),
    verifyAdminSession: vi.fn().mockResolvedValue({
      success: true,
      session: {
        role: 'admin',
        accountId: '11111111-1111-1111-1111-111111111111',
        tenantId: '22222222-2222-2222-2222-222222222222',
        memberRole: 'owner',
      },
    }),
  };
});

describe('VC-2.6: Cookie Hardening (__Host- prefix, secure always, SameSite=Strict)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = 'development';
    process.env.JWT_SECRET = 'test-secret-at-least-32-chars-long-012345';
    state.account.password_hash = bcrypt.hashSync('correct-password', 4);
  });

  it('sets __Host-admin_session with Secure, HttpOnly, SameSite=strict, Path=/ even in development', async () => {
    const { login } = await import('@/app/actions/authActions');

    const res = await login('owner@example.test', 'correct-password');
    expect(res.success).toBe(true);

    expect(mockCookieSet).toHaveBeenCalledWith(
      '__Host-admin_session',
      'signed-admin-token',
      expect.objectContaining({
        secure: true,
        httpOnly: true,
        sameSite: 'strict',
        path: '/',
      })
    );
  });

  it('deletes __Host-admin_session on logout', async () => {
    const { logout } = await import('@/app/actions/authActions');

    const res = await logout();
    expect(res.success).toBe(true);
    expect(mockCookieDelete).toHaveBeenCalledWith('__Host-admin_session');
  });
});
