import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), rateLimit: vi.fn() }));
const tenantMocks = vi.hoisted(() => ({ getRequestTenant: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from, rpc: mocks.rpc } }));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true })),
  verifyRiderToken: vi.fn(async () => ({ success: true, session: { id: 'rider-1' } })),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: tenantMocks.getRequestTenant,
  resolveReadTenant: vi.fn(async () => {
    const rt = await tenantMocks.getRequestTenant();
    if (rt?.kind === 'path') {
      return { ok: true, tenantId: rt.tenant.id, source: 'path' };
    }
    return { ok: false, kind: 'invalid-slug', error: 'Unknown restaurant' };
  }),
}));

import { ensureReturnOtp } from '@/lib/otpIssuer';
import { getOrderReturnOtp, verifyReturnHandbackOtp } from '@/app/actions/returnOtpActions';

const ORDER = 'ce829371-28e3-4095-be54-7cbd25aa3ce7';
const TENANT = 'tenant-a';

interface QueryResult { data?: unknown; error?: unknown }

function chain(result: QueryResult) {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in', 'is', 'not', 'lt', 'gte', 'limit', 'order']) {
    q[method] = vi.fn(() => q);
  }
  q.update = vi.fn(() => q);
  q.upsert = vi.fn().mockResolvedValue({ data: result.data ?? null, error: result.error ?? null });
  q.single = vi.fn().mockResolvedValue(result);
  q.maybeSingle = vi.fn().mockResolvedValue(result);
  (q as { then: (resolve: (value: QueryResult) => void) => void }).then = (resolve) => resolve(result);
  return q;
}

/** Consume one scripted result per table call, in order. */
function programDb(script: Record<string, QueryResult[]>): void {
  const queues: Record<string, QueryResult[]> = Object.fromEntries(
    Object.entries(script).map(([table, results]) => [table, [...results]]),
  );
  mocks.from.mockImplementation((table: string) => {
    const queue = queues[table];
    return chain(queue?.shift() ?? { data: null, error: null });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
  tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'apex' });
});

