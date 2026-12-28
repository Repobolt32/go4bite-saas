import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { jwtVerify } from 'jose';
import {
  JWT_ISSUER,
  PLATFORM_SESSION_COOKIE,
  ROLE_AUDIENCE,
  getJwtSecret,
  getRoleSecret,
} from '@/lib/jwtSecrets';
import { FORGED_TENANT_HEADERS, TENANT_HEADER, normalizeTenantSlug } from '@/lib/tenantSlug';

function assertSecretConfigured(): void {
  if (!process.env.JWT_ADMIN_SECRET && !process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured');
  }
}

function assertPlatformSecretConfigured(): void {
  if (!process.env.JWT_PLATFORM_SECRET && !process.env.JWT_SECRET) {
    throw new Error('JWT_PLATFORM_SECRET is not configured');
  }
}

/**
 * VC-2.2: sessions are signed with a per-role key (JWT_ADMIN_SECRET or an
 * HKDF derivation of JWT_SECRET), so verification must use the same key and
 * the admin issuer/audience. Verifying with the raw JWT_SECRET rejected every
 * real login and bounced the browser back to /admin/login forever.
 */
async function isAdminToken(token: string): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(token, getRoleSecret('admin'), {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: ROLE_AUDIENCE.admin,
    });
    return payload.role === 'admin';
  } catch {
    // Tokens minted before the role-scoped keys (raw JWT_SECRET, no iss/aud)
    // are honoured only outside production, mirroring verifyRoleToken().
    if (process.env.NODE_ENV === 'production') return false;
    try {
      const { payload } = await jwtVerify(token, getJwtSecret(), { algorithms: ['HS256'] });
      if (payload.iss || payload.aud) return false;
      return payload.role === 'admin';
    } catch {
      return false;
    }
  }
}

/**
 * S4-06: the platform surface is verified with its own key and audience. A
 * tenant admin token copied into the platform cookie can never satisfy this.
 */
async function isPlatformToken(token: string): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(token, getRoleSecret('platform'), {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: ROLE_AUDIENCE.platform,
    });
    return payload.role === 'platform';
  } catch {
    if (process.env.NODE_ENV === 'production') return false;
    try {
      const { payload } = await jwtVerify(token, getJwtSecret(), { algorithms: ['HS256'] });
      if (payload.iss || payload.aud) return false;
      return payload.role === 'platform';
    } catch {
      return false;
    }
  }
}

function resolveTenantFromPath(pathname: string): { slug: string | null; effectivePath: string } {
  const segments = pathname.split('/').filter(Boolean);
  const slug = normalizeTenantSlug(segments[0]);
  if (!slug) {
    return { slug: null, effectivePath: pathname };
  }
  const rest = segments.slice(1).join('/');
  return { slug, effectivePath: rest ? `/${rest}` : '/' };
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 0. Never trust inbound tenant headers: only this proxy may set them.
  const requestHeaders = new Headers(request.headers);
  for (const name of FORGED_TENANT_HEADERS) {
    requestHeaders.delete(name);
  }

  const { slug, effectivePath } = resolveTenantFromPath(pathname);
  if (slug) {
    requestHeaders.set(TENANT_HEADER, slug);
  }

  const passThrough = () => NextResponse.next({ request: { headers: requestHeaders } });

  // 1a. Rapido Drop links are apex-only, token-bound, and must never be
  // indexed, cached, or leak referrers.
  if (slug !== null && (effectivePath === '/drop' || effectivePath.startsWith('/drop/'))) {
    const response = new NextResponse('Not found', { status: 404 });
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  }
  if (pathname === '/drop' || pathname.startsWith('/drop/')) {
    const response = passThrough();
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  }

  // 1. Protect the reserved /platform surface. Because `platform` is a
  // reserved slug it never resolves as a tenant, so this path is served by the
  // apex platform pages. Only the platform cookie + platform key are honoured.
  if (pathname === '/platform' || pathname.startsWith('/platform/')) {
    if (pathname !== '/platform/login') {
      const session = request.cookies.get(PLATFORM_SESSION_COOKIE)?.value;
      if (!session) {
        return NextResponse.redirect(new URL('/platform/login', request.url));
      }
      assertPlatformSecretConfigured();
      if (!(await isPlatformToken(session))) {
        return NextResponse.redirect(new URL('/platform/login', request.url));
      }
    }
    return passThrough();
  }

  // 2. Only protect the (rewritten) /admin surface
  if (effectivePath.startsWith('/admin')) {
    // Fast-path for E2E: skip auth entirely to remove flakiness in Playwright
    // runs. BUG-009: requires a DEDICATED allow env (E2E_ALLOWED) so one
    // misconfigured NODE_ENV can never expose the admin surface, and logs a
    // loud warning whenever active.
    // G-1: Defense-in-depth: Never allow E2E mode in production environment
    if (process.env.E2E_MODE === 'true' && process.env.NODE_ENV === 'production') {
      return new NextResponse('E2E not allowed in production', { status: 500 });
    }

    // The bypass must skip ONLY the auth checks: slug-prefixed admin URLs still
    // need the rewrite at the bottom, or /<slug>/admin/* 404s under E2E.
    const e2eBypass =
      process.env.E2E_MODE === 'true' &&
      process.env.NODE_ENV !== 'production' &&
      process.env.E2E_ALLOWED === 'true';

    if (e2eBypass) {
      console.warn('[E2E] admin auth bypass ACTIVE — dev/E2E environments only');
    } else if (effectivePath !== '/admin/login') {
      // 2. Login page skips auth but still needs the slug rewrite below.
      const loginPath = slug ? `/${slug}/admin/login` : '/admin/login';

      // 3. Check for the account-bound session cookie. The legacy
      // `admin_session` cookie is retired and never accepted.
      const session = request.cookies.get('__Host-admin_session')?.value;

      if (!session) {
        return NextResponse.redirect(new URL(loginPath, request.url));
      }

      // 4. Fail loud on a missing secret instead of masking it as a bad session.
      assertSecretConfigured();

      // 5. Verify the role-scoped signature AND the admin role claim.
      if (!(await isAdminToken(session))) {
        return NextResponse.redirect(new URL(loginPath, request.url));
      }
    }
  }

  // 6. Strip the tenant segment via rewrite; apex paths pass through untouched.
  if (slug) {
    const url = new URL(request.url);
    url.pathname = effectivePath;
    return NextResponse.rewrite(url, { request: { headers: requestHeaders } });
  }

  return passThrough();
}

export const config = {
  matcher: [
    /*
     * Match every route except Next assets and the static favicon. Reserved
     * first segments (admin, checkout, api, rider, ...) fall through in the
     * handler, so this is backward compatible with apex URLs until P6.
     */
    '/((?!_next/static|_next/image|favicon.ico|assets/).*)',
  ],
};
