import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => {
  const chain = {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    order: vi.fn(),
    maybeSingle: vi.fn(),
    rpc: vi.fn(),
  };
  chain.select.mockReturnValue(chain);
  chain.eq.mockReturnValue(chain);
  chain.is.mockReturnValue(chain);
  chain.order.mockResolvedValue({ data: [], error: null });
  chain.maybeSingle.mockResolvedValue({ data: null, error: null });
  chain.insert.mockResolvedValue({ error: null });
  chain.update.mockReturnValue({
    eq: () => Promise.resolve({ error: null }),
    is: () => ({ is: () => Promise.resolve({ error: null }) }),
  });
  chain.rpc.mockResolvedValue({ data: 1, error: null });
  return chain;
});

const sb = vi.hoisted(() => {
  const chain = {
    from: vi.fn(),
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    maybeSingle: vi.fn(),
    single: vi.fn(),
  };
  chain.from.mockReturnValue(chain);
  chain.select.mockReturnValue(chain);
  chain.insert.mockReturnValue(chain);
  chain.update.mockReturnValue(chain);
  chain.delete.mockReturnValue(chain);
  chain.eq.mockReturnValue(chain);
  chain.in.mockResolvedValue({ data: [], error: null });
  chain.maybeSingle.mockResolvedValue({ data: null, error: null });
  chain.single.mockResolvedValue({ data: null, error: null });
  return chain;
});

const authMocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  verifyRiderSession: vi.fn(),
  signRiderSession: vi.fn(),
}));

const tenantMocks = vi.hoisted(() => ({
  requireTenantId: vi.fn(),
  resolveRiderTenantId: vi.fn(),
}));

const rateLimitMock = vi.hoisted(() => vi.fn(() => ({ allowed: true, remaining: 4 })));

const cookiesMocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
}));

vi.mock('@/lib/tenantDb', () => ({ tenantDb: () => db }));
vi.mock('@/lib/tenant', () => tenantMocks);
vi.mock('@/lib/auth', () => authMocks);
vi.mock('@/lib/rateLimit', () => ({ rateLimit: rateLimitMock }));
vi.mock('next/headers', () => ({ cookies: () => cookiesMocks }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('bcryptjs', () => ({
  default: { hash: vi.fn().mockResolvedValue('hashed_pw_123') },
}));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: sb.from, rpc: vi.fn().mockResolvedValue({ data: 1, error: null }) },
}));

import {
  createRider,
  createRiderJoinCode,
  disconnectRiderFromRestaurant,
  getAllRiders,
  resetRiderPassword,
  toggleRiderStatus,
  redeemRiderJoinCode,
} from '@/app/actions/riderManagementActions';
import { hashRiderJoinCode } from '@/lib/riderJoinCode';

const TENANT_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const TENANT_B = 'bbbbbbbb-2222-4222-8222-222222222222';
const RIDER_ID = 'cccccccc-3333-4333-8333-333333333333';

