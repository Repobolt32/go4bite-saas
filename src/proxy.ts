import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { jwtVerify } from 'jose';
import { JWT_ISSUER, ROLE_AUDIENCE, getJwtSecret, getRoleSecret } from '@/lib/jwtSecrets';

function assertSecretConfigured(): void {
  if (!process.env.JWT_ADMIN_SECRET && !process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured');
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

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 1. Only protect /admin routes
  if (pathname.startsWith('/admin')) {
    // Fast-path for E2E: skip auth entirely to remove flakiness in Playwright
    // runs. BUG-009: requires a DEDICATED allow env (E2E_ALLOWED) so one
    // misconfigured NODE_ENV can never expose the admin surface, and logs a
    // loud warning whenever active.
    // G-1: Defense-in-depth: Never allow E2E mode in production environment
    if (process.env.E2E_MODE === 'true' && process.env.NODE_ENV === 'production') {
      return new NextResponse('E2E not allowed in production', { status: 500 });
    }

    if (
      process.env.E2E_MODE === 'true' &&
      process.env.NODE_ENV !== 'production' &&
      process.env.E2E_ALLOWED === 'true'
    ) {
      console.warn('[E2E] admin auth bypass ACTIVE — dev/E2E environments only');
      return NextResponse.next();
    }

    // 2. Allow access to /admin/login
    if (pathname === '/admin/login') {
      return NextResponse.next();
    }

    // 3. Check for session cookie
    const session = request.cookies.get('__Host-admin_session')?.value || request.cookies.get('admin_session')?.value;

    if (!session) {
      return NextResponse.redirect(new URL('/admin/login', request.url));
    }

    // 4. Fail loud on a missing secret instead of masking it as a bad session.
    assertSecretConfigured();

    // 5. Verify the role-scoped signature AND the admin role claim.
    if (!(await isAdminToken(session))) {
      return NextResponse.redirect(new URL('/admin/login', request.url));
    }
    return NextResponse.next();
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - api (API routes)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     */
    '/admin/:path*',
  ],
};
