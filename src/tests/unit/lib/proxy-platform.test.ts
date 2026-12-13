// @vitest-environment node
/**
 * S4-06: the proxy keeps platform and tenant-admin cookies/keys disjoint.
 *
 * `/platform` is a reserved apex route (never a tenant). Reaching it requires
 * a platform session; reaching a tenant admin surface requires an admin
 * session. An admin token in the platform cookie and a platform token in the
 * admin cookie are both rejected.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SignJWT } from 'jose';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { proxy } from '@/proxy';
import { JWT_ISSUER, ROLE_AUDIENCE, getRoleSecret } from '@/lib/jwtSecrets';
import { TENANT_HEADER } from '@/lib/tenantSlug';

function createRequest(
  pathname: string,
  cookies: { platform?: string; admin?: string } = {}
) {
  const url = new URL(`http://localhost:3000${pathname}`);
  return {
    nextUrl: url,
    url: url.toString(),
    headers: new Headers(),
    cookies: {
      get: (name: string) => {
        if (name === '__Host-platform_session' && cookies.platform) {
          return { value: cookies.platform };
        }
        if (name === '__Host-admin_session' && cookies.admin) {
          return { value: cookies.admin };
        }
        return undefined;
      },
    },
  } as unknown as NextRequest;
}

async function signRoleToken(role: 'admin' | 'platform'): Promise<string> {
  return new SignJWT({
    role,
    sub: '11111111-1111-1111-1111-111111111111',
    tv: 0,
    restaurant_id: '22222222-2222-2222-2222-222222222222',
    atv: 0,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(ROLE_AUDIENCE[role])
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(getRoleSecret(role));
}

const originalEnv = { ...process.env };

beforeEach(() => {
  vi.restoreAllMocks();
  process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long';
  delete process.env.JWT_ADMIN_SECRET;
  delete process.env.JWT_PLATFORM_SECRET;
  delete process.env.E2E_MODE;
  delete process.env.E2E_ALLOWED;
});

afterEach(() => {
  process.env = { ...originalEnv };
});

describe('proxy platform surface', () => {
  it('redirects an unauthenticated /platform request to /platform/login', async () => {
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(createRequest('/platform'));

    const target = redirectSpy.mock.calls[0][0] as URL;
    expect(target.pathname).toBe('/platform/login');
  });

  it('passes /platform/login through without a tenant rewrite', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    const nextSpy = vi.spyOn(NextResponse, 'next');

    await proxy(createRequest('/platform/login'));

    expect(rewriteSpy).not.toHaveBeenCalled();
    expect(nextSpy).toHaveBeenCalled();
  });

  it('serves /platform to a valid platform session as an apex route (no tenant header/rewrite)', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    const nextSpy = vi.spyOn(NextResponse, 'next');

    await proxy(createRequest('/platform', { platform: await signRoleToken('platform') }));

    expect(rewriteSpy).not.toHaveBeenCalled();
    const call = nextSpy.mock.calls[0][0] as { request: { headers: Headers } };
    expect(call.request.headers.get(TENANT_HEADER)).toBeNull();
  });

  it('rejects an admin token presented as the platform session', async () => {
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(createRequest('/platform', { admin: await signRoleToken('admin') }));
    await proxy(
      createRequest('/platform', { platform: await signRoleToken('admin') })
    );

    expect(redirectSpy).toHaveBeenCalledTimes(2);
    for (const call of redirectSpy.mock.calls) {
      expect((call[0] as URL).pathname).toBe('/platform/login');
    }
  });

  it('rejects a platform token presented as the tenant admin session', async () => {
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(
      createRequest('/spice-garden/admin/orders', {
        admin: await signRoleToken('platform'),
        platform: await signRoleToken('platform'),
      })
    );

    const target = redirectSpy.mock.calls[0][0] as URL;
    expect(target.pathname).toBe('/spice-garden/admin/login');
  });

  it('still rewrites a valid admin session on the tenant admin surface', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');

    await proxy(
      createRequest('/spice-garden/admin/orders', { admin: await signRoleToken('admin') })
    );

    expect(redirectSpy).not.toHaveBeenCalled();
    const call = rewriteSpy.mock.calls[0] as [URL, { request: { headers: Headers } }];
    expect(call[0].pathname).toBe('/admin/orders');
    expect(call[1].request.headers.get(TENANT_HEADER)).toBe('spice-garden');
  });
});
