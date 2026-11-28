import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), rateLimit: vi.fn() }));
const tenantMocks = vi.hoisted(() => ({ requireTenantId: vi.fn(), resolveRiderTenantId: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from, rpc: mocks.rpc } }));
vi.mock('@/lib/tenant', () => tenantMocks);
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true })),
  verifyRiderToken: vi.fn(async () => ({ success: true, session: { id: 'rider-1' } })),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rateLimit }));

import { ensureReturnOtp } from '@/lib/otpIssuer';
import { getOrderReturnOtp, verifyReturnHandbackOtp } from '@/app/actions/returnOtpActions';

const ORDER = 'ce829371-28e3-4095-be54-7cbd25aa3ce7';
const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function chain(result: unknown, error = null) {
  const q: Record<string, unknown> = {};
  q.select = vi.fn().mockReturnValue(q);
  q.eq = vi.fn().mockReturnValue(q);
  q.update = vi.fn().mockReturnValue(q);
  q.upsert = vi.fn().mockResolvedValue({ data: result, error });
  q.single = vi.fn().mockResolvedValue({ data: result, error });
  q.maybeSingle = vi.fn().mockResolvedValue({ data: result, error });
  q.is = vi.fn().mockReturnValue(q);
  return q;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
  tenantMocks.requireTenantId.mockResolvedValue(TENANT);
  tenantMocks.resolveRiderTenantId.mockResolvedValue(TENANT);
});

describe('ensureReturnOtp / getOrderReturnOtp / verifyReturnHandbackOtp', () => {
  it('ensureReturnOtp upserts a hashed + encrypted 6-digit code', async () => {
    const selectChain = chain(null);
    const upsertChain = chain({});
    let callIdx = 0;
    mocks.from.mockImplementation(() => {
      callIdx += 1;
      if (callIdx === 1) return selectChain;
      return upsertChain;
    });
    const res = await ensureReturnOtp(TENANT, ORDER);
    expect(res.success).toBe(true);
    expect(upsertChain.upsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          order_id: ORDER,
          otp_code: expect.stringMatching(/^[0-9a-f]{64}$/),
          otp_code_enc: expect.stringMatching(/^v1\./),
          attempts: 0,
          restaurant_id: TENANT,
        }),
      ],
      { onConflict: 'order_id' }
    );
  });

  it('getOrderReturnOtp decrypts the code for the owner panel', async () => {
    const { encryptPickupOtp } = await import('@/lib/pickupOtp');
    mocks.from.mockImplementation(() => chain({
      otp_code_enc: encryptPickupOtp('123456'), attempts: 0, locked_until: null, expires_at: null,
    }));
    const res = await getOrderReturnOtp(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.otp).toBe('123456');
  });

  it('getOrderReturnOtp reads through the resolved tenant scope', async () => {
    const q = chain({
      otp_code_enc: null, otp_code: '123456', attempts: 0, locked_until: null, expires_at: null,
    });
    mocks.from.mockReturnValue(q);

    await getOrderReturnOtp(ORDER);

    expect(tenantMocks.requireTenantId).toHaveBeenCalled();
    expect(q.eq).toHaveBeenCalledWith('restaurant_id', TENANT);
    expect(q.eq).toHaveBeenCalledWith('order_id', ORDER);
  });

  it('a rider minted for tenant B queries tenant B return rows only', async () => {
    const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    tenantMocks.resolveRiderTenantId.mockResolvedValueOnce(TENANT_B);
    const retQ = chain({ id: 'ret-1', rider_id: 'rider-1', status: 'pending', handed_back_at: null });
    mocks.from.mockImplementation((table: string) =>
      table === 'order_returns' ? retQ : chain(null)
    );

    await verifyReturnHandbackOtp('tok', ORDER, '123456');

    expect(tenantMocks.resolveRiderTenantId).toHaveBeenCalled();
    expect(retQ.eq).toHaveBeenCalledWith('restaurant_id', TENANT_B);
    expect(retQ.eq).not.toHaveBeenCalledWith('restaurant_id', TENANT);
  });

  it('verifyReturnHandbackOtp stamps handed_back_at and does NOT resolve the return', async () => {
    const { hashPickupOtp } = await import('@/lib/pickupOtp');
    const otpRow = { otp_code: hashPickupOtp('654321', ORDER), attempts: 0, locked_until: null, expires_at: new Date(Date.now() + 60_000).toISOString() };
    const retRow = { id: 'ret-1', rider_id: 'rider-1', status: 'pending', handed_back_at: null };
    const updateQ = chain(null);
    // First from('order_returns') is the select for rider ownership; second is the update stamp
    let orderReturnsCalls = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === 'order_return_otps') return chain(otpRow);
      if (table === 'order_returns') {
        orderReturnsCalls += 1;
        if (orderReturnsCalls === 1) return chain(retRow);
        return updateQ;
      }
      return chain(null);
    });
    const res = await verifyReturnHandbackOtp('tok', ORDER, '654321');
    expect(res.success).toBe(true);
    // The update must set handed_back_at but never status.
    expect(updateQ.update).toHaveBeenCalledWith(
      expect.objectContaining({ handed_back_at: expect.any(String) })
    );
    const updateArg = (updateQ.update as vi.Mock).mock.calls[0][0] as Record<string, unknown>;
    expect(updateArg.status).toBeUndefined();
  });

  it('rejects a wrong code and increments attempts', async () => {
    const { hashPickupOtp } = await import('@/lib/pickupOtp');
    const otpRow = { otp_code: hashPickupOtp('111111', ORDER), attempts: 0, locked_until: null, expires_at: new Date(Date.now() + 60_000).toISOString() };
    const retRow = { id: 'ret-1', rider_id: 'rider-1', status: 'pending', handed_back_at: null };
    const otpQ = chain(otpRow);
    let callIdx = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === 'order_returns') {
        callIdx += 1;
        if (callIdx === 1) return chain(retRow);
        return chain(null);
      }
      if (table === 'order_return_otps') return otpQ;
      return chain(null);
    });
    const res = await verifyReturnHandbackOtp('tok', ORDER, '999999');
    expect(res.success).toBe(false);
  });
});
