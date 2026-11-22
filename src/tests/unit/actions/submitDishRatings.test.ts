import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const single = vi.fn();
  const chain: Record<string, unknown> = {};
  const eq = vi.fn(() => chain);
  const select = vi.fn(() => chain);
  chain.select = select;
  chain.eq = eq;
  chain.single = single;
  const upsert = vi.fn().mockResolvedValue({ error: null });
  const from = vi.fn(() => ({ select, upsert }));
  return { from, select, eq, single, upsert };
});
const auth = vi.hoisted(() => ({ verifyCustomerSession: vi.fn() }));
const rl = vi.hoisted(() => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));
const reval = vi.hoisted(() => ({ revalidatePath: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
}));
vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: auth.verifyCustomerSession,
  verifyAdminSession: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: reval.revalidatePath }));
vi.mock('next/headers', () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: rl.rateLimit }));

import { submitDishRatings } from '@/app/actions/ratingActions';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_ID = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.upsert.mockResolvedValue({ error: null });
  auth.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '99999', orderIds: [ORDER_ID] } });
  mocks.single.mockResolvedValue({
    data: {
      id: ORDER_ID,
      order_status: 'delivered',
      customer_phone: '99999',
      items: [{ id: ITEM_ID, name: 'Ordered Dish', quantity: 1 }],
    },
    error: null,
  });
});

describe('submitDishRatings', () => {
  it('upserts ratings for a delivered order owned by the session', async () => {
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5, comment: 'Great' }]);
    expect(res.success).toBe(true);
    const [rows, opts] = mocks.upsert.mock.calls[0];
    expect(rows[0]).toMatchObject({
      restaurant_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      order_id: ORDER_ID,
      menu_item_id: ITEM_ID,
      rating: 5,
      comment: 'Great',
    });
    expect(opts).toEqual({ onConflict: 'order_id,menu_item_id' });
  });

  it('rejects when the order is not delivered', async () => {
    mocks.single.mockResolvedValue({ data: { id: ORDER_ID, order_status: 'out_for_delivery', customer_phone: '99999' }, error: null });
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);
    expect(res.success).toBe(false);
  });

  it('rejects when the session does not own the order', async () => {
    auth.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '11111', orderIds: [ORDER_ID], phoneVerified: true } });
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);
    expect(res.success).toBe(false);
  });

  it('rejects out-of-range stars', async () => {
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 6 }]);
    expect(res.success).toBe(false);
  });

  it('rejects a rating for a dish that is not part of the order', async () => {
    const OTHER_ITEM = '33333333-3333-4333-8333-333333333333';
    mocks.single.mockResolvedValue({
      data: {
        id: ORDER_ID,
        order_status: 'delivered',
        customer_phone: '99999',
        items: [{ id: ITEM_ID, name: 'Ordered Dish', quantity: 1 }],
      },
      error: null,
    });

    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: OTHER_ITEM, rating: 5 }]);
    expect(res.success).toBe(false);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects duplicate dishes within a single submission', async () => {
    const res = await submitDishRatings(ORDER_ID, [
      { menuItemId: ITEM_ID, rating: 5 },
      { menuItemId: ITEM_ID, rating: 3 },
    ]);
    expect(res.success).toBe(false);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('throttles repeated submissions', async () => {
    rl.rateLimit.mockReturnValueOnce({ allowed: false, retryAfter: 30 });
    const res = await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/too many/i);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('revalidates the menu so the new rating badges appear', async () => {
    await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);
    expect(reval.revalidatePath).toHaveBeenCalledWith('/');
    expect(reval.revalidatePath).toHaveBeenCalledWith(`/track/order/${ORDER_ID}`);
    expect(reval.revalidatePath).toHaveBeenCalledWith('/admin/menu');
  });

  it('neutralizes markup in the stored comment', async () => {
    await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5, comment: '<script>alert(1)</script>' }]);
    const [rows] = mocks.upsert.mock.calls[0];
    expect(rows[0].comment).not.toMatch(/[<>]/);
  });
});
