import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

const hoisted = vi.hoisted(() => ({
  recordRiderLocation: vi.fn(),
  verifyRiderToken: vi.fn(),
  verifyRiderExists: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock('@/lib/riderLocationWrite', () => ({ recordRiderLocation: hoisted.recordRiderLocation }));
vi.mock('@/lib/auth', () => ({ verifyRiderToken: hoisted.verifyRiderToken }));
vi.mock('@/app/actions/riderActions', () => ({ verifyRiderExists: hoisted.verifyRiderExists }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: hoisted.rateLimit }));

import { POST } from '@/app/api/rider/location/route';

const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const TENANT_ID = '11111111-1111-4111-8111-111111111111';

function makeRequest(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost/api/rider/location', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('POST /api/rider/location', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.rateLimit.mockReturnValue({ allowed: true });
    hoisted.verifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: RIDER_ID, name: 'Rider', phone: '9999999999' },
    });
    hoisted.verifyRiderExists.mockResolvedValue({
      success: true,
      membership: { id: 'membership-a', restaurantId: TENANT_ID },
    });
    hoisted.recordRiderLocation.mockResolvedValue({ success: true });
  });

  it('writes through the shared writer and returns 200', async () => {
    const res = await POST(makeRequest({ lat: 24.79, lng: 85.01 }, { authorization: 'Bearer tok' }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true });
    expect(hoisted.recordRiderLocation).toHaveBeenCalledWith(RIDER_ID, 24.79, 85.01, TENANT_ID);
  });

  it('returns 500 when the shared writer fails', async () => {
    hoisted.recordRiderLocation.mockResolvedValueOnce({ success: false, error: 'db down' });

    const res = await POST(makeRequest({ lat: 24.79, lng: 85.01 }, { authorization: 'Bearer tok' }));

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ success: false, error: 'db down' });
  });

  it('rejects invalid coordinates before any write', async () => {
    const res = await POST(makeRequest({ lat: 999, lng: 85.01 }, { authorization: 'Bearer tok' }));

    expect(res.status).toBe(400);
    expect(hoisted.recordRiderLocation).not.toHaveBeenCalled();
  });

  it('rejects a missing bearer token before any write', async () => {
    const res = await POST(makeRequest({ lat: 24.79, lng: 85.01 }));

    expect(res.status).toBe(401);
    expect(hoisted.recordRiderLocation).not.toHaveBeenCalled();
  });

  it('resolves the tenant from the active membership, never the body', async () => {
    const res = await POST(
      makeRequest(
        { lat: 24.79, lng: 85.01, restaurantId: 'body-tenant', tenantId: 'body-tenant' },
        { authorization: 'Bearer tok' },
      ),
    );

    expect(res.status).toBe(200);
    expect(hoisted.recordRiderLocation).toHaveBeenCalledWith(RIDER_ID, 24.79, 85.01, TENANT_ID);
  });

  it('refuses a rider with no active membership', async () => {
    hoisted.verifyRiderExists.mockResolvedValueOnce({ success: true, membership: null });

    const res = await POST(makeRequest({ lat: 24.79, lng: 85.01 }, { authorization: 'Bearer tok' }));

    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'No active restaurant membership',
    });
    expect(hoisted.recordRiderLocation).not.toHaveBeenCalled();
  });
});
