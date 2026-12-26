// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

const hoisted = vi.hoisted(() => ({
  requireRiderMembership: vi.fn(),
  readRider24HHistory: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireRiderMembership: hoisted.requireRiderMembership }));
vi.mock('@/lib/riderDashboardRead', () => ({
  RIDER_DB_TIMEOUT_MS: 6_000,
}));
vi.mock('@/lib/riderHistoryRead', () => ({
  readRider24HHistory: hoisted.readRider24HHistory,
}));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { GET, dynamic } from '@/app/api/rider/history/route';

const RIDER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER_RIDER_ID = '11111111-2222-4333-8444-555555555555';

const activeGate = {
  success: true,
  session: { id: RIDER_ID, name: 'Rider', phone: '9999999999' },
  tenantId: 'tenant-a',
  membership: { id: 'm1', restaurantId: 'tenant-a', status: 'active', membershipEpoch: 1 },
};

const sampleRows = [
  {
    id: '33333333-3333-4333-8333-333333333333',
    friendly_id: 'ORD-101',
    customer_name: 'Riya',
    delivery_address: '10 Park Street',
    distance_km: 2.2,
    rider_earning: 40,
    delivered_at: '2026-12-18T06:00:00.000Z',
    updated_at: '2026-12-18T06:00:00.000Z',
    order_status: 'delivered',
  },
];

function makeRequest(query = '', headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost/api/rider/history${query}`, {
    method: 'GET',
    headers,
  });
}

describe('GET /api/rider/history', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.requireRiderMembership.mockResolvedValue(activeGate);
    hoisted.readRider24HHistory.mockResolvedValue(sampleRows);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('exports force-dynamic so history reads are never cached', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it('returns 200 with no-store header and tenant-scoped history rows when token and riderId match', async () => {
    const res = await GET(
      makeRequest(`?riderId=${RIDER_ID}`, { authorization: 'Bearer valid-tok' }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({ success: true, data: sampleRows });
    expect(hoisted.requireRiderMembership).toHaveBeenCalledTimes(1);
    expect(hoisted.requireRiderMembership).toHaveBeenCalledWith('valid-tok');
    expect(hoisted.readRider24HHistory).toHaveBeenCalledTimes(1);
    expect(hoisted.readRider24HHistory).toHaveBeenCalledWith(RIDER_ID, 'tenant-a');
  });

  it('returns 200 when optional riderId query param is omitted', async () => {
    const res = await GET(makeRequest('', { authorization: 'Bearer valid-tok' }));

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({ success: true, data: sampleRows });
    expect(hoisted.readRider24HHistory).toHaveBeenCalledWith(RIDER_ID, 'tenant-a');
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
    expect(hoisted.readRider24HHistory).not.toHaveBeenCalled();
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
    expect(hoisted.readRider24HHistory).not.toHaveBeenCalled();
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
    expect(hoisted.readRider24HHistory).not.toHaveBeenCalled();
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
    expect(hoisted.readRider24HHistory).not.toHaveBeenCalled();
  });

  it('returns 503 with authExpired=false when membership verification is unavailable or times out', async () => {
    hoisted.requireRiderMembership.mockResolvedValueOnce({
      success: false,
      error: 'Service Unavailable',
      unavailable: true,
    });

    const unavailableRes = await GET(
      makeRequest(`?riderId=${RIDER_ID}`, { authorization: 'Bearer valid-tok' }),
    );
    expect(unavailableRes.status).toBe(503);
    expect(unavailableRes.headers.get('cache-control')).toBe('no-store');
    await expect(unavailableRes.json()).resolves.toEqual({
      success: false,
      authExpired: false,
      error: 'History temporarily unavailable',
    });
    expect(hoisted.readRider24HHistory).not.toHaveBeenCalled();

    vi.useFakeTimers();
    hoisted.requireRiderMembership.mockReturnValueOnce(new Promise(() => {}));
    const pending = GET(
      makeRequest(`?riderId=${RIDER_ID}`, { authorization: 'Bearer valid-tok' }),
    );
    await vi.advanceTimersByTimeAsync(6_000);
    const timeoutRes = await pending;

    expect(timeoutRes.status).toBe(503);
    await expect(timeoutRes.json()).resolves.toEqual({
      success: false,
      authExpired: false,
      error: 'History temporarily unavailable',
    });
    expect(hoisted.readRider24HHistory).not.toHaveBeenCalled();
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
      error: 'History temporarily unavailable',
    });
    expect(hoisted.readRider24HHistory).not.toHaveBeenCalled();
  });

  it('returns 503 with authExpired=false when history query times out or fails', async () => {
    hoisted.readRider24HHistory.mockRejectedValueOnce(new Error('DB connection failed'));

    const errRes = await GET(
      makeRequest(`?riderId=${RIDER_ID}`, { authorization: 'Bearer valid-tok' }),
    );
    expect(errRes.status).toBe(503);
    expect(errRes.headers.get('cache-control')).toBe('no-store');
    await expect(errRes.json()).resolves.toEqual({
      success: false,
      authExpired: false,
      error: 'History temporarily unavailable',
    });

    vi.useFakeTimers();
    hoisted.readRider24HHistory.mockReturnValueOnce(new Promise(() => {}));
    const pending = GET(
      makeRequest(`?riderId=${RIDER_ID}`, { authorization: 'Bearer valid-tok' }),
    );
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(6_000);
    const timeoutRes = await pending;

    expect(timeoutRes.status).toBe(503);
    await expect(timeoutRes.json()).resolves.toEqual({
      success: false,
      authExpired: false,
      error: 'History temporarily unavailable',
    });
  });
});
