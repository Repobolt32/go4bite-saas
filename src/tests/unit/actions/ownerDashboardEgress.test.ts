import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));

import { getConfirmedOrders, getOrdersForOwner } from '@/app/actions/ownerActions';

function spyOrdersChain(rows: Record<string, unknown>[]) {
  const calls: { selectArg?: string; gteArgs: unknown[][] } = { gteArgs: [] };
  const chain = {
    select: vi.fn((cols: string) => {
      calls.selectArg = cols;
      return chain;
    }),
    is: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    gte: vi.fn((...args: unknown[]) => {
      calls.gteArgs.push(args);
      return chain;
    }),
    or: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    then: (onFulfilled: (v: { data: Record<string, unknown>[]; error: null }) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(onFulfilled),
  };
  return { chain, calls };
}

describe('Ticket 08 — owner order queries select rendered columns and apply updated_at cursor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T10:00:00.000Z'));
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('getOrdersForOwner selects explicit rendered columns (no * and no route_polyline)', async () => {
    const { chain, calls } = spyOrdersChain([]);
    mocks.mockFrom.mockReturnValue(chain);

    const res = await getOrdersForOwner();
    expect(res.success).toBe(true);
    expect(calls.selectArg).toBeDefined();
    expect(calls.selectArg).not.toContain('*');
    expect(calls.selectArg).not.toContain('route_polyline');
    expect(calls.selectArg).not.toContain('delivery_code_encrypted');
    expect(calls.selectArg).toContain('updated_at');
    expect(calls.selectArg).toContain('paid_at');
    expect(calls.selectArg).toContain('friendly_id');
  });

  it('getConfirmedOrders selects explicit rendered columns (no * and no route_polyline)', async () => {
    const { chain, calls } = spyOrdersChain([]);
    mocks.mockFrom.mockReturnValue(chain);

    const res = await getConfirmedOrders();
    expect(res.success).toBe(true);
    expect(calls.selectArg).toBeDefined();
    expect(calls.selectArg).not.toContain('*');
    expect(calls.selectArg).not.toContain('route_polyline');
    expect(calls.selectArg).toContain('paid_at');
  });

  it('getOrdersForOwner applies gte(updated_at, since) when updatedSince cursor is supplied', async () => {
    const sinceIso = '2026-12-07T09:59:00.000Z';
    const { chain, calls } = spyOrdersChain([
      {
        id: 'order-updated',
        order_status: 'preparing',
        payment_method: 'cod',
        created_at: '2026-12-07T09:58:00.000Z',
        paid_at: null,
        updated_at: '2026-12-07T09:59:30.000Z',
      },
      {
        id: 'online-inside-window',
        order_status: 'confirmed',
        payment_method: 'online',
        paid_at: '2026-12-07T09:59:50.000Z',
        created_at: '2026-12-07T09:55:00.000Z',
        updated_at: '2026-12-07T09:59:50.000Z',
      },
    ]);
    mocks.mockFrom.mockReturnValue(chain);

    const res = await getOrdersForOwner(undefined, undefined, sinceIso);
    expect(res.success).toBe(true);
    expect(calls.gteArgs).toContainEqual(['updated_at', sinceIso]);
    // Still enforces release-window gate on confirmed orders returned by delta poll
    expect(res.data!.map((o) => o.id)).toEqual(['order-updated']);
  });
});
