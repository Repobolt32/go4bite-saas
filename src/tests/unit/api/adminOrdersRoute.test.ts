// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

const hoisted = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  getRequestTenant: vi.fn(),
  readOwnerOrders: vi.fn(),
  readCancelledOrders: vi.fn(),
  readCompletedOrders: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: hoisted.verifyAdminSession,
}));

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: hoisted.getRequestTenant,
}));

vi.mock('@/lib/ownerOrdersRead', () => ({
  readOwnerOrders: hoisted.readOwnerOrders,
}));

vi.mock('@/lib/cancelledOrdersRead', () => ({
  readCancelledOrders: hoisted.readCancelledOrders,
}));

vi.mock('@/lib/completedOrdersRead', () => ({
  readCompletedOrders: hoisted.readCompletedOrders,
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

import { GET } from '@/app/api/admin/orders/route';

const PATH_TENANT = {
  kind: 'path' as const,
  tenant: { id: 'tenant-a', slug: 'a', name: 'Restaurant A' },
};

function makeRequest(query = ''): NextRequest {
  const suffix = query ? `?${query}` : '';
  return new NextRequest(`http://localhost/api/admin/orders${suffix}`, {
    method: 'GET',
  });
}

describe('GET /api/admin/orders', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    hoisted.getRequestTenant.mockResolvedValue(PATH_TENANT);
    hoisted.readOwnerOrders.mockResolvedValue({ success: true, data: [] });
    hoisted.readCancelledOrders.mockResolvedValue({ success: true, data: { orders: [] } });
    hoisted.readCompletedOrders.mockResolvedValue({ success: true, data: { orders: [] } });
  });

  it('returns 401 JSON without querying orders when admin session is missing or invalid', async () => {
    hoisted.verifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

    const res = await GET(makeRequest());

    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({ success: false, error: 'Unauthorized' });
    expect(hoisted.getRequestTenant).not.toHaveBeenCalled();
    expect(hoisted.readOwnerOrders).not.toHaveBeenCalled();
  });

  it('returns 400 when the path slug cannot be resolved', async () => {
    hoisted.getRequestTenant.mockResolvedValueOnce({
      kind: 'invalid',
      error: 'Unknown restaurant',
    });

    const res = await GET(makeRequest());

    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'Unknown restaurant',
    });
    expect(hoisted.readOwnerOrders).not.toHaveBeenCalled();
  });

  it('passes status, q, and since query params plus the path tenant id to the shared reader', async () => {
    const sampleRows = [{ id: 'order-1', order_status: 'ready' }];
    hoisted.readOwnerOrders.mockResolvedValueOnce({ success: true, data: sampleRows });

    const res = await GET(
      makeRequest('status=ready&q=Riya&since=2026-12-07T09%3A59%3A00.000Z'),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({ success: true, data: sampleRows });
    expect(hoisted.readOwnerOrders).toHaveBeenCalledTimes(1);
    expect(hoisted.readOwnerOrders).toHaveBeenCalledWith('tenant-a', {
      statusFilter: 'ready',
      query: 'Riya',
      updatedSince: '2026-12-07T09:59:00.000Z',
    });
  });

  it('omits empty query params and passes null tenant for apex requests', async () => {
    hoisted.getRequestTenant.mockResolvedValueOnce({ kind: 'apex' });

    const res = await GET(makeRequest('q='));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true, data: [] });
    expect(hoisted.readOwnerOrders).toHaveBeenCalledWith(null, {
      statusFilter: undefined,
      query: undefined,
      updatedSince: undefined,
    });
  });

  it('returns 500 without leaking DB internals when readOwnerOrders fails', async () => {
    hoisted.readOwnerOrders.mockResolvedValueOnce({
      success: false,
      error: 'relation "orders" does not exist at character 15',
    });

    const res = await GET(makeRequest());

    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { success: boolean; error: string };
    expect(body.success).toBe(false);
    expect(body.error).toBe('Failed to load orders');
    expect(body.error).not.toContain('relation');
  });

  it('returns 500 without leaking stack/error details when readOwnerOrders throws', async () => {
    hoisted.readOwnerOrders.mockRejectedValueOnce(new Error('secret connection string leaked'));

    const res = await GET(makeRequest());

    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { success: boolean; error: string };
    expect(body).toEqual({ success: false, error: 'Failed to load orders' });
  });

  it('routes view=cancelled to the cancelled reader with cancelled_q kept separate from q', async () => {
    const sampleData = { orders: [{ id: 'cancelled-1' }], linkedOrder: null };
    hoisted.readCancelledOrders.mockResolvedValueOnce({ success: true, data: sampleData });

    const res = await GET(
      makeRequest(
        'view=cancelled&cancelled_q=Riya&q=ignored&page=2&order=ORD-0001&orderId=abc&today=1',
      ),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({ success: true, data: sampleData });
    expect(hoisted.readOwnerOrders).not.toHaveBeenCalled();
    expect(hoisted.readCompletedOrders).not.toHaveBeenCalled();
    expect(hoisted.readCancelledOrders).toHaveBeenCalledTimes(1);
    expect(hoisted.readCancelledOrders).toHaveBeenCalledWith('tenant-a', {
      query: 'Riya',
      page: '2',
      order: 'ORD-0001',
      orderId: 'abc',
      today: true,
    });
  });

  it('passes undefined cancelled reader params when omitted and treats today=true as true', async () => {
    await GET(makeRequest('view=cancelled&today=true'));
    expect(hoisted.readCancelledOrders).toHaveBeenCalledWith('tenant-a', {
      query: undefined,
      page: undefined,
      order: undefined,
      orderId: undefined,
      today: true,
    });

    await GET(makeRequest('view=cancelled&today=0&cancelled_q='));
    expect(hoisted.readCancelledOrders).toHaveBeenLastCalledWith('tenant-a', {
      query: undefined,
      page: undefined,
      order: undefined,
      orderId: undefined,
      today: undefined,
    });
  });

  it('passes null tenant to the cancelled reader for apex requests', async () => {
    hoisted.getRequestTenant.mockResolvedValueOnce({ kind: 'apex' });
    const res = await GET(makeRequest('view=cancelled&cancelled_q=Riya'));
    expect(res.status).toBe(200);
    expect(hoisted.readCancelledOrders).toHaveBeenCalledWith(null, expect.objectContaining({ query: 'Riya' }));
  });

  it('routes view=completed and view=all to the completed reader with q and range params', async () => {
    for (const view of ['completed', 'all']) {
      vi.clearAllMocks();
      hoisted.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
      hoisted.getRequestTenant.mockResolvedValue(PATH_TENANT);
      hoisted.readCompletedOrders.mockResolvedValue({ success: true, data: { orders: [] } });

      const res = await GET(makeRequest(`view=${view}&q=Riya&page=3&start=2026-12-20&end=2026-12-31`));
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(hoisted.readCompletedOrders).toHaveBeenCalledWith('tenant-a', {
        query: 'Riya',
        page: '3',
        start: '2026-12-20',
        end: '2026-12-31',
      });
      expect(hoisted.readOwnerOrders).not.toHaveBeenCalled();
      expect(hoisted.readCancelledOrders).not.toHaveBeenCalled();
    }
  });

  it('returns 500 without leaking internals when an alternate view reader fails', async () => {
    hoisted.readCancelledOrders.mockResolvedValueOnce({
      success: false,
      error: 'order_returns relation missing',
    });
    const res = await GET(makeRequest('view=cancelled'));
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'Failed to load orders',
    });
  });
});
