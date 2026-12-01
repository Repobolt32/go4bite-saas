// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockResolveTenantBySlug: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('@/lib/tenant', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant')>('@/lib/tenant');
  return {
    ...actual,
    resolveTenantBySlug: mocks.mockResolveTenantBySlug,
  };
});

import { GET } from '@/app/t/[token]/route';
import { signTrackingToken } from '@/lib/trackingToken';

describe('/t/[token] redirect route (VC-2.3)', () => {
  const ORDER_ID = '123e4567-e89b-12d3-a456-426614174000';
  const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('JWT_SECRET', 'test-jwt-secret-must-be-at-least-32-chars-long');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://resto.example.com');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('307-redirects valid token to /track/order/{id}?t={token} with no-store', async () => {
    const token = await signTrackingToken(ORDER_ID);
    const req = new NextRequest(`https://resto.example.com/t/${token}`);

    const res = await GET(req, { params: Promise.resolve({ token }) });

    expect(res.status).toBe(307);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const location = res.headers.get('location');
    expect(location).toBe(
      `https://resto.example.com/track/order/${encodeURIComponent(ORDER_ID)}?t=${encodeURIComponent(token)}`
    );
  });

  it('307-redirects tenant-scoped /<slug>/t/<token> to /<slug>/track/order/{id}?t={token} when order matches tenant', async () => {
    mocks.mockResolveTenantBySlug.mockResolvedValue({
      id: TENANT_A,
      slug: 'bistro-a',
      name: 'Bistro A',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: { id: ORDER_ID, restaurant_id: TENANT_A }, error: null }),
        }),
      }),
    });

    const token = await signTrackingToken(ORDER_ID, TENANT_A);
    const req = new NextRequest(`https://saas.example.com/t/${token}`, {
      headers: { host: 'saas.example.com', 'x-go4bite-tenant': 'bistro-a' },
    });

    const res = await GET(req, { params: Promise.resolve({ token }) });

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(
      `https://saas.example.com/bistro-a/track/order/${encodeURIComponent(ORDER_ID)}?t=${encodeURIComponent(token)}`
    );
  });

  it('returns 410 Gone when /<slug>/t/<token> slug does not own the order', async () => {
    mocks.mockResolveTenantBySlug.mockResolvedValue({
      id: TENANT_B,
      slug: 'bistro-b',
      name: 'Bistro B',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });

    const token = await signTrackingToken(ORDER_ID, TENANT_A);
    const req = new NextRequest(`https://saas.example.com/t/${token}`, {
      headers: { host: 'saas.example.com', 'x-go4bite-tenant': 'bistro-b' },
    });

    const res = await GET(req, { params: Promise.resolve({ token }) });

    expect(res.status).toBe(410);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('returns 410 Gone with no-store for invalid token', async () => {
    const req = new NextRequest('https://resto.example.com/t/garbage-token');
    const res = await GET(req, { params: Promise.resolve({ token: 'garbage-token' }) });

    expect(res.status).toBe(410);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('returns 410 Gone for missing token', async () => {
    const req = new NextRequest('https://resto.example.com/t/');
    const res = await GET(req, { params: Promise.resolve({ token: '' }) });

    expect(res.status).toBe(410);
  });
});
