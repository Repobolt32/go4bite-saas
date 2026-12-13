import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  verifyAdminSession: vi.fn(),
  verifyRiderToken: vi.fn(),
  reissueRiderSession: vi.fn(),
  setCookie: vi.fn(),
  resolveAuthTenant: vi.fn(),
  rateLimit: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.verifyAdminSession,
  verifyRiderToken: mocks.verifyRiderToken,
  reissueRiderSession: mocks.reissueRiderSession,
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => undefined,
    set: mocks.setCookie,
    delete: () => {},
  }),
}));

vi.mock('@/lib/authTenant', () => ({
  resolveAuthTenant: mocks.resolveAuthTenant,
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: () => ({ rpc: mocks.rpc }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: mocks.rateLimit,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  disconnectRiderMembership,
  generateRiderJoinCode,
  redeemRiderJoinCode,
} from '@/app/actions/riderMembershipActions';
import {
  RIDER_ALREADY_ACTIVE_ERROR,
  RIDER_HAS_ACTIVE_ORDER_ERROR,
  RIDER_JOIN_CODE_INVALID_ERROR,
  RIDER_NOT_MEMBER_ERROR,
} from '@/lib/riderMembership';

const TENANT = '11111111-1111-4111-8111-111111111111';
const RIDER = '33333333-3333-4333-8333-333333333333';
const SESSION = 'rider-session-token';

describe('riderMembershipActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    mocks.verifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: RIDER, name: 'Rider', phone: '9000000000' },
    });
    mocks.resolveAuthTenant.mockResolvedValue({
      ok: true,
      tenant: { id: TENANT, slug: 'tenant-a', name: 'Tenant A', status: 'active' },
    });
    mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 4 });
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    mocks.reissueRiderSession.mockResolvedValue('reissued-token');
    mocks.setCookie.mockReset();
  });

  describe('generateRiderJoinCode', () => {
    it('requires an owner session', async () => {
      mocks.verifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await generateRiderJoinCode();
      expect(result).toEqual({ success: false, error: 'Unauthorized' });
      expect(mocks.rpc).not.toHaveBeenCalled();
    });

    it('fails closed when the request has no tenant', async () => {
      mocks.resolveAuthTenant.mockResolvedValueOnce({ ok: false, error: 'Unknown restaurant' });
      const result = await generateRiderJoinCode();
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unknown restaurant');
      expect(mocks.rpc).not.toHaveBeenCalled();
    });

    it('returns the six-digit plaintext once and stores only the tenant-bound hash', async () => {
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      mocks.rpc.mockResolvedValueOnce({ data: [{ id: 'code-1', expires_at: expiresAt }], error: null });

      const result = await generateRiderJoinCode();

      expect(result.success).toBe(true);
      expect(result.data?.code).toMatch(/^\d{6}$/);
      expect(mocks.rpc).toHaveBeenCalledTimes(1);

      const [name, args] = mocks.rpc.mock.calls[0] as [string, Record<string, unknown>];
      expect(name).toBe('create_rider_join_code');
      expect(args.p_code_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(args.p_code_hash).not.toBe(result.data?.code);
      expect(args.p_created_by).toBe('owner');
      const ttlMs = new Date(args.p_expires_at as string).getTime() - Date.now();
      expect(ttlMs).toBeGreaterThan(9 * 60 * 1000);
      expect(ttlMs).toBeLessThanOrEqual(10 * 60 * 1000 + 1000);
    });

    it('rate-limits code generation per tenant', async () => {
      mocks.rateLimit.mockReturnValueOnce({ allowed: false, remaining: 0 });
      const result = await generateRiderJoinCode();
      expect(result.success).toBe(false);
      expect(result.error).toContain('Too many join codes');
      expect(mocks.rateLimit).toHaveBeenCalledWith(`rider_join_code:${TENANT}`, 5);
      expect(mocks.rpc).not.toHaveBeenCalled();
    });

    it('does not leak the code when the RPC fails', async () => {
      mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'db down' } });
      const result = await generateRiderJoinCode();
      expect(result.success).toBe(false);
      expect(result.error).toBe('Could not create a join code');
      expect(JSON.stringify(result)).not.toMatch(/\d{6}/);
    });
  });

  describe('redeemRiderJoinCode', () => {
    it('rejects an invalid rider session', async () => {
      mocks.verifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await redeemRiderJoinCode(SESSION, '123456');
      expect(result.success).toBe(false);
      expect(mocks.rpc).not.toHaveBeenCalled();
    });

    it('rejects a malformed code before touching the database', async () => {
      const result = await redeemRiderJoinCode(SESSION, '12ab');
      expect(result.success).toBe(false);
      expect(result.error).toBe(RIDER_JOIN_CODE_INVALID_ERROR);
      expect(mocks.rpc).not.toHaveBeenCalled();
    });

    it('rejects a token minted at another restaurant', async () => {
      mocks.verifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: {
          id: RIDER,
          name: 'Rider',
          phone: '9000000000',
          tenantId: '22222222-2222-4222-8222-222222222222',
          membershipEpoch: null,
        },
      });
      const result = await redeemRiderJoinCode(SESSION, '123456');
      expect(result).toEqual({ success: false, error: 'Unauthorized' });
      expect(mocks.rpc).not.toHaveBeenCalled();
    });

    it('creates an active membership for the path tenant', async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: [{ outcome: 'joined', membership_id: 'membership-1', epoch: 1 }],
        error: null,
      });

      const result = await redeemRiderJoinCode(SESSION, ' 123456 ');

      expect(result.success).toBe(true);
      expect(result.data).toEqual({
        restaurantId: TENANT,
        membershipId: 'membership-1',
        membershipEpoch: 1,
        status: 'joined',
        token: 'reissued-token',
      });
      expect(mocks.reissueRiderSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: RIDER }),
        TENANT,
        1
      );
      expect(mocks.setCookie).toHaveBeenCalledWith(
        'rider_session',
        'reissued-token',
        expect.objectContaining({ httpOnly: true, path: '/' })
      );

      const [name, args] = mocks.rpc.mock.calls[0] as [string, Record<string, unknown>];
      expect(name).toBe('redeem_rider_join_code');
      expect(args.p_rider_id).toBe(RIDER);
      expect(args.p_code_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('refuses a rider active at another tenant with the stable disconnect-first message', async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: [{ outcome: 'active_elsewhere', membership_id: null, epoch: null }],
        error: null,
      });
      const result = await redeemRiderJoinCode(SESSION, '123456');
      expect(result).toEqual({ success: false, error: RIDER_ALREADY_ACTIVE_ERROR });
    });

    it('refuses an expired, consumed or other-tenant code', async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: [{ outcome: 'invalid_code', membership_id: null, epoch: null }],
        error: null,
      });
      const result = await redeemRiderJoinCode(SESSION, '123456');
      expect(result).toEqual({ success: false, error: RIDER_JOIN_CODE_INVALID_ERROR });
    });

    it('treats a repeat redeem at the same tenant as success', async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: [{ outcome: 'already_member', membership_id: 'membership-1', epoch: 3 }],
        error: null,
      });
      const result = await redeemRiderJoinCode(SESSION, '123456');
      expect(result.success).toBe(true);
      expect(result.data?.status).toBe('already_member');
      expect(result.data?.membershipEpoch).toBe(3);
    });
  });

  describe('disconnectRiderMembership', () => {
    it('rejects an invalid rider session', async () => {
      mocks.verifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await disconnectRiderMembership(SESSION);
      expect(result.success).toBe(false);
      expect(mocks.rpc).not.toHaveBeenCalled();
    });

    it('refuses while the rider holds an active order', async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: [{ outcome: 'has_active_order', epoch: 1 }],
        error: null,
      });
      const result = await disconnectRiderMembership(SESSION);
      expect(result).toEqual({ success: false, error: RIDER_HAS_ACTIVE_ORDER_ERROR });
    });

    it('refuses when there is no active membership at the tenant', async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: [{ outcome: 'not_member', epoch: null }],
        error: null,
      });
      const result = await disconnectRiderMembership(SESSION);
      expect(result).toEqual({ success: false, error: RIDER_NOT_MEMBER_ERROR });
    });

    it('bumps only the membership epoch and reports it', async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: [{ outcome: 'disconnected', epoch: 2 }],
        error: null,
      });

      const result = await disconnectRiderMembership(SESSION);

      expect(result).toEqual({
        success: true,
        data: { membershipEpoch: 2, token: 'reissued-token' },
      });
      const [name, args] = mocks.rpc.mock.calls[0] as [string, Record<string, unknown>];
      expect(name).toBe('disconnect_rider_membership');
      expect(args).toEqual({ p_rider_id: RIDER });
      expect(mocks.reissueRiderSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: RIDER }),
        TENANT,
        null
      );
    });
  });
});
