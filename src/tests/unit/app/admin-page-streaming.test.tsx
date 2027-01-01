import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Measurement harness for page streaming time on a simulated high-RTT
 * database path. Auth and every Supabase query pay the same fixed latency;
 * fake timers make the measured elapsed time deterministic.
 */

const HIGH_RTT_MS = 150;

type QueryResult = { data?: unknown; error?: { message: string } | null };

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  getTenantSlugFromHeaders: vi.fn(),
  getRequestTenant: vi.fn(),
  redirect: vi.fn(),
  from: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: mocks.verifyAdminSession }));
vi.mock('@/lib/tenant', () => ({
  getTenantSlugFromHeaders: mocks.getTenantSlugFromHeaders,
}));
vi.mock('@/lib/requestTenant', () => ({ getRequestTenant: mocks.getRequestTenant }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/components/owner/OwnerDashboardClient', () => ({ default: () => null }));

import AdminOrdersPage from '@/app/admin/orders/page';
import { getDailyReport } from '@/app/actions/reportActions';

function delayResult<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), HIGH_RTT_MS));
}

function delayedQuery(result: QueryResult) {
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'gte', 'lt', 'is', 'or', 'order', 'limit', 'range', 'single']) {
    builder[method] = () => builder;
  }
  builder.then = (
    onFulfilled: (value: QueryResult) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ) => delayResult(result).then(onFulfilled, onRejected);
  return builder;
}

async function measureStreamingTime(run: () => Promise<unknown>): Promise<number> {
  const start = Date.now();
  let completedAt: number | null = null;
  const promise = run().then(
    (value) => {
      completedAt = Date.now();
      return value;
    },
    (error) => {
      completedAt = Date.now();
      throw error;
    },
  );

  for (let step = 0; step < HIGH_RTT_MS * 10 && completedAt === null; step += 1) {
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  }
  if (completedAt === null) throw new Error('page did not settle');
  await promise;
  return completedAt - start;
}

describe('high-RTT page streaming measurement harness', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T10:00:00.000Z'));
    mocks.verifyAdminSession.mockImplementation(() =>
      delayResult({ success: true, session: { role: 'admin' } }),
    );
    mocks.getRequestTenant.mockImplementation(() =>
      Promise.resolve({ kind: 'apex' }),
    );
    mocks.from.mockImplementation((table: string) =>
      delayedQuery(
        table === 'app_settings'
          ? { data: { delivery_enabled: true }, error: null }
          : { data: [], error: null },
      ),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it(`admin orders page streams in 2 round trips (${HIGH_RTT_MS * 2}ms) instead of serial 3 (${HIGH_RTT_MS * 3}ms)`, async () => {
    const elapsed = await measureStreamingTime(() =>
      AdminOrdersPage({ searchParams: Promise.resolve({}) }),
    );

    expect(elapsed).toBeLessThan(HIGH_RTT_MS * 3);
    expect(elapsed).toBe(HIGH_RTT_MS * 2);
  });

  it(`daily report streams in 2 round trips (${HIGH_RTT_MS * 2}ms) instead of serial 3 (${HIGH_RTT_MS * 3}ms)`, async () => {
    mocks.getRequestTenant.mockResolvedValue({
      kind: 'path',
      tenant: {
        id: '11111111-1111-4111-8111-111111111111',
        slug: 'spice-garden',
        name: 'Spice Garden',
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      },
    });
    const elapsed = await measureStreamingTime(() => getDailyReport());

    expect(elapsed).toBeLessThan(HIGH_RTT_MS * 3);
    expect(elapsed).toBe(HIGH_RTT_MS * 2);
  });
});
