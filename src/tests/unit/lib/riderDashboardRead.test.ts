// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from },
}));
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

import { computeRiderStats } from '@/lib/riderDashboardRead';

const RIDER = '11111111-1111-4111-8111-111111111111';
const TENANT = '22222222-2222-4222-8222-222222222222';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('computeRiderStats', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('issues the riders and both orders reads concurrently and returns their combined stats', async () => {
    const riders = deferred<{ data: unknown; error: null }>();
    const delivered = deferred<{ data: unknown; error: null }>();
    const cancelled = deferred<{ data: unknown; error: null }>();

    mocks.from.mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {};
      let target: Promise<unknown> | null = null;
      chain.select = (columns: string) => {
        if (table === 'riders' || columns.includes('total_deliveries')) {
          target = riders.promise;
        } else if (columns.includes('cancellation_stage')) {
          target = cancelled.promise;
        } else {
          target = delivered.promise;
        }
        return chain;
      };
      for (const method of ['eq', 'is', 'not', 'lt', 'gte', 'order', 'limit', 'range']) {
        chain[method] = () => chain;
      }
      chain.single = () => target;
      chain.then = (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => (target ?? Promise.resolve({ data: null, error: null })).then(onFulfilled, onRejected);
      return chain;
    });

    const pending = computeRiderStats(RIDER, TENANT);
    // All three independent reads start before any of them resolves.
    expect(mocks.from).toHaveBeenCalledTimes(3);
    expect(mocks.from).toHaveBeenCalledWith('riders');
    expect(mocks.from).toHaveBeenCalledWith('orders');
    const tableOrder = mocks.from.mock.calls.map(([table]) => table);
    expect(tableOrder).toEqual(['riders', 'orders', 'orders']);

    const nowIso = new Date().toISOString();
    riders.resolve({ data: { total_deliveries: 5, total_earnings: 1000 }, error: null });
    delivered.resolve({
      data: [
        {
          rider_earning: 50,
          distance_km: 3,
          delivered_at: nowIso,
        },
      ],
      error: null,
    });
    cancelled.resolve({ data: [], error: null });

    const stats = await pending;
    expect(stats.totalDeliveries).toBe(5);
    expect(stats.totalEarnings).toBe(1000);
    expect(stats.todayDeliveries).toBe(1);
    expect(stats.weekDeliveries).toBe(1);
    expect(stats.weekEarnings).toBe(50);
    expect(stats.todayDistanceKm).toBe(3);
  });

  it('keeps tenant predicates on both orders reads', async () => {
    const captures: Array<{ table: string; eq: unknown[][] }> = [];
    mocks.from.mockImplementation((table: string) => {
      const eqCalls: unknown[][] = [];
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = (...args: unknown[]) => {
        eqCalls.push(args);
        return chain;
      };
      for (const method of ['is', 'not', 'lt', 'gte', 'order', 'limit']) {
        chain[method] = () => chain;
      }
      chain.single = async () => ({ data: { total_deliveries: 0, total_earnings: 0 }, error: null });
      chain.then = (resolve: (value: unknown) => unknown) => {
        captures.push({ table, eq: eqCalls });
        return Promise.resolve({ data: [], error: null }).then(resolve);
      };
      return chain;
    });

    await computeRiderStats(RIDER, TENANT);
    expect(captures.length).toBeGreaterThanOrEqual(2);
    for (const capture of captures) {
      expect(capture.table).toBe('orders');
      expect(capture.eq).toContainEqual(['rider_id', RIDER]);
      expect(capture.eq).toContainEqual(['restaurant_id', TENANT]);
    }
  });
});
