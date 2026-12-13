// @vitest-environment node
/**
 * S4-06: platform sessions use their own audience, signing key, cookie, and
 * revocation epoch. An admin token can never be accepted as a platform
 * session, and the platform epoch is re-checked against the live row.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { jwtVerify } from 'jose';

const state = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  account: null as { status: string } | null,
  platformAdmin: null as { token_version: number } | null,
  accountError: null as { code: string } | null,
  platformAdminError: null as { code: string } | null,
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === '__Host-platform_session' && state.cookie ? { value: state.cookie } : undefined,
  }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from(table: string) {
      if (table === 'accounts') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: state.account, error: state.accountError }),
            }),
          }),
        };
      }
      if (table === 'platform_admins') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: state.platformAdmin,
                error: state.platformAdminError,
              }),
            }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  },
}));

import { signAdminSession, signPlatformSession, verifyPlatformSession } from '@/lib/auth';
import { JWT_ISSUER, ROLE_AUDIENCE, getRoleSecret } from '@/lib/jwtSecrets';

const ACCOUNT_ID = '11111111-1111-1111-1111-111111111111';
const TENANT_ID = '22222222-2222-2222-2222-222222222222';
const originalEnv = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long';
  delete process.env.JWT_ADMIN_SECRET;
  delete process.env.JWT_PLATFORM_SECRET;
  state.cookie = undefined;
  state.account = { status: 'active' };
  state.platformAdmin = { token_version: 5 };
  state.accountError = null;
  state.platformAdminError = null;
});

afterEach(() => {
  process.env = { ...originalEnv };
});

async function mintPlatformToken(tokenVersion = 5) {
  return signPlatformSession({ accountId: ACCOUNT_ID, tokenVersion });
}

describe('platform session identity', () => {
  it('mints a 12h platform token with the platform audience and the platform_admin epoch', async () => {
    const token = await mintPlatformToken(5);
    const { payload } = await jwtVerify(token, getRoleSecret('platform'), {
      issuer: JWT_ISSUER,
      audience: ROLE_AUDIENCE.platform,
    });

    expect(payload.role).toBe('platform');
    expect(payload.sub).toBe(ACCOUNT_ID);
    expect(payload.tv).toBe(5);
    expect(ROLE_AUDIENCE.platform).toBe('go4bite:platform');
    expect(Number(payload.exp) - Number(payload.iat)).toBe(12 * 60 * 60);
  });

  it('accepts a live platform token while the epoch and account match', async () => {
    state.cookie = await mintPlatformToken(5);

    const result = await verifyPlatformSession();

    expect(result).toEqual({
      success: true,
      session: { role: 'platform', accountId: ACCOUNT_ID, tokenVersion: 5 },
    });
  });

  it('rejects an admin token copied into the platform cookie (audience/key separation)', async () => {
    const adminToken = await signAdminSession({
      accountId: ACCOUNT_ID,
      tenantId: TENANT_ID,
      membershipTokenVersion: 1,
      accountTokenVersion: 0,
    });
    state.cookie = adminToken;

    const result = await verifyPlatformSession();

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    // And the reverse: a platform token cannot satisfy the admin audience.
    await expect(
      jwtVerify(await mintPlatformToken(), getRoleSecret('admin'), {
        issuer: JWT_ISSUER,
        audience: ROLE_AUDIENCE.admin,
      })
    ).rejects.toThrow();
  });

  it('rejects a stale platform epoch (logout revocation)', async () => {
    state.cookie = await mintPlatformToken(5);
    state.platformAdmin = { token_version: 6 };

    expect(await verifyPlatformSession()).toEqual({
      success: false,
      error: 'Unauthorized',
    });
  });

  it('rejects a disabled account and a missing platform_admins row', async () => {
    state.cookie = await mintPlatformToken(5);

    state.account = { status: 'disabled' };
    expect((await verifyPlatformSession()).success).toBe(false);

    state.account = { status: 'active' };
    state.platformAdmin = null;
    expect((await verifyPlatformSession()).success).toBe(false);
  });

  it('reports a transient read failure as unavailable, not unauthorized', async () => {
    state.cookie = await mintPlatformToken(5);
    state.accountError = { code: 'XX000' };

    const result = await verifyPlatformSession();

    expect(result.success).toBe(false);
    expect(result.unavailable).toBe(true);
  });
});
