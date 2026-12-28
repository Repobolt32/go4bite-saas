import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('jose', () => ({ jwtVerify: vi.fn() }));

import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { proxy } from '@/proxy';
import { RESERVED_SLUGS, TENANT_HEADER, normalizeTenantSlug } from '@/lib/tenantSlug';

function createRequest(
  pathname: string,
  options: { cookie?: string; headers?: Record<string, string> } = {}
) {
  const url = new URL(`http://localhost:3000${pathname}`);
  return {
    nextUrl: url,
    url: url.toString(),
    headers: new Headers(options.headers),
    cookies: {
      get: (name: string) =>
        name === '__Host-admin_session' && options.cookie ? { value: options.cookie } : undefined,
    },
  } as unknown as NextRequest;
}

type RewriteCall = [URL, { request: { headers: Headers } }];

describe('proxy tenant resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.E2E_MODE;
    delete process.env.E2E_ALLOWED;
  });

  it('rewrites /<slug> to / and stamps the tenant header', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    await proxy(createRequest('/resto-a'));
    const call = rewriteSpy.mock.calls[0] as RewriteCall;
    expect(call[0].pathname).toBe('/');
    expect(call[1].request.headers.get(TENANT_HEADER)).toBe('resto-a');
  });

  it('rewrites /<slug>/checkout and preserves the query string', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    await proxy(createRequest('/resto-a/checkout?x=1'));
    const call = rewriteSpy.mock.calls[0] as RewriteCall;
    expect(call[0].pathname).toBe('/checkout');
    expect(call[0].search).toBe('?x=1');
    expect(call[1].request.headers.get(TENANT_HEADER)).toBe('resto-a');
  });

  it('drops forged tenant headers', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    await proxy(
      createRequest('/resto-a', {
        headers: { 'x-go4bite-tenant': 'evil', 'x-restaurant-id': 'evil' },
      })
    );
    const call = rewriteSpy.mock.calls[0] as RewriteCall;
    expect(call[1].request.headers.get(TENANT_HEADER)).toBe('resto-a');
    expect(call[1].request.headers.get('x-restaurant-id')).toBeNull();
  });

  it('treats reserved first segments as app routes', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    const nextSpy = vi.spyOn(NextResponse, 'next');
    await proxy(createRequest('/checkout'));
    expect(rewriteSpy).not.toHaveBeenCalled();
    expect(nextSpy).toHaveBeenCalled();
  });

  it('treats the /t short-link route as an app route, not a tenant slug', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    const nextSpy = vi.spyOn(NextResponse, 'next');
    await proxy(createRequest('/t/abc123'));
    expect(rewriteSpy).not.toHaveBeenCalled();
    expect(nextSpy).toHaveBeenCalled();
  });

  it('reserves the drop slug and sets noindex, no-store, and no-referrer headers on /drop routes', async () => {
    expect(RESERVED_SLUGS.has('drop')).toBe(true);
    expect(normalizeTenantSlug('drop')).toBeNull();

    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    const nextSpy = vi.spyOn(NextResponse, 'next');

    for (const path of ['/drop', '/drop/abc123']) {
      const response = await proxy(createRequest(path));
      expect(rewriteSpy).not.toHaveBeenCalled();
      expect(nextSpy).toHaveBeenCalled();
      expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    }

    const slugDropResponse = await proxy(createRequest('/resto-a/drop/abc123'));
    expect(slugDropResponse.status).toBe(404);
    expect(rewriteSpy).not.toHaveBeenCalled();
    expect(slugDropResponse.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(slugDropResponse.headers.get('Cache-Control')).toBe('no-store');
    expect(slugDropResponse.headers.get('Referrer-Policy')).toBe('no-referrer');
  });

  it('redirects /<slug>/admin/* to the slug login page', async () => {
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');
    await proxy(createRequest('/resto-a/admin/orders'));
    const target = redirectSpy.mock.calls[0][0] as URL;
    expect(target.pathname).toBe('/resto-a/admin/login');
  });

  it('rewrites /<slug>/admin/login without auth', async () => {
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    await proxy(createRequest('/resto-a/admin/login'));
    const call = rewriteSpy.mock.calls[0] as RewriteCall;
    expect(call[0].pathname).toBe('/admin/login');
  });

  it('skips auth but still rewrites the slug on the E2E bypass', async () => {
    process.env.E2E_MODE = 'true';
    process.env.E2E_ALLOWED = 'true';
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    const redirectSpy = vi.spyOn(NextResponse, 'redirect');
    await proxy(createRequest('/resto-a/admin/orders'));
    expect(redirectSpy).not.toHaveBeenCalled();
    const call = rewriteSpy.mock.calls[0] as RewriteCall;
    expect(call[0].pathname).toBe('/admin/orders');
    expect(call[1].request.headers.get(TENANT_HEADER)).toBe('resto-a');
  });

  it('passes apex admin paths through on the E2E bypass', async () => {
    process.env.E2E_MODE = 'true';
    process.env.E2E_ALLOWED = 'true';
    const rewriteSpy = vi.spyOn(NextResponse, 'rewrite');
    const nextSpy = vi.spyOn(NextResponse, 'next');
    await proxy(createRequest('/admin/orders'));
    expect(rewriteSpy).not.toHaveBeenCalled();
    expect(nextSpy).toHaveBeenCalled();
  });
});
