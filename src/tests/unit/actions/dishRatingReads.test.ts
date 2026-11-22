import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  // Chain supports .select().eq().single() and .select().eq() (list)
  const single = vi.fn();
  const eq = vi.fn();
  const select = vi.fn();
  const from = vi.fn();
  return { from, select, eq, single };
});
const auth = vi.hoisted(() => ({ verifyCustomerSession: vi.fn(), verifyAdminSession: vi.fn() }));
const rl = vi.hoisted(() => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
}));
vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: auth.verifyCustomerSession,
  verifyAdminSession: auth.verifyAdminSession,
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: rl.rateLimit }));
vi.mock('next/headers', () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));

import { getDishRatingSummary, getDishRatingBreakdown } from '@/app/actions/ratingActions';

beforeEach(() => {
  vi.clearAllMocks();
});

const PAGE = 1000;

// Emulates PostgREST: a bare `.select()` returns only the first page (1000 rows);
// only an explicit `.range(from, to)` can reach past it.
function server(tableRows: Record<string, Record<string, unknown>[]>) {
  return (table: string) => {
    if (table === 'app_settings') {
      return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rating_display_threshold: 3 }, error: null }) }) }) };
    }
    const rows = tableRows[table] ?? [];
    return {
      select: () => {
        let from = 0;
        let to = PAGE - 1;
        const builder: Record<string, unknown> = {
          range: (a: number, z: number) => { from = a; to = z; return builder; },
          eq: () => builder,
          then: (resolve: (v: unknown) => void) => resolve({ data: rows.slice(from, Math.min(to + 1, rows.length)), error: null }),
        };
        return builder;
      },
    };
  };
}

describe('getDishRatingSummary', () => {
  it('only returns dishes at/above the threshold, averaged', async () => {
    mocks.from.mockImplementation(server({
      dish_ratings: [
        { menu_item_id: 'a', rating: 4 },
        { menu_item_id: 'a', rating: 5 },
        { menu_item_id: 'a', rating: 3 },
        { menu_item_id: 'b', rating: 5 },
      ],
    }));

    const res = await getDishRatingSummary();
    expect(res.success).toBe(true);
    expect(res.data?.threshold).toBe(3);
    expect(res.data?.ratings['a']).toEqual({ average: 4, count: 3 });
    expect(res.data?.ratings['b']).toBeUndefined(); // below threshold
  });

  it('aggregates ratings past the PostgREST page cap', async () => {
    mocks.from.mockImplementation(server({
      dish_ratings: Array.from({ length: PAGE + 1 }, () => ({ menu_item_id: 'a', rating: 5 })),
    }));

    const res = await getDishRatingSummary();
    expect(res.success).toBe(true);
    expect(res.data?.ratings['a']).toEqual({ average: 5, count: PAGE + 1 });
  });
});

describe('getDishRatingBreakdown', () => {
  it('requires an admin session', async () => {
    auth.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const res = await getDishRatingBreakdown();
    expect(res.success).toBe(false);
  });

  it('aggregates ratings past the PostgREST page cap', async () => {
    auth.verifyAdminSession.mockResolvedValue({ success: true });
    mocks.from.mockImplementation(server({
      dish_ratings: Array.from({ length: PAGE + 1 }, (_, i) => ({
        menu_item_id: 'd', rating: 5, comment: null, created_at: new Date(i).toISOString(),
      })),
      menu_items: [{ id: 'd', name: 'Dish' }],
    }));

    const res = await getDishRatingBreakdown();
    expect(res.success).toBe(true);
    const row = res.data?.find((r) => r.menuItemId === 'd');
    expect(row?.count).toBe(PAGE + 1);
  });
});
