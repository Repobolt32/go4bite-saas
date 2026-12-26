// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

const hoisted = vi.hoisted(() => ({
  requireRiderMembership: vi.fn(),
  readRiderDashboardData: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireRiderMembership: hoisted.requireRiderMembership }));
vi.mock('@/lib/riderDashboardRead', () => ({
  RIDER_DB_TIMEOUT_MS: 6_000,
  readRiderDashboardData: hoisted.readRiderDashboardData,
}));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { GET, dynamic } from '@/app/api/rider/dashboard/route';

const RIDER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER_RIDER_ID = '11111111-2222-4333-8444-555555555555';

const samplePayload = {
  success: true,
  authExpired: false,
  stats: {
    totalDeliveries: 12,
    totalEarnings: 900,
    todayDeliveries: 2,
    todayEarnings: 140,
    todayDistanceKm: 5.5,
    weekDeliveries: 7,
    weekEarnings: 520,
  },
  activeOrders: [],
  pendingReturns: [],
  penaltyNotice: null,
};

const activeGate = {
  success: true,
  session: { id: RIDER_ID, name: 'Rider', phone: '9999999999' },
  tenantId: 'tenant-a',
  membership: { id: 'm1', restaurantId: 'tenant-a', status: 'active', membershipEpoch: 1 },
};

function makeRequest(query = '', headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost/api/rider/dashboard${query}`, {
    method: 'GET',
    headers,
  });
}

describe('GET /api/rider/dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.requireRiderMembership.mockResolvedValue(activeGate);
    hoisted.readRiderDashboardData.mockResolvedValue(samplePayload);
  });

  it('exports force-dynamic so dashboard polling is never cached', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it('returns 200 with the shared dashboard payload when membership and riderId match', async () => {
    const res = await GET(
      makeRequest(`?riderId=${RIDER_ID}`, { authorization: 'Bearer valid-tok' }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual(samplePayload);
    expect(hoisted.requireRiderMembership).toHaveBeenCalledTimes(1);
    expect(hoisted.requireRiderMembership).toHaveBeenCalledWith('valid-tok');
    expect(hoisted.readRiderDashboardData).toHaveBeenCalledTimes(1);
    expect(hoisted.readRiderDashboardData).toHaveBeenCalledWith(RIDER_ID);
  });

  it('returns 200 when optional riderId query param is omitted', async () => {
    const res = await GET(makeRequest('', { authorization: 'Bearer valid-tok' }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual(samplePayload);
    expect(hoisted.readRiderDashboardData).toHaveBeenCalledWith(RIDER_ID);
  });

  it('returns 401 when Authorization bearer token is missing', async () => {
    const res = await GET(makeRequest(`?riderId=${RIDER_ID}`));

    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({
      success: false,
      authExpired: true,
      error: 'Unauthorized',
    });
    expect(hoisted.requireRiderMembership).not.toHaveBeenCalled();
    expect(hoisted.readRiderDashboardData).not.toHaveBeenCalled();
  });

  it('returns 401 when membership verification fails', async () => {
    hoisted.requireRiderMembership.mockResolvedValueOnce({
      success: false,
      error: 'Unauthorized',
    });

    const res = await GET(
      makeRequest(`?riderId=${RIDER_ID}`, { authorization: 'Bearer bad-tok' }),
    );

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({
      success: false,
      authExpired: true,
      error: 'Unauthorized',
    });
    expect(hoisted.readRiderDashboardData).not.toHaveBeenCalled();
  });

  it('returns 401 when riderId query param is invalid UUID or mismatches session id', async () => {
    const badUuidRes = await GET(
      makeRequest('?riderId=not-a-uuid', { authorization: 'Bearer valid-tok' }),
    );
    expect(badUuidRes.status).toBe(401);
    await expect(badUuidRes.json()).resolves.toEqual({
      success: false,
      authExpired: true,
      error: 'Unauthorized',
    });
    expect(hoisted.requireRiderMembership).not.toHaveBeenCalled();

    const mismatchRes = await GET(
      makeRequest(`?riderId=${OTHER_RIDER_ID}`, { authorization: 'Bearer valid-tok' }),
    );
    expect(mismatchRes.status).toBe(401);
    await expect(mismatchRes.json()).resolves.toEqual({
      success: false,
      authExpired: true,
      error: 'Unauthorized',
    });
    expect(hoisted.readRiderDashboardData).not.toHaveBeenCalled();
  });

  it('returns 401 when the verified session id is not a valid UUID', async () => {
    hoisted.requireRiderMembership.mockResolvedValueOnce({
      ...activeGate,
      session: { id: 'not-a-uuid', name: 'Rider', phone: '9' },
    });

    const res = await GET(makeRequest('', { authorization: 'Bearer valid-tok' }));

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({
      success: false,
      authExpired: true,
      error: 'Unauthorized',
    });
    expect(hoisted.readRiderDashboardData).not.toHaveBeenCalled();
  });

  it('returns 503 with authExpired=false when membership verification is temporarily unavailable', async () => {
    hoisted.requireRiderMembership.mockResolvedValueOnce({
      success: false,
      error: 'Service Unavailable',
      unavailable: true,
    });

    const res = await GET(
      makeRequest(`?riderId=${RIDER_ID}`, { authorization: 'Bearer valid-tok' }),
    );

    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({
      success: false,
      authExpired: false,
      error: 'Dashboard refresh temporarily unavailable',
    });
    expect(hoisted.readRiderDashboardData).not.toHaveBeenCalled();
  });

  it('returns 503 with authExpired=false when membership verification times out', async () => {
    vi.useFakeTimers();
    try {
      hoisted.requireRiderMembership.mockReturnValueOnce(new Promise(() => {}));

      const pending = GET(
        makeRequest(`?riderId=${RIDER_ID}`, { authorization: 'Bearer valid-tok' }),
      );
      await vi.advanceTimersByTimeAsync(6_000);
      const res = await pending;

      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toEqual({
        success: false,
        authExpired: false,
        error: 'Dashboard refresh temporarily unavailable',
      });
      expect(hoisted.readRiderDashboardData).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns 503 with authExpired=false when membership verification throws', async () => {
    hoisted.requireRiderMembership.mockRejectedValueOnce(new Error('db down'));

    const res = await GET(
      makeRequest(`?riderId=${RIDER_ID}`, { authorization: 'Bearer valid-tok' }),
    );

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      success: false,
      authExpired: false,
      error: 'Dashboard refresh temporarily unavailable',
    });
    expect(hoisted.readRiderDashboardData).not.toHaveBeenCalled();
  });
});
