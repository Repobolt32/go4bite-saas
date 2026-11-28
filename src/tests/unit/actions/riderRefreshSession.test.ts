import { describe, it, expect, vi, beforeEach } from 'vitest';
import { jwtVerify } from 'jose';

const cookieSet = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({ mockFrom: vi.fn() }));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ set: cookieSet, get: vi.fn(), delete: vi.fn() }),
  headers: vi.fn().mockResolvedValue({ get: vi.fn() }),
}));

vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.mockFrom, rpc: vi.fn() },
}));

vi.mock('@/lib/rateLimit', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
}));

process.env.JWT_SECRET = 'test-secret-for-refresh-checks-0123456789abcdef';

import { refreshRiderSessionToken } from '@/app/actions/riderActions';
import { signRiderSession } from '@/lib/auth';
import { JWT_ISSUER, ROLE_AUDIENCE, getRoleSecret } from '@/lib/jwtSecrets';

const RIDER_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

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

function queueLookup(table: 'riders' | 'rider_memberships', result: LookupResult) {
  db.mockFrom.mockImplementationOnce((name: unknown) => {
    if (name !== table) throw new Error(`unexpected table lookup: ${String(name)}`);
    return chainFor(result);
  });
}

function membershipToken(tv = 0, mtv = 0) {
  return signRiderSession(
    { id: RIDER_ID, name: 'Ravi', phone: '+911234567890', restaurantId: TENANT_A },
    tv,
    mtv
  );
}

describe('refreshRiderSessionToken — sliding rider_session cookie (VC5/P3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('persists the re-minted JWT back into the httpOnly rider_session cookie', async () => {
    const oldToken = await membershipToken(2, 1);
    queueLookup('riders', { data: { token_version: 2, is_active: true }, error: null });
    queueLookup('rider_memberships', {
      data: { id: 'membership-1', status: 'active', token_version: 1 },
      error: null,
    });

    const res = await refreshRiderSessionToken(oldToken);

    expect(res.success).toBe(true);
    expect(res.token).toBeTruthy();
    expect(cookieSet).toHaveBeenCalledWith(
      'rider_session',
      res.token,
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 7 * 24 * 3600,
      }),
    );

    const { payload } = await jwtVerify(res.token as string, getRoleSecret('rider'), {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: ROLE_AUDIENCE.rider,
    });
    expect(payload.sub).toBe(RIDER_ID);
    expect(payload.restaurant_id).toBe(TENANT_A);
    expect(payload.tv).toBe(2);
    expect(payload.mtv).toBe(1);
  });

  it('does not write a cookie when the token cannot be refreshed', async () => {
    const res = await refreshRiderSessionToken('expired-token');

    expect(res).toEqual({ success: false });
    expect(cookieSet).not.toHaveBeenCalled();
  });

  it('does not refresh a token whose membership epoch was bumped (revoked)', async () => {
    const oldToken = await membershipToken(0, 0);
    queueLookup('riders', { data: { token_version: 0, is_active: true }, error: null });
    queueLookup('rider_memberships', {
      data: { id: 'membership-1', status: 'active', token_version: 1 },
      error: null,
    });

    const res = await refreshRiderSessionToken(oldToken);

    expect(res).toEqual({ success: false });
    expect(cookieSet).not.toHaveBeenCalled();
  });

  it('does not refresh an identity-only token for a deleted rider', async () => {
    const oldToken = await signRiderSession(
      { id: RIDER_ID, name: 'Ravi', phone: '+911234567890', restaurantId: null },
      0,
      null
    );
    queueLookup('riders', { data: null, error: { message: 'not found' } });

    const res = await refreshRiderSessionToken(oldToken);

    expect(res).toEqual({ success: false });
    expect(cookieSet).not.toHaveBeenCalled();
  });
});
