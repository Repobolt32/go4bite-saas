// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  resolveReadTenant: vi.fn(),
  readOwnerDashboardSnapshot: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.verifyAdminSession,
}));

vi.mock('@/lib/requestTenant', () => ({
  resolveReadTenant: mocks.resolveReadTenant,
}));

vi.mock('@/lib/ownerDashboardRead', () => ({
  readOwnerDashboardSnapshot: mocks.readOwnerDashboardSnapshot,
}));

import { getOwnerDashboardSnapshot } from '@/app/actions/ownerActions';
import { GET as getDashboardSnapshotRoute } from '@/app/api/admin/dashboard-snapshot/route';

const PATH_TENANT = {
  ok: true as const,
  tenantId: 'tenant-1',
  source: 'path' as const,
};

const SNAPSHOT = {
  orders: [{ id: 'ord-1' }],
  recommendations: [],
  lostBatchAlerts: [],
  pendingReturnIds: ['ret-1'],
  penaltyCandidates: [],
};

describe('owner dashboard snapshot (action + GET route)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyAdminSession.mockResolvedValue({ success: true });
    mocks.resolveReadTenant.mockResolvedValue(PATH_TENANT);
    mocks.readOwnerDashboardSnapshot.mockResolvedValue({ success: true, data: SNAPSHOT });
  });

  it('rejects unauthorized callers on Server Action and GET route before any tenant lookup or read', async () => {
    mocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    const actionRes = await getOwnerDashboardSnapshot();
    expect(actionRes).toEqual({ success: false, error: 'Unauthorized' });

    const routeRes = await getDashboardSnapshotRoute(
      new NextRequest('http://localhost/api/admin/dashboard-snapshot'),
    );
    expect(routeRes.status).toBe(401);
    await expect(routeRes.json()).resolves.toEqual({ success: false, error: 'Unauthorized' });

    expect(mocks.resolveReadTenant).not.toHaveBeenCalled();
    expect(mocks.readOwnerDashboardSnapshot).not.toHaveBeenCalled();
  });

  it('fails closed for an invalid tenant slug in the Server Action', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'invalid-slug',
      error: 'Unknown restaurant',
    });

    const res = await getOwnerDashboardSnapshot();

    expect(res).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(mocks.readOwnerDashboardSnapshot).not.toHaveBeenCalled();
  });

  it('fails closed on apex without a bridge tenant in the Server Action', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'no-bridge-tenant',
      error: 'Unknown restaurant',
    });

    const res = await getOwnerDashboardSnapshot();

    expect(res).toEqual({ success: false, error: 'Unknown restaurant' });
    expect(mocks.readOwnerDashboardSnapshot).not.toHaveBeenCalled();
  });

  it('forwards the path tenant and options from the Server Action', async () => {
    const res = await getOwnerDashboardSnapshot({ query: 'Riya' });

    expect(res).toEqual({ success: true, data: SNAPSHOT });
    expect(mocks.readOwnerDashboardSnapshot).toHaveBeenCalledWith('tenant-1', {
      query: 'Riya',
    });
  });

  it('passes the configured deployment bridge tenant on apex requests', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: true,
      tenantId: 'bridge-tenant',
      source: 'bridge',
    });

    await getOwnerDashboardSnapshot();

    expect(mocks.readOwnerDashboardSnapshot).toHaveBeenCalledWith('bridge-tenant', {});
  });

  it('GET route forwards query flags and sets the no-store header', async () => {
    const req = new NextRequest(
      'http://localhost/api/admin/dashboard-snapshot?includeOrders=0&includeRecommendations=0&includeAlerts=0&includeReturns=1&includePenalties=0&q=Ananya&since=2026-12-18T00:00:00Z',
    );
    const res = await getDashboardSnapshotRoute(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.readOwnerDashboardSnapshot).toHaveBeenCalledWith('tenant-1', {
      query: 'Ananya',
      updatedSince: '2026-12-18T00:00:00Z',
      includeOrders: false,
      includeRecommendations: false,
      includeLostBatchAlerts: false,
      includePendingReturns: true,
      includePenaltyCandidates: false,
    });

    const json = await res.json();
    expect(json).toEqual({ success: true, data: SNAPSHOT });
  });

  it('GET route defaults every section on', async () => {
    const res = await getDashboardSnapshotRoute(
      new NextRequest('http://localhost/api/admin/dashboard-snapshot'),
    );

    expect(res.status).toBe(200);
    expect(mocks.readOwnerDashboardSnapshot).toHaveBeenCalledWith('tenant-1', {
      query: undefined,
      updatedSince: undefined,
      includeOrders: true,
      includeRecommendations: true,
      includeLostBatchAlerts: true,
      includePendingReturns: true,
      includePenaltyCandidates: true,
    });
  });

  it('GET route fails closed for an invalid tenant slug before reading', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'invalid-slug',
      error: 'Unknown restaurant',
    });

    const res = await getDashboardSnapshotRoute(
      new NextRequest('http://localhost/api/admin/dashboard-snapshot'),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'Unknown restaurant',
    });
    expect(mocks.readOwnerDashboardSnapshot).not.toHaveBeenCalled();
  });

  it('GET route fails closed with 400 on apex without a bridge tenant', async () => {
    mocks.resolveReadTenant.mockResolvedValue({
      ok: false,
      kind: 'no-bridge-tenant',
      error: 'Unknown restaurant',
    });

    const res = await getDashboardSnapshotRoute(
      new NextRequest('http://localhost/api/admin/dashboard-snapshot'),
    );

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'Unknown restaurant',
    });
    expect(mocks.readOwnerDashboardSnapshot).not.toHaveBeenCalled();
  });

  it('GET route returns 500 with a stable error when the reader fails', async () => {
    mocks.readOwnerDashboardSnapshot.mockResolvedValue({
      success: false,
      error: 'orders read failed',
    });

    const res = await getDashboardSnapshotRoute(
      new NextRequest('http://localhost/api/admin/dashboard-snapshot'),
    );

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'Failed to load dashboard snapshot',
    });
  });
});
