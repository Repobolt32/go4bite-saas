// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { jwtVerify, SignJWT } from 'jose';
import { signRiderSession, verifyRiderToken, refreshRiderToken, type RiderSession } from '@/lib/auth';
import { JWT_ISSUER, ROLE_AUDIENCE, getJwtSecret, getRoleSecret } from '@/lib/jwtSecrets';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

// BUG-011/P3: verifyRiderToken checks the global rider epoch, is_active and the
// tenant membership epoch. These tests use the REAL jose-backed sign/verify and
// mock only the riders / rider_memberships lookups.
process.env.JWT_SECRET = 'test-secret-for-epoch-checks-0123456789abcdef';

const RIDER_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type LookupResult = { data: unknown; error: unknown };

function chainFor(result: LookupResult) {
  const chain = {
    select: vi.fn(),
    eq: vi.fn(),
    single: vi.fn(async () => result),
    maybeSingle: vi.fn(async () => result),
  };
  chain.select.mockReturnValue(chain);
  chain.eq.mockReturnValue(chain);
  return chain;
}

/**
 * Queue one DB lookup. Callers queue them in call order: riders first, then the
 * tenant-scoped rider_memberships read when the token carries a restaurant_id.
 */
function queueLookup(table: 'riders' | 'rider_memberships', result: LookupResult) {
  mocks.mockFrom.mockImplementationOnce((name: unknown) => {
    if (name !== table) throw new Error(`unexpected table lookup: ${String(name)}`);
    return chainFor(result);
  });
}

function riderRow(tokenVersion = 0, isActive = true) {
  return { token_version: tokenVersion, is_active: isActive };
}

function membershipRow(tokenVersion = 0, status = 'active') {
  return { id: 'membership-1', status, token_version: tokenVersion };
}

function riderSession(restaurantId: string | null): RiderSession {
  return { id: RIDER_ID, name: 'Ravi', phone: '+911234567890', restaurantId };
}

async function signedToken(
  restaurantId: string | null,
  tv = 0,
  mtv: number | null = null
): Promise<string> {
  return signRiderSession(riderSession(restaurantId), tv, mtv);
}

async function verifyClaims(token: string) {
  const { payload } = await jwtVerify(token, getRoleSecret('rider'), {
    algorithms: ['HS256'],
    issuer: JWT_ISSUER,
    audience: ROLE_AUDIENCE.rider,
  });
  return payload;
}

