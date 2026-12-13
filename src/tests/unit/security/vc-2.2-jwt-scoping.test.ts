// @vitest-environment node
/**
 * VC-2.2 — one leaked role secret must not mint every role. Tokens are signed
 * with a role-specific key and scoped by iss/aud, so a customer/rider secret
 * cannot produce an admin token and a token cannot be replayed across roles by
 * swapping iss/aud.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SignJWT } from 'jose';

const mocks = vi.hoisted(() => ({
  cookieStore: {} as Record<string, string>,
  rider: { token_version: 0, is_active: true } as { token_version: number; is_active: boolean },
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (mocks.cookieStore[name] ? { value: mocks.cookieStore[name] } : undefined),
  }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'accounts') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { status: 'active', token_version: 0 },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            single: async () => ({ data: mocks.rider, error: null }),
          }),
        }),
      };
    },
  },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenant: async () => ({ id: 'tenant-1', slug: 'spice-garden', name: 'Spice Garden' }),
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data: { role: 'owner', status: 'active', token_version: 0 },
          error: null,
        }),
      }),
    }),
  }),
}));

import {
  verifyAdminSession,
  verifyCustomerSession,
  verifyRiderToken,
  signCustomerSession,
  signRiderSession,
} from '@/lib/auth';

const ADMIN_SECRET = 'admin-role-secret-0123456789abcdef';
const RIDER_SECRET = 'rider-role-secret-0123456789abcdef';
const CUSTOMER_SECRET = 'customer-role-secret-0123456789abcdef';
const MASTER_SECRET = 'master-jwt-secret-0123456789abcdef';

const encode = (value: string) => new TextEncoder().encode(value);

async function mint(
  secret: string,
  payload: Record<string, unknown>,
  audience: string,
  issuer = 'go4bite'
) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setExpirationTime('1h')
    .sign(encode(secret));
}

describe('VC-2.2 role-scoped JWT secrets and claims', () => {
  const ORIGINAL = { ...process.env };

  beforeEach(() => {
    process.env = { ...ORIGINAL };
    process.env.JWT_SECRET = MASTER_SECRET;
    process.env.JWT_ADMIN_SECRET = ADMIN_SECRET;
    process.env.JWT_RIDER_SECRET = RIDER_SECRET;
    process.env.JWT_CUSTOMER_SECRET = CUSTOMER_SECRET;
    mocks.cookieStore = {};
    mocks.rider = { token_version: 0, is_active: true };
    vi.stubEnv('NODE_ENV', 'production');
  });

  afterEach(() => {
    process.env = { ...ORIGINAL };
    vi.unstubAllEnvs();
  });

  it('accepts a correctly scoped admin token', async () => {
    mocks.cookieStore['__Host-admin_session'] = await mint(
      ADMIN_SECRET,
      { role: 'admin', sub: 'acct-1', restaurant_id: 'tenant-1', tv: 0, atv: 0 },
      'go4bite:admin'
    );
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: true });
  });

  it('rejects an admin token signed with the customer or rider secret', async () => {
    mocks.cookieStore['__Host-admin_session'] = await mint(
      CUSTOMER_SECRET,
      { role: 'admin' },
      'go4bite:admin'
    );
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: false });

    mocks.cookieStore['__Host-admin_session'] = await mint(
      RIDER_SECRET,
      { role: 'admin' },
      'go4bite:admin'
    );
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: false });
  });

  it('rejects a customer token replayed with the admin iss/aud', async () => {
    mocks.cookieStore['customer_session'] = await mint(
      CUSTOMER_SECRET,
      { role: 'customer', phone: '9876543210', orderIds: [] },
      'go4bite:admin'
    );
    await expect(verifyCustomerSession()).resolves.toMatchObject({ success: false });

    mocks.cookieStore['customer_session'] = await mint(
      CUSTOMER_SECRET,
      { role: 'customer', phone: '9876543210', orderIds: [] },
      'go4bite:customer',
      'another-issuer'
    );
    await expect(verifyCustomerSession()).resolves.toMatchObject({ success: false });
  });

  it('accepts a customer token with the customer secret + claims', async () => {
    mocks.cookieStore['customer_session'] = await signCustomerSession('9876543210', ['order-1']);
    await expect(verifyCustomerSession()).resolves.toEqual({
      success: true,
      session: { phone: '9876543210', orderIds: ['order-1'], phoneVerified: false, tenantId: null },
    });
  });

  it('rejects a rider token signed with the customer secret', async () => {
    const forged = await mint(
      CUSTOMER_SECRET,
      { id: 'rider-1', name: 'R', phone: '9999999999', role: 'rider', token_version: 0 },
      'go4bite:rider'
    );
    await expect(verifyRiderToken(forged)).resolves.toMatchObject({ success: false });

    const genuine = await signRiderSession({
      id: 'rider-1',
      name: 'R',
      phone: '9999999999',
      tenantId: 'tenant-1',
      membershipEpoch: 1,
    });
    await expect(verifyRiderToken(genuine)).resolves.toMatchObject({ success: true });
  });

  it('refuses legacy raw-master tokens in production', async () => {
    const legacy = await new SignJWT({ role: 'admin' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('1h')
      .sign(encode(MASTER_SECRET));
    mocks.cookieStore['__Host-admin_session'] = legacy;
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: false });
  });
});
