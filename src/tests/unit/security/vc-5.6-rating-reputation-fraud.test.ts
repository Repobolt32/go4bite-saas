// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  upsert: vi.fn(),
  verifyCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue({ get: () => null }),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: mocks.verifyCustomerSession,
  verifyAdminSession: mocks.verifyAdminSession,
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

import { submitDishRatings } from '@/app/actions/ratingActions';
import { updateAppSettings } from '@/app/actions/settingsActions';

const ORDER_ID = '11111111-1111-1111-1111-111111111111';
const ITEM_ID = '33333333-3333-3333-3333-333333333333';
const PHONE = '9876543210';

const ITEMS = [{ id: ITEM_ID, name: 'Dish', price: 200, quantity: 1 }];

function orderRow(overrides: Record<string, unknown>) {
  return {
    id: ORDER_ID,
    order_status: 'delivered',
    customer_phone: PHONE,
    items: ITEMS,
    payment_status: 'paid',
    refund_status: 'none',
    total_amount: 200,
    ...overrides,
  };
}

function stubDb(order: Record<string, unknown>) {
  mocks.from.mockImplementation((table: string) => {
    if (table === 'orders') {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.single = () => Promise.resolve({ data: order, error: null });
      return chain;
    }
    return {
      upsert: (...args: unknown[]) => mocks.upsert(...args),
      update: () => ({ eq: () => Promise.resolve({ error: null }) }),
    };
  });
}

const ratings = [{ menuItemId: ITEM_ID, rating: 5, comment: 'great' }];

describe('VC-5.6 rating reputation fraud', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: PHONE, orderIds: [ORDER_ID] },
    });
    mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { id: 'admin' } });
    mocks.upsert.mockResolvedValue({ error: null });
  });

  it('rejects a rating for a delivered but refunded order', async () => {
    stubDb(orderRow({ refund_status: 'refunded' }));

    const res = await submitDishRatings(ORDER_ID, ratings);

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/refund|settled|completed/i);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects a rating whose payment was refunded even if refund_status is stale', async () => {
    stubDb(orderRow({ refund_status: null, payment_status: 'refunded' }));

    const res = await submitDishRatings(ORDER_ID, ratings);

    expect(res.success).toBe(false);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects a rating while a refund is pending', async () => {
    stubDb(orderRow({ refund_status: 'pending', payment_status: 'requires_refund' }));

    const res = await submitDishRatings(ORDER_ID, ratings);

    expect(res.success).toBe(false);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects a rating for a cancelled order', async () => {
    stubDb(orderRow({ order_status: 'cancelled', refund_status: 'refunded' }));

    const res = await submitDishRatings(ORDER_ID, ratings);

    expect(res.success).toBe(false);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('still accepts a rating for a settled delivery', async () => {
    stubDb(orderRow({ refund_status: 'none', payment_status: 'paid' }));

    const res = await submitDishRatings(ORDER_ID, ratings);

    expect(res).toEqual({ success: true });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });

  it('rejects an admin threshold below the configured minimum', async () => {
    stubDb(orderRow({}));

    const res = await updateAppSettings({ rating_display_threshold: 0 });

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/threshold/i);
  });
});