describe('verifyRiderToken — rider/membership epochs (P3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('accepts a token whose rider + membership epochs match the DB', async () => {
    const token = await signedToken(TENANT_A, 3, 2);
    queueLookup('riders', { data: riderRow(3), error: null });
    queueLookup('rider_memberships', { data: membershipRow(2), error: null });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(true);
    expect(result.session).toEqual({
      id: RIDER_ID,
      name: 'Ravi',
      phone: '+911234567890',
      restaurantId: TENANT_A,
    });
    expect(result.tokenVersion).toBe(3);
    expect(result.membershipTokenVersion).toBe(2);
    expect(mocks.mockFrom).toHaveBeenNthCalledWith(1, 'riders');
    expect(mocks.mockFrom).toHaveBeenNthCalledWith(2, 'rider_memberships');
  });

  it('rejects a stale token after logout/password reset bumped the rider epoch', async () => {
    const token = await signedToken(TENANT_A, 2, 0);
    queueLookup('riders', { data: riderRow(3), error: null });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });

  it('rejects a token without a tv claim', async () => {
    const token = await new SignJWT({
      role: 'rider',
      sub: RIDER_ID,
      restaurant_id: TENANT_A,
      mtv: 0,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(ROLE_AUDIENCE.rider)
      .setExpirationTime('1h')
      .sign(getRoleSecret('rider'));
    queueLookup('riders', { data: riderRow(0), error: null });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(false);
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });

  it('rejects a legacy token without sub/tv before touching the DB', async () => {
    const legacy = await new SignJWT({
      role: 'rider',
      id: RIDER_ID,
      name: 'Ravi',
      phone: '+911234567890',
      token_version: 0,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('1h')
      .sign(getJwtSecret());

    const result = await verifyRiderToken(legacy);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('rejects when the rider is deactivated', async () => {
    const token = await signedToken(null);
    queueLookup('riders', { data: riderRow(0, false), error: null });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('rejects when the rider row is missing', async () => {
    const token = await signedToken(null);
    queueLookup('riders', { data: null, error: { message: 'not found' } });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('accepts an identity-only token and never reads a membership', async () => {
    const token = await signedToken(null, 4, null);
    queueLookup('riders', { data: riderRow(4), error: null });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(true);
    expect(result.session?.restaurantId).toBeNull();
    expect(result.tokenVersion).toBe(4);
    expect(result.membershipTokenVersion).toBeNull();
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });

  it('rejects restaurant_id without mtv', async () => {
    const token = await new SignJWT({
      role: 'rider',
      sub: RIDER_ID,
      restaurant_id: TENANT_A,
      tv: 0,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(ROLE_AUDIENCE.rider)
      .setExpirationTime('1h')
      .sign(getRoleSecret('rider'));
    queueLookup('riders', { data: riderRow(0), error: null });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(false);
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });

  it('rejects mtv without restaurant_id', async () => {
    const token = await new SignJWT({
      role: 'rider',
      sub: RIDER_ID,
      tv: 0,
      mtv: 1,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(JWT_ISSUER)
      .setAudience(ROLE_AUDIENCE.rider)
      .setExpirationTime('1h')
      .sign(getRoleSecret('rider'));
    queueLookup('riders', { data: riderRow(0), error: null });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('rejects a token whose tenant membership row does not exist', async () => {
    const token = await signedToken(TENANT_A, 0, 0);
    queueLookup('riders', { data: riderRow(0), error: null });
    queueLookup('rider_memberships', { data: null, error: null });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('rejects an inactive (disconnected) membership', async () => {
    const token = await signedToken(TENANT_B, 0, 0);
    queueLookup('riders', { data: riderRow(0), error: null });
    queueLookup('rider_memberships', { data: membershipRow(0, 'disconnected'), error: null });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('rejects a stale membership epoch (mtv mismatch)', async () => {
    const token = await signedToken(TENANT_A, 0, 1);
    queueLookup('riders', { data: riderRow(0), error: null });
    queueLookup('rider_memberships', { data: membershipRow(2), error: null });

    const result = await verifyRiderToken(token);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('HUNT-H05: verifyRiderSession checks token_version in DB and rejects revoked sessions', async () => {
    const { verifyRiderSession } = await import('@/lib/auth');
    const token = await signedToken(null, 1, null);

    // Stale session cookie: rider token_version bumped to 2 in DB
    const { cookies } = await import('next/headers');
    vi.mocked(cookies).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: token }),
      set: vi.fn(),
      delete: vi.fn(),
    } as unknown as Awaited<ReturnType<typeof cookies>>);

    queueLookup('riders', { data: riderRow(2), error: null });

    const result = await verifyRiderSession();
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });
});

describe('refreshRiderToken — revoked tokens cannot be refreshed (P3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns null when the membership epoch was bumped after the token was minted', async () => {
    const token = await signedToken(TENANT_A, 0, 0);
    queueLookup('riders', { data: riderRow(0), error: null });
    queueLookup('rider_memberships', { data: membershipRow(1), error: null });

    await expect(refreshRiderToken(token)).resolves.toBeNull();
  });

  it('returns null when the global rider epoch was bumped after the token was minted', async () => {
    const token = await signedToken(TENANT_A, 1, 0);
    queueLookup('riders', { data: riderRow(2), error: null });

    await expect(refreshRiderToken(token)).resolves.toBeNull();
  });

  it('re-signs a membership token with the verified tv/mtv and tenant claim', async () => {
    const token = await signedToken(TENANT_B, 5, 3);
    queueLookup('riders', { data: riderRow(5), error: null });
    queueLookup('rider_memberships', { data: membershipRow(3), error: null });

    const refreshed = await refreshRiderToken(token);

    expect(refreshed).not.toBeNull();
    const claims = await verifyClaims(refreshed as string);
    expect(claims.sub).toBe(RIDER_ID);
    expect(claims.name).toBe('Ravi');
    expect(claims.phone).toBe('+911234567890');
    expect(claims.restaurant_id).toBe(TENANT_B);
    expect(claims.tv).toBe(5);
    expect(claims.mtv).toBe(3);
    expect(claims.role).toBe('rider');
  });

  it('re-signs an identity-only token with null restaurant_id/mtv', async () => {
    const token = await signedToken(null, 2, null);
    queueLookup('riders', { data: riderRow(2), error: null });

    const refreshed = await refreshRiderToken(token);

    expect(refreshed).not.toBeNull();
    const claims = await verifyClaims(refreshed as string);
    expect(claims.sub).toBe(RIDER_ID);
    expect(claims.restaurant_id).toBeNull();
    expect(claims.tv).toBe(2);
    expect(claims.mtv).toBeNull();
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });
});
