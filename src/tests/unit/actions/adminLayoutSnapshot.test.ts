// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  resolveReadTenant: vi.fn(),
  from: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.verifyAdminSession,
}));

vi.mock('@/lib/requestTenant', () => ({
  resolveReadTenant: mocks.resolveReadTenant,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.from,
  },
}));

import { getAdminLayoutSnapshot } from '@/app/actions/ownerActions';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeChain<T>(resultPromise: Promise<T> | T) {
  const chain: Record<string, unknown> = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    is: vi.fn(() => chain),
    not: vi.fn(() => chain),
    gte: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    single: vi.fn(() => Promise.resolve(resultPromise)),
    then: (onFulfilled: (val: T) => unknown, onRejected?: (err: unknown) => unknown) =>
      Promise.resolve(resultPromise).then(onFulfilled, onRejected),
  };
  return chain;
}

const PATH_TENANT = {
  ok: true as const,
  tenantId: 'tenant-1',
  source: 'path' as const,
};

describe('getAdminLayoutSnapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T10:00:00.000Z'));
    mocks.verifyAdminSession.mockResolvedValue({ success: true });
    mocks.resolveReadTenant.mockResolvedValue(PATH_TENANT);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects unauthorized callers before any tenant lookup or database query', async () => {
    mocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    const res = await getAdminLayoutSnapshot();

    expect(res).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.verifyAdminSession).toHaveBeenCalledTimes(1);
    expect(mocks.resolveReadTenant).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('fails closed when the request carries an invalid tenant slug', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'invalid-slug',
      error: 'Unknown restaurant',
    });

    const res = await getAdminLayoutSnapshot();

    expect(res).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('fails closed on apex without a bridge tenant before any database query', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'no-bridge-tenant',
      error: 'Unknown restaurant',
    });

    const res = await getAdminLayoutSnapshot();

    expect(res).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('performs one auth check and runs all four layout queries concurrently after auth', async () => {
    const authGate = deferred<{ success: boolean }>();
    mocks.verifyAdminSession.mockReturnValue(authGate.promise);

    const settingsDef = deferred<{ data: { delivery_enabled: boolean } | null; error: null }>();
    const ordersResults = [
      deferred<{ data: unknown[]; error: null }>(),
      deferred<{ data: unknown[]; error: null }>(),
      deferred<{ data: unknown[]; error: null }>(),
    ];
    const ordersChains: ReturnType<typeof makeChain>[] = [];
    let ordersCall = 0;

    mocks.from.mockImplementation((table: string) => {
      if (table === 'app_settings') return makeChain(settingsDef.promise);
      if (table === 'orders') {
        const chain = makeChain(ordersResults[ordersCall++].promise);
        ordersChains.push(chain);
        return chain;
      }
      throw new Error(`Unexpected table: ${table}`);
    });

    const snapshotPromise = getAdminLayoutSnapshot();
    await Promise.resolve();
    expect(mocks.from).not.toHaveBeenCalled();

    authGate.resolve({ success: true });
    await vi.waitFor(() => {
      expect(mocks.from).toHaveBeenCalledTimes(4);
    });

    expect(mocks.verifyAdminSession).toHaveBeenCalledTimes(1);
    expect(mocks.resolveReadTenant).toHaveBeenCalledTimes(1);
    for (const chain of ordersChains) {
      expect(chain.eq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
    }

    settingsDef.resolve({ data: { delivery_enabled: false }, error: null });
    ordersResults[0].resolve({
      data: [
        {
          id: 'released-order',
          order_status: 'confirmed',
          payment_method: 'cod',
          created_at: '2026-12-18T09:58:00.000Z',
          paid_at: null,
        },
        {
          id: 'inside-window',
          order_status: 'confirmed',
          payment_method: 'online',
          paid_at: '2026-12-18T09:59:50.000Z',
          created_at: '2026-12-18T09:40:00.000Z',
        },
      ],
      error: null,
    });
    ordersResults[1].resolve({
      data: [{ id: 'cancel-1', order_status: 'cancelled', created_at: '2026-12-18T09:00:00.000Z' }],
      error: null,
    });
    ordersResults[2].resolve({
      data: [{ id: 'auto-1', auto_completed_at: '2026-12-18T09:30:00.000Z' }],
      error: null,
    });

    const res = await snapshotPromise;
    expect(res.success).toBe(true);
    expect(res.data?.deliveryEnabled).toBe(false);
    expect(res.data?.confirmedOrders.map((o) => o.id)).toEqual(['released-order']);
    expect(res.data?.cancelledOrders.map((o) => o.id)).toEqual(['cancel-1']);
    expect(res.data?.autoCompleted).toEqual([
      { id: 'auto-1', auto_completed_at: '2026-12-18T09:30:00.000Z' },
    ]);
    expect(res.data?.failed).toBeUndefined();
  });

  it('scopes every order read to the configured deployment bridge tenant on apex', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: true,
      tenantId: 'bridge-tenant',
      source: 'bridge',
    });
    const ordersChains: ReturnType<typeof makeChain>[] = [];
    let settingsChain: ReturnType<typeof makeChain> | null = null;
    mocks.from.mockImplementation((table: string) => {
      const chain = makeChain(
        table === 'app_settings'
          ? { data: { delivery_enabled: true }, error: null }
          : { data: [], error: null },
      );
      if (table === 'app_settings') settingsChain = chain;
      else ordersChains.push(chain);
      return chain;
    });

    const res = await getAdminLayoutSnapshot();

    expect(res.success).toBe(true);
    expect(ordersChains).toHaveLength(3);
    for (const chain of ordersChains) {
      expect(chain.eq).toHaveBeenCalledWith('restaurant_id', 'bridge-tenant');
    }
    expect(settingsChain).not.toBeNull();
    expect(settingsChain!.eq).not.toHaveBeenCalledWith('restaurant_id', expect.anything());
  });

  it('isolates section failures without dropping healthy layout sections', async () => {
    mocks.verifyAdminSession.mockResolvedValue({ success: true });
    let ordersCall = 0;

    mocks.from.mockImplementation((table: string) => {
      if (table === 'app_settings') {
        return makeChain({ data: { delivery_enabled: true }, error: null });
      }
      if (table === 'orders') {
        const idx = ordersCall++;
        if (idx === 0) {
          return makeChain({
            data: [
              {
                id: 'confirmed-1',
                order_status: 'confirmed',
                payment_method: 'cod',
                created_at: '2026-12-18T09:58:00.000Z',
                paid_at: null,
              },
            ],
            error: null,
          });
        }
        if (idx === 1) return makeChain({ data: null, error: { message: 'cancelled timeout' } });
        return makeChain({ data: [], error: null });
      }
      throw new Error(`Unexpected table: ${table}`);
    });

    const res = await getAdminLayoutSnapshot();
    expect(res.success).toBe(true);
    expect(res.data?.deliveryEnabled).toBe(true);
    expect(res.data?.confirmedOrders.map((o) => o.id)).toEqual(['confirmed-1']);
    expect(res.data?.cancelledOrders).toEqual([]);
    expect(res.data?.failed).toEqual({ cancelledOrders: 'cancelled timeout' });
  });
});
