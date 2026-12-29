// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

const hoisted = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  resolveReadTenant: vi.fn(),
  readOwnerOrders: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: hoisted.verifyAdminSession,
}));

vi.mock('@/lib/requestTenant', () => ({
  resolveReadTenant: hoisted.resolveReadTenant,
}));

vi.mock('@/lib/ownerOrdersRead', () => ({
  readOwnerOrders: hoisted.readOwnerOrders,
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

import { GET } from '@/app/api/admin/orders/route';

const PATH_TENANT = { ok: true as const, tenantId: 'tenant-a', source: 'path' as const };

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
    hoisted.resolveReadTenant.mockResolvedValue(PATH_TENANT);
    hoisted.readOwnerOrders.mockResolvedValue({ success: true, data: [] });
  });

  it('returns 401 JSON without querying orders when admin session is missing or invalid', async () => {
    hoisted.verifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

    const res = await GET(makeRequest());

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ success: false, error: 'Unauthorized' });
    expect(hoisted.resolveReadTenant).not.toHaveBeenCalled();
    expect(hoisted.readOwnerOrders).not.toHaveBeenCalled();
  });

  it('returns 400 when the path slug cannot be resolved', async () => {
    hoisted.resolveReadTenant.mockResolvedValueOnce({
      ok: false,
      kind: 'invalid-slug',
      error: 'Unknown restaurant',
    });

    const res = await GET(makeRequest());

    expect(res.status).toBe(400);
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

  it('fails closed with 400 on apex requests without a bridge tenant', async () => {
    hoisted.resolveReadTenant.mockResolvedValueOnce({
      ok: false,
      kind: 'no-bridge-tenant',
      error: 'Unknown restaurant',
    });

    const res = await GET(makeRequest('q='));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'Unknown restaurant',
    });
    expect(hoisted.readOwnerOrders).not.toHaveBeenCalled();
  });

  it('omits empty query params and passes the bridge tenant for apex requests', async () => {
    hoisted.resolveReadTenant.mockResolvedValueOnce({
      ok: true,
      tenantId: 'bridge-a',
      source: 'bridge',
    });

    const res = await GET(makeRequest('q='));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true, data: [] });
    expect(hoisted.readOwnerOrders).toHaveBeenCalledWith('bridge-a', {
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
    const body = (await res.json()) as { success: boolean; error: string };
    expect(body.success).toBe(false);
    expect(body.error).toBe('Failed to load orders');
    expect(body.error).not.toContain('relation');
  });

  it('returns 500 without leaking stack/error details when readOwnerOrders throws', async () => {
    hoisted.readOwnerOrders.mockRejectedValueOnce(new Error('secret connection string leaked'));

    const res = await GET(makeRequest());

    expect(res.status).toBe(500);
    const body = (await res.json()) as { success: boolean; error: string };
    expect(body).toEqual({ success: false, error: 'Failed to load orders' });
  });
});