describe('ensureReturnOtp / getOrderReturnOtp / verifyReturnHandbackOtp', () => {
  it('ensureReturnOtp upserts a hashed + encrypted 6-digit code', async () => {
    const upsertChain = chain({});
    let callIdx = 0;
    mocks.from.mockImplementation(() => {
      callIdx += 1;
      return callIdx === 1 ? chain({ data: null, error: null }) : upsertChain;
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
    programDb({
      orders: [{ data: { id: ORDER, restaurant_id: TENANT }, error: null }],
      order_return_otps: [{
        data: {
          otp_code_enc: encryptPickupOtp('123456'), attempts: 0, locked_until: null,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        },
        error: null,
      }],
    });
    const res = await getOrderReturnOtp(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.otp).toBe('123456');
  });

  it('refreshes an expired code so the owner re-show is usable', async () => {
    const { encryptPickupOtp, hashPickupOtp } = await import('@/lib/pickupOtp');
    const upsertChain = chain({});
    let otpCalls = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === 'orders') return chain({ data: { id: ORDER, restaurant_id: TENANT }, error: null });
      otpCalls += 1;
      if (otpCalls === 1) {
        return chain({
          data: {
            otp_code_enc: encryptPickupOtp('123456'), attempts: 3, locked_until: null,
            expires_at: new Date(Date.now() - 60_000).toISOString(),
          },
          error: null,
        });
      }
      return upsertChain;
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
    const onlyOtp = chain({
      data: {
        otp_code_enc: encryptPickupOtp('123456'), attempts: 3,
        locked_until: new Date(Date.now() + 60_000).toISOString(),
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      },
      error: null,
    });
    mocks.from.mockImplementation((table: string) => {
      if (table === 'orders') return chain({ data: { id: ORDER, restaurant_id: TENANT }, error: null });
      return onlyOtp;
    });

    const res = await getOrderReturnOtp(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.otp).toBe('123456');
    expect(onlyOtp.upsert).not.toHaveBeenCalled();
  });

  it('refuses to show a code for an order outside the request tenant', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({
      kind: 'path',
      tenant: { id: 'tenant-b', slug: 'b' },
    });
    const orderQuery = chain({ data: null, error: null });
    mocks.from.mockImplementation(() => orderQuery);

    const res = await getOrderReturnOtp(ORDER);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Order not found');
    expect(mocks.from).toHaveBeenCalledWith('orders');
    expect(mocks.from).not.toHaveBeenCalledWith('order_return_otps');
  });

  it('verifies the handback at the rider tenant and stamps handed_back_at without resolving', async () => {
    const { hashPickupOtp } = await import('@/lib/pickupOtp');
    const otpRow = {
      otp_code: hashPickupOtp('654321', ORDER), attempts: 0, locked_until: null,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const retRow = {
      id: 'ret-1', rider_id: 'rider-1', status: 'pending', handed_back_at: null,
      restaurant_id: TENANT,
    };
    const updateQ = chain({ data: null, error: null });
    let returnCalls = 0;
    let otpCalls = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === 'riders') {
        return chain({
          data: {
            rider_memberships: [{ id: 'm1', restaurant_id: TENANT, status: 'active' }],
          },
          error: null,
        });
      }
      if (table === 'orders') return chain({ data: { id: ORDER, restaurant_id: TENANT }, error: null });
      if (table === 'order_returns') {
        returnCalls += 1;
        return returnCalls === 1 ? chain({ data: retRow, error: null }) : updateQ;
      }
      if (table === 'order_return_otps') {
        otpCalls += 1;
        return chain(otpCalls === 1 ? { data: otpRow, error: null } : { data: null, error: null });
      }
      return chain({ data: null, error: null });
    });

    const res = await verifyReturnHandbackOtp('tok', ORDER, '654321');
    expect(res.success).toBe(true);

    const updateArg = (updateQ.update as unknown as { mock: { calls: Array<[Record<string, unknown>]> } })
      .mock.calls[0][0];
    expect(updateArg).toEqual(expect.objectContaining({ handed_back_at: expect.any(String) }));
    expect(updateArg.status).toBeUndefined();
    const eqCalls = (updateQ.eq as unknown as { mock: { calls: Array<[string, unknown]> } }).mock.calls;
    expect(eqCalls).toContainEqual(['restaurant_id', TENANT]);
    expect(eqCalls).toContainEqual(['order_id', ORDER]);
  });

  it('refuses a cross-tenant order id as not the rider return', async () => {
    const orderQuery = chain({ data: null, error: null });
    mocks.from.mockImplementation((table: string) => {
      if (table === 'riders') {
        return chain({
          data: { rider_memberships: [{ id: 'm1', restaurant_id: TENANT, status: 'active' }] },
          error: null,
        });
      }
      if (table === 'orders') return orderQuery;
      return chain({ data: null, error: null });
    });

    const res = await verifyReturnHandbackOtp('tok', ORDER, '654321');
    expect(res.success).toBe(false);
    expect(res.error).toBe('Not your return');
    expect(mocks.from).not.toHaveBeenCalledWith('order_returns');
    const eqCalls = (orderQuery.eq as unknown as { mock: { calls: Array<[string, unknown]> } }).mock.calls;
    expect(eqCalls).toContainEqual(['restaurant_id', TENANT]);
  });

  it('refuses a rider with no active membership without reading the order', async () => {
    mocks.from.mockImplementation(() => chain({ data: { rider_memberships: [] }, error: null }));

    const res = await verifyReturnHandbackOtp('tok', ORDER, '654321');
    expect(res.success).toBe(false);
    expect(res.error).toBe('Not your return');
    expect(mocks.from).not.toHaveBeenCalledWith('orders');
  });

  it('rejects a wrong code and increments attempts', async () => {
    const { hashPickupOtp } = await import('@/lib/pickupOtp');
    const otpRow = {
      otp_code: hashPickupOtp('111111', ORDER), attempts: 0, locked_until: null,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const retRow = {
      id: 'ret-1', rider_id: 'rider-1', status: 'pending', handed_back_at: null,
      restaurant_id: TENANT,
    };
    const otpUpdate = chain({ data: null, error: null });
    let otpCalls = 0;
    mocks.from.mockImplementation((table: string) => {
      if (table === 'riders') {
        return chain({
          data: { rider_memberships: [{ id: 'm1', restaurant_id: TENANT, status: 'active' }] },
          error: null,
        });
      }
      if (table === 'orders') return chain({ data: { id: ORDER, restaurant_id: TENANT }, error: null });
      if (table === 'order_returns') return chain({ data: retRow, error: null });
      if (table === 'order_return_otps') {
        otpCalls += 1;
        return otpCalls === 1 ? chain({ data: otpRow, error: null }) : otpUpdate;
      }
      return chain({ data: null, error: null });
    });

    const res = await verifyReturnHandbackOtp('tok', ORDER, '999999');
    expect(res.success).toBe(false);
    const updateArg = (otpUpdate.update as unknown as { mock: { calls: Array<[Record<string, unknown>]> } })
      .mock.calls[0][0];
    expect(updateArg).toEqual(expect.objectContaining({ attempts: 1 }));
  });
});
