import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

const hoisted = vi.hoisted(() => ({
  recordRiderLocation: vi.fn(),
  verifyRiderToken: vi.fn(),
  verifyRiderExists: vi.fn(),
  rateLimit: vi.fn(),
  resolveTenantBySlug: vi.fn(),
}));

vi.mock('@/lib/riderLocationWrite', () => ({ recordRiderLocation: hoisted.recordRiderLocation }));
vi.mock('@/lib/auth', () => ({ verifyRiderToken: hoisted.verifyRiderToken }));
vi.mock('@/app/actions/riderActions', () => ({ verifyRiderExists: hoisted.verifyRiderExists }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: hoisted.rateLimit }));
vi.mock('@/lib/tenant', () => ({ resolveTenantBySlug: hoisted.resolveTenantBySlug }));

import { POST } from '@/app/api/rider/location/route';

const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const TENANT_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const TENANT_B = 'bbbbbbbb-2222-4222-8222-222222222222';

function makeRequest(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost/api/rider/location', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function riderSession(restaurantId: string | null = TENANT_A) {
  return {
    success: true,
    session: { id: RIDER_ID, name: 'Rider', phone: '9999999999', restaurantId },
  };
}

describe('POST /api/rider/location', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.rateLimit.mockReturnValue({ allowed: true });
    hoisted.verifyRiderToken.mockResolvedValue(riderSession());
    hoisted.verifyRiderExists.mockResolvedValue({ success: true });
    hoisted.recordRiderLocation.mockResolvedValue({ success: true });
    hoisted.resolveTenantBySlug.mockResolvedValue({
      id: TENANT_A,
      slug: 'tenant-a',
      name: 'Tenant A',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
  });

  it('writes through the shared writer with the tenant from the token', async () => {
    const res = await POST(makeRequest({ lat: 24.79, lng: 85.01 }, { authorization: 'Bearer tok' }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true });
    expect(hoisted.recordRiderLocation).toHaveBeenCalledWith(TENANT_A, RIDER_ID, 24.79, 85.01);
  });

  it('rate-limits on a tenant-scoped key', async () => {
    await POST(makeRequest({ lat: 24.79, lng: 85.01 }, { authorization: 'Bearer tok' }));

    expect(hoisted.rateLimit).toHaveBeenCalledWith(`rider_location:t:${TENANT_A}:${RIDER_ID}`, 12);
  });

  it('rejects an identity-only rider token without a write', async () => {
    hoisted.verifyRiderToken.mockResolvedValueOnce(riderSession(null));

    const res = await POST(makeRequest({ lat: 24.79, lng: 85.01 }, { authorization: 'Bearer tok' }));

    expect(res.status).toBe(403);
    expect(hoisted.recordRiderLocation).not.toHaveBeenCalled();
  });

  it('rejects a path tenant that does not match the token claim', async () => {
    hoisted.resolveTenantBySlug.mockResolvedValueOnce({
      id: TENANT_B,
      slug: 'tenant-b',
      name: 'Tenant B',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });

    const res = await POST(
      makeRequest(
        { lat: 24.79, lng: 85.01 },
        { authorization: 'Bearer tok', 'x-go4bite-tenant': 'tenant-b' }
      )
    );

    expect(res.status).toBe(403);
    expect(hoisted.recordRiderLocation).not.toHaveBeenCalled();
  });

  it('accepts a matching path tenant header', async () => {
    const res = await POST(
      makeRequest(
        { lat: 24.79, lng: 85.01 },
        { authorization: 'Bearer tok', 'x-go4bite-tenant': 'tenant-a' }
      )
    );

    expect(res.status).toBe(200);
    expect(hoisted.resolveTenantBySlug).toHaveBeenCalledWith('tenant-a');
    expect(hoisted.recordRiderLocation).toHaveBeenCalledWith(TENANT_A, RIDER_ID, 24.79, 85.01);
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
});
