import { it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const single = vi.fn();
  const chain: Record<string, unknown> = {};
  const eq = vi.fn(() => chain);
  const select = vi.fn(() => chain);
  chain.select = select;
  chain.eq = eq;
  chain.single = single;
  const upsert = vi.fn().mockResolvedValue({ error: null });
  return { from: vi.fn(() => ({ select, upsert })), single, upsert };
});
const auth = vi.hoisted(() => ({ verifyCustomerSession: vi.fn(), verifyAdminSession: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
}));
vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: auth.verifyCustomerSession,
  verifyAdminSession: auth.verifyAdminSession,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));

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

it('resubmit for the same order+dish targets the same unique key (idempotent, no duplicate)', async () => {
  await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 3 }]);
  await submitDishRatings(ORDER_ID, [{ menuItemId: ITEM_ID, rating: 5 }]);

  const [firstRows, firstOpts] = mocks.upsert.mock.calls[0];
  const [secondRows, secondOpts] = mocks.upsert.mock.calls[1];
  expect(firstOpts).toEqual({ onConflict: 'order_id,menu_item_id' });
  expect(secondOpts).toEqual({ onConflict: 'order_id,menu_item_id' });
  expect((firstRows as Array<Record<string, unknown>>)[0]).toMatchObject({ order_id: ORDER_ID, menu_item_id: ITEM_ID });
  expect((secondRows as Array<Record<string, unknown>>)[0]).toMatchObject({ order_id: ORDER_ID, menu_item_id: ITEM_ID, rating: 5 });
});
