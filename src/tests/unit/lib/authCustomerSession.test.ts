import { describe, it, expect, beforeEach, vi } from 'vitest';
import { jwtVerify, SignJWT } from 'jose';

const cookieState = vi.hoisted(() => ({ value: undefined as string | undefined }));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'customer_session' && cookieState.value
        ? { name, value: cookieState.value }
        : undefined,
  }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: {} }));

import { signCustomerSession, verifyCustomerSession } from '@/lib/auth';
import { JWT_ISSUER, ROLE_AUDIENCE, getRoleSecret } from '@/lib/jwtSecrets';

const SEVEN_DAYS = 60 * 60 * 24 * 7;

async function decode(token: string) {
  const { payload } = await jwtVerify(token, getRoleSecret('customer'), {
    algorithms: ['HS256'],
    issuer: JWT_ISSUER,
    audience: ROLE_AUDIENCE.customer,
  });
  return payload;
}

describe('signCustomerSession TTL and issued-at', () => {
  beforeEach(() => {
    cookieState.value = undefined;
  });

  it('keeps the seven-day default and sets an explicit iat', async () => {
    const token = await signCustomerSession('9876543210', ['order-1'], true);
    const payload = await decode(token);

    expect(typeof payload.iat).toBe('number');
    expect(Number(payload.exp) - Number(payload.iat)).toBe(SEVEN_DAYS);
    expect(Number(payload.iat)).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 1);
    expect(payload.phone).toBe('9876543210');
    expect(payload.orderIds).toEqual(['order-1']);
    expect(payload.phone_verified).toBe(true);
  });

  it('mints a bounded 30-minute recovery session when asked', async () => {
    const token = await signCustomerSession('9876543210', ['order-1'], true, 1800);
    const payload = await decode(token);

    expect(Number(payload.exp) - Number(payload.iat)).toBe(1800);
  });

  it('clamps invalid TTLs instead of minting an unbounded session', async () => {
    const zero = await decode(await signCustomerSession('9876543210', [], false, 0));
    expect(Number(zero.exp) - Number(zero.iat)).toBe(1);

    const notFinite = await decode(
      await signCustomerSession('9876543210', [], false, Number.NaN)
    );
    expect(Number(notFinite.exp) - Number(notFinite.iat)).toBe(SEVEN_DAYS);
  });

  it('adds no tenant claim to the customer token', async () => {
    const payload = await decode(await signCustomerSession('9876543210', [], true, 1800));

    expect(payload).not.toHaveProperty('restaurant_id');
    expect(payload).not.toHaveProperty('tenant');
    expect(payload.role).toBe('customer');
  });

  it('still verifies a session minted before issued-at existed', async () => {
    const legacy = await new SignJWT({
      phone: '9876543210',
      orderIds: ['legacy-order'],
      role: 'customer',
      phone_verified: true,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(ROLE_AUDIENCE.customer)
      .setExpirationTime('7d')
      .sign(getRoleSecret('customer'));

    expect((await decode(legacy)).iat).toBeUndefined();
    cookieState.value = legacy;

    const result = await verifyCustomerSession();
    expect(result.success).toBe(true);
    expect(result.session?.phone).toBe('9876543210');
    expect(result.session?.orderIds).toEqual(['legacy-order']);
    expect(result.session?.phoneVerified).toBe(true);
  });
});
