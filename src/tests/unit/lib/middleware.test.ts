import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('jose', () => ({
  jwtVerify: vi.fn(),
}));

import { jwtVerify } from 'jose';
import { proxy } from '@/proxy';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

describe('proxy (formerly middleware)', () => {
  const createRequest = (pathname: string, cookie?: string) => ({
    nextUrl: { pathname, search: '' },
    headers: new Headers(),
    cookies: {
      get: () => (cookie ? { value: cookie } : undefined),
    },
    url: `http://localhost:3005${pathname}`,
  }) as unknown as NextRequest;

  const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    delete process.env.E2E_MODE;
    delete process.env.E2E_ALLOWED;
  });

  afterEach(() => {
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
  });

  it('should allow non-admin routes through', async () => {
    const req = createRequest('/');
    const result = await proxy(req);
    expect(result).toBeDefined();
  });

  it('should allow /admin/login without auth', async () => {
    const req = createRequest('/admin/login');
    const result = await proxy(req);
    expect(result).toBeDefined();
  });

  it('should redirect /admin/* to login without session cookie', async () => {
    const req = createRequest('/admin/orders');
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(req);
    expect(redirectSpy).toHaveBeenCalled();
  });

  it('should allow /admin/* with valid JWT', async () => {
    (jwtVerify as ReturnType<typeof vi.fn>).mockResolvedValue({
      payload: { role: 'admin' },
    });

    const req = createRequest('/admin/orders', 'valid-jwt-token');
    const nextSpy = vi.spyOn(NextResponse, 'next');

    await proxy(req);
    expect(nextSpy).toHaveBeenCalled();
  });

  it('should redirect /admin/* with expired/invalid JWT', async () => {
    (jwtVerify as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Invalid token')
    );

    const req = createRequest('/admin/orders', 'expired-jwt-token');
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(req);
    expect(redirectSpy).toHaveBeenCalled();
  });

  it('should bypass auth when E2E_MODE=true AND E2E_ALLOWED=true (dedicated gate)', async () => {
    process.env.E2E_MODE = 'true';
    process.env.E2E_ALLOWED = 'true';

    const req = createRequest('/admin/orders');
    const nextSpy = vi.spyOn(NextResponse, 'next');

    await proxy(req);
    expect(nextSpy).toHaveBeenCalled();
  });

  it('should load without JWT_SECRET (secret is lazy) and still serve /admin/login', async () => {
    const originalSecret = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    vi.resetModules();

    const fresh = await import('@/proxy');
    const req = createRequest('/admin/login');
    const result = await fresh.proxy(req);
    expect(result).toBeDefined();

    if (originalSecret) process.env.JWT_SECRET = originalSecret;
  });

  it('G-1: throws or returns 500 when E2E_MODE=true in production', async () => {
    process.env.E2E_MODE = 'true';
    process.env.NODE_ENV = 'production';

    const req = createRequest('/admin/orders');
    const res = await proxy(req);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toContain('E2E not allowed');
  });

  it('BUG-009: E2E bypass is inert without E2E_ALLOWED (falls through to cookie check)', async () => {
    process.env.E2E_MODE = 'true';
    // No E2E_ALLOWED → bypass must NOT engage.

    const req = createRequest('/admin/orders');
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(req);
    expect(redirectSpy).toHaveBeenCalled();
  });

  it('BUG-009: logs a loud warning whenever the E2E bypass is active', async () => {
    process.env.E2E_MODE = 'true';
    process.env.E2E_ALLOWED = 'true';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const req = createRequest('/admin/orders');
    await proxy(req);

    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/E2E/));
    warnSpy.mockRestore();
  });

  it('BUG-009: redirects a valid RIDER JWT (no role claim) hitting /admin/*', async () => {
    (jwtVerify as ReturnType<typeof vi.fn>).mockResolvedValue({
      payload: { id: 'rider-1', name: 'Rider', phone: '9999999999' },
    });

    const req = createRequest('/admin/orders', 'valid-rider-jwt');
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(req);
    expect(redirectSpy).toHaveBeenCalled();
  });

  it('BUG-009: redirects a JWT with a non-admin role claim', async () => {
    (jwtVerify as ReturnType<typeof vi.fn>).mockResolvedValue({
      payload: { role: 'rider' },
    });

    const req = createRequest('/admin/orders', 'wrong-role-jwt');
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(req);
    expect(redirectSpy).toHaveBeenCalled();
  });

  it('should throw fail-loud when verifying a session without JWT_SECRET', async () => {
    const originalSecret = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    vi.resetModules();

    const fresh = await import('@/proxy');
    const req = createRequest('/admin/orders', 'some-jwt-token');
    await expect(fresh.proxy(req)).rejects.toThrow('JWT_SECRET is not configured');

    if (originalSecret) process.env.JWT_SECRET = originalSecret;
  });
});
