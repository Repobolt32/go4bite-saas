// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { SignJWT } from 'jose';
import { signAdminSession } from '@/lib/auth';
import { proxy } from '@/proxy';

function createRequest(pathname: string, cookie?: string) {
  return {
    nextUrl: { pathname, search: '' },
    cookies: {
      get: (name: string) => (cookie && name === '__Host-admin_session' ? { value: cookie } : undefined),
    },
    url: `http://localhost:3005${pathname}`,
  } as unknown as NextRequest;
}

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

describe('proxy admin session verification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    delete process.env.JWT_ADMIN_SECRET;
  });

  afterEach(() => {
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    delete process.env.JWT_ADMIN_SECRET;
  });

  /**
   * Regression: proxy used to verify with the raw JWT_SECRET while
   * signAdminSession signed with the HKDF-derived admin key, so every real
   * login was redirected back to /admin/login forever.
   */
  it('accepts the cookie minted by signAdminSession', async () => {
    const token = await signAdminSession({ accountId: 'acct-1', tenantId: 'tenant-1', membershipTokenVersion: 0, accountTokenVersion: 0 });
    const nextSpy = vi.spyOn(NextResponse, 'next');
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(createRequest('/admin/orders', token));

    expect(nextSpy).toHaveBeenCalled();
    expect(redirectSpy).not.toHaveBeenCalled();
  });

  it('rejects a token signed with the raw JWT_SECRET in production', async () => {
    process.env.NODE_ENV = 'production';
    const token = await new SignJWT({ role: 'admin', token_version: 0 })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('go4bite')
      .setAudience('go4bite:admin')
      .setIssuedAt()
      .setExpirationTime('24h')
      .sign(new TextEncoder().encode(process.env.JWT_SECRET as string));

    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(createRequest('/admin/orders', token));

    expect(redirectSpy).toHaveBeenCalled();
  });

  it('honours the JWT_ADMIN_SECRET override on both sides', async () => {
    process.env.JWT_ADMIN_SECRET = 'dedicated-admin-secret-for-test';
    const token = await signAdminSession({ accountId: 'acct-1', tenantId: 'tenant-1', membershipTokenVersion: 0, accountTokenVersion: 0 });
    const nextSpy = vi.spyOn(NextResponse, 'next');
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(createRequest('/admin/orders', token));

    expect(nextSpy).toHaveBeenCalled();
    expect(redirectSpy).not.toHaveBeenCalled();
  });
});
