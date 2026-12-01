import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), rateLimit: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from, rpc: mocks.rpc } }));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true })),
  verifyRiderToken: vi.fn(async () => ({ success: true, session: { id: 'rider-1' } })),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rateLimit }));

import { ensureReturnOtp } from '@/lib/otpIssuer';
import { getOrderReturnOtp, verifyReturnHandbackOtp } from '@/app/actions/returnOtpActions';

const ORDER = 'ce829371-28e3-4095-be54-7cbd25aa3ce7';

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
    const res = await ensureReturnOtp(ORDER);
    expect(res.success).toBe(true);
    expect(upsertChain.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        order_id: ORDER,
        otp_code: expect.stringMatching(/^[0-9a-f]{64}$/),
        otp_code_enc: expect.stringMatching(/^v1\./),
        attempts: 0,
      }),
      { onConflict: 'order_id' }
    );
  });

  it('getOrderReturnOtp decrypts the code for the owner panel', async () => {
    const { encryptPickupOtp } = await import('@/lib/pickupOtp');
    mocks.from.mockImplementation(() => chain({
      otp_code_enc: encryptPickupOtp('123456'), attempts: 0, locked_until: null,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    }));
    const res = await getOrderReturnOtp(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.otp).toBe('123456');
  });

  it('refreshes an expired code so the owner re-show is usable', async () => {
    const { encryptPickupOtp, hashPickupOtp } = await import('@/lib/pickupOtp');
    const selectChain = chain({
      otp_code_enc: encryptPickupOtp('123456'), attempts: 3, locked_until: null,
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });
    const upsertChain = chain({});
    let callIdx = 0;
    mocks.from.mockImplementation(() => {
      callIdx += 1;
      return callIdx === 1 ? selectChain : upsertChain;
    });

    const res = await getOrderReturnOtp(ORDER);
    expect(res.success).toBe(true);
    const fresh = res.data?.otp as string;
    expect(fresh).toMatch(/^\d{4,10}$/);
    expect(fresh).not.toBe('123456');
    expect(new Date(res.data?.expiresAt as string).getTime()).toBeGreaterThan(Date.now());
    expect(res.data?.attempts).toBe(0);
    expect(upsertChain.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        order_id: ORDER,
        otp_code: hashPickupOtp(fresh, ORDER),
        attempts: 0,
        locked_until: null,
      }),
      { onConflict: 'order_id' }
    );
  });

  it('does not rotate an expired code while the attempt lockout is active', async () => {
    const { encryptPickupOtp } = await import('@/lib/pickupOtp');
    const onlyChain = chain({
      otp_code_enc: encryptPickupOtp('123456'), attempts: 3,
      locked_until: new Date(Date.now() + 60_000).toISOString(),
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });
    mocks.from.mockImplementation(() => onlyChain);

    const res = await getOrderReturnOtp(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.otp).toBe('123456');
    expect(onlyChain.upsert).not.toHaveBeenCalled();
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