describe('riderManagementActions (tenant memberships)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    authMocks.verifyRiderSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    authMocks.signRiderSession.mockResolvedValue('minted-token');
    tenantMocks.requireTenantId.mockResolvedValue(TENANT_A);
    tenantMocks.resolveRiderTenantId.mockResolvedValue(TENANT_A);
    rateLimitMock.mockReturnValue({ allowed: true, remaining: 4 });

    db.order.mockResolvedValue({ data: [], error: null });
    db.maybeSingle.mockResolvedValue({ data: null, error: null });
    db.insert.mockResolvedValue({ error: null });
    db.rpc.mockResolvedValue({ data: 1, error: null });
    db.update.mockReturnValue({
      eq: () => Promise.resolve({ error: null }),
      is: () => ({ is: () => Promise.resolve({ error: null }) }),
    });

    sb.in.mockResolvedValue({ data: [], error: null });
    sb.maybeSingle.mockResolvedValue({ data: null, error: null });
    sb.single.mockResolvedValue({ data: null, error: null });
  });

  describe('getAllRiders', () => {
    it('rejects without an admin session', async () => {
      authMocks.verifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await getAllRiders();
      expect(result.success).toBe(false);
      expect(db.select).not.toHaveBeenCalled();
    });

    it('returns only the current tenant memberships joined to global identities', async () => {
      db.order.mockResolvedValueOnce({
        data: [
          { id: 'm1', rider_id: RIDER_ID, status: 'active', joined_at: '2026-11-01T00:00:00Z' },
        ],
        error: null,
      });
      sb.in.mockResolvedValueOnce({
        data: [{ id: RIDER_ID, name: 'Rider A', phone: '999', username: 'rider-a' }],
        error: null,
      });

      const result = await getAllRiders();

      expect(result.success).toBe(true);
      expect(db.select).toHaveBeenCalledWith('rider_memberships', expect.any(String));
      expect(sb.in).toHaveBeenCalledWith('id', [RIDER_ID]);
      expect(result.data).toHaveLength(1);
      expect(result.data?.[0]).toMatchObject({
        id: RIDER_ID,
        membership_id: 'm1',
        membership_status: 'active',
      });
    });
  });

  describe('createRider', () => {
    it('refuses to attach an existing global identity', async () => {
      sb.maybeSingle.mockResolvedValue({ data: { id: RIDER_ID }, error: null });

      const result = await createRider('Rider', 'rider', '9999999999', 'password1');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Phone already registered — ask the rider to join with a code');
    });

    it('creates the global rider and an active membership in the current tenant', async () => {
      const created = { id: RIDER_ID, name: 'Rider', phone: '9999999999' };
      sb.single.mockResolvedValueOnce({ data: created, error: null });

      const result = await createRider('Rider', 'rider', '9999999999', 'password1');

      expect(result.success).toBe(true);
      expect(db.insert).toHaveBeenCalledWith('rider_memberships', {
        restaurant_id: TENANT_A,
        rider_id: RIDER_ID,
        status: 'active',
      });
    });
  });

  describe('toggleRiderStatus', () => {
    it('disconnects through the RPC so in-flight orders are checked', async () => {
      db.maybeSingle.mockResolvedValueOnce({ data: { id: 'm1', status: 'active' }, error: null });

      const result = await toggleRiderStatus(RIDER_ID, false);

      expect(result.success).toBe(true);
      expect(db.rpc).toHaveBeenCalledWith('disconnect_rider_membership', { p_rider_id: RIDER_ID });
    });

    it('maps the in-flight-order refusal to a readable error', async () => {
      db.maybeSingle.mockResolvedValueOnce({ data: { id: 'm1', status: 'active' }, error: null });
      db.rpc.mockResolvedValueOnce({
        data: null,
        error: { code: 'P0001', message: 'rider_membership_has_active_orders' },
      });

      const result = await toggleRiderStatus(RIDER_ID, false);

      expect(result.success).toBe(false);
      expect(result.error).toContain('in-flight order');
    });

    it('reactivates a disconnected membership and bumps its epoch', async () => {
      db.maybeSingle.mockResolvedValueOnce({ data: { id: 'm1', status: 'disconnected' }, error: null });

      const result = await toggleRiderStatus(RIDER_ID, true);

      expect(result.success).toBe(true);
      expect(db.update).toHaveBeenCalledWith('rider_memberships', {
        status: 'active',
        ended_at: null,
      });
    });

    it('does not touch riders.is_active from a tenant admin', async () => {
      db.maybeSingle.mockResolvedValueOnce({ data: { id: 'm1', status: 'active' }, error: null });

      await toggleRiderStatus(RIDER_ID, false);

      expect(sb.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ is_active: expect.anything() })
      );
    });
  });

  describe('resetRiderPassword', () => {
    it('requires an existing membership in the current tenant', async () => {
      db.maybeSingle.mockResolvedValueOnce({ data: null, error: null });

      const result = await resetRiderPassword(RIDER_ID, 'newpassword');

      expect(result.success).toBe(false);
      expect(sb.update).not.toHaveBeenCalled();
    });

    it('bumps the global rider epoch instead of writing a Date.now() token_version', async () => {
      db.maybeSingle.mockResolvedValueOnce({ data: { id: 'm1' }, error: null });

      const result = await resetRiderPassword(RIDER_ID, 'newpassword');

      expect(result.success).toBe(true);
      expect(sb.update).toHaveBeenCalledWith({ password_hash: 'hashed_pw_123' });
      expect(sb.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ token_version: expect.anything() })
      );
    });
  });

  describe('createRiderJoinCode', () => {
    it('revokes the previous live code and stores only the tenant-bound hash', async () => {
      const result = await createRiderJoinCode();

      expect(result.success).toBe(true);
      expect(result.code).toMatch(/^\d{6}$/);
      expect(db.update).toHaveBeenCalledWith('rider_join_codes', {
        revoked_at: expect.any(String),
      });

      const inserted = db.insert.mock.calls[0][1] as {
        code_hash: string;
        expires_at: string;
      };
      expect(inserted.code_hash).toBe(hashRiderJoinCode(TENANT_A, result.code as string));
      expect(inserted.code_hash).not.toContain(result.code as string);
      expect(new Date(inserted.expires_at).getTime()).toBeGreaterThan(Date.now());
    });

    it('retries generation on a unique collision', async () => {
      db.insert
        .mockResolvedValueOnce({ error: { code: '23505', message: 'duplicate' } })
        .mockResolvedValueOnce({ error: null });

      const result = await createRiderJoinCode();

      expect(result.success).toBe(true);
      expect(db.insert).toHaveBeenCalledTimes(2);
    });

    it('rate-limits join-code creation per tenant', async () => {
      rateLimitMock.mockReturnValueOnce({ allowed: false, remaining: 0 });

      const result = await createRiderJoinCode();

      expect(result.success).toBe(false);
      expect(rateLimitMock).toHaveBeenCalledWith(
        `rider_join_code_create:t:${TENANT_A}`,
        5,
        60 * 60_000
      );
      expect(db.insert).not.toHaveBeenCalled();
    });
  });

  describe('redeemRiderJoinCode', () => {
    beforeEach(() => {
      authMocks.verifyRiderSession.mockResolvedValue({
        success: true,
        session: { id: RIDER_ID, name: 'Rider', phone: '9999999999', restaurantId: null },
        tokenVersion: 2,
      });
      db.rpc.mockResolvedValue({
        data: { membership_id: 'm1', token_version: 5 },
        error: null,
      });
    });

    it('rejects a non-six-digit code before any RPC', async () => {
      const result = await redeemRiderJoinCode('12345');
      expect(result.success).toBe(false);
      expect(db.rpc).not.toHaveBeenCalled();
    });

    it('rejects an unauthenticated rider', async () => {
      authMocks.verifyRiderSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await redeemRiderJoinCode('123456');
      expect(result.success).toBe(false);
      expect(db.rpc).not.toHaveBeenCalled();
    });

    it('redeems through the tenant RPC, re-mints the JWT and sets the cookie', async () => {
      const result = await redeemRiderJoinCode('123456');

      expect(result.success).toBe(true);
      expect(db.rpc).toHaveBeenCalledWith('redeem_rider_join_code', {
        p_rider_id: RIDER_ID,
        p_code_hash: hashRiderJoinCode(TENANT_A, '123456'),
      });
      expect(authMocks.signRiderSession).toHaveBeenCalledWith(
        { id: RIDER_ID, name: 'Rider', phone: '9999999999', restaurantId: TENANT_A },
        2,
        5
      );
      expect(cookiesMocks.set).toHaveBeenCalledWith(
        'rider_session',
        'minted-token',
        expect.objectContaining({ httpOnly: true })
      );
    });

    it('tells a rider already active elsewhere to disconnect first', async () => {
      db.rpc.mockResolvedValueOnce({
        data: null,
        error: { code: '23505', message: 'duplicate key value violates rider_one_active_membership' },
      });

      const result = await redeemRiderJoinCode('123456');

      expect(result.success).toBe(false);
      expect(result.error).toContain('disconnect there first');
    });

    it('rejects an expired code', async () => {
      db.rpc.mockResolvedValueOnce({
        data: null,
        error: { code: 'P0001', message: 'rider_join_code_expired' },
      });

      const result = await redeemRiderJoinCode('123456');

      expect(result.success).toBe(false);
      expect(result.error).toContain('expired');
    });

    it('rejects a JWT already minted for another tenant', async () => {
      authMocks.verifyRiderSession.mockResolvedValueOnce({
        success: true,
        session: { id: RIDER_ID, name: 'Rider', phone: '9999999999', restaurantId: TENANT_B },
        tokenVersion: 2,
      });

      const result = await redeemRiderJoinCode('123456');

      expect(result.success).toBe(false);
      expect(result.error).toContain('disconnect there first');
      expect(db.rpc).not.toHaveBeenCalled();
    });
  });

  describe('disconnectRiderFromRestaurant', () => {
    it('lets an admin disconnect a tenant member', async () => {
      const result = await disconnectRiderFromRestaurant(RIDER_ID);
      expect(result.success).toBe(true);
      expect(db.rpc).toHaveBeenCalledWith('disconnect_rider_membership', { p_rider_id: RIDER_ID });
    });

    it('clears the rider cookie on self-disconnect', async () => {
      authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
      authMocks.verifyRiderSession.mockResolvedValue({
        success: true,
        session: { id: RIDER_ID, name: 'Rider', phone: '9999999999', restaurantId: TENANT_A },
        tokenVersion: 2,
      });

      const result = await disconnectRiderFromRestaurant(RIDER_ID);

      expect(result.success).toBe(true);
      expect(cookiesMocks.set).toHaveBeenCalledWith(
        'rider_session',
        '',
        expect.objectContaining({ maxAge: 0 })
      );
    });

    it('maps the in-flight-order refusal', async () => {
      db.rpc.mockResolvedValueOnce({
        data: null,
        error: { code: 'P0001', message: 'rider_membership_has_active_orders' },
      });

      const result = await disconnectRiderFromRestaurant(RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toContain('Reassign or complete');
    });
  });
});
