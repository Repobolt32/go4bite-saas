import { cookies } from 'next/headers';
import { jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { requireTenant, TenantResolutionError } from '@/lib/tenant';
import { JWT_ISSUER, ROLE_AUDIENCE, getJwtSecret, getRoleSecret, type SessionRole } from '@/lib/jwtSecrets';

/**
 * Verify a token against its role key + issuer/audience. Tokens minted before
 * the scoping change (no iss/aud, raw JWT_SECRET) are honoured only outside
 * production, so existing dev/e2e fixtures keep working while production
 * forces a one-time re-login.
 */
async function verifyRoleToken(token: string, role: SessionRole): Promise<JWTPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getRoleSecret(role), {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: ROLE_AUDIENCE[role],
    });
    return payload.role === role ? payload : null;
  } catch {
    if (process.env.NODE_ENV === 'production') return null;
    try {
      const { payload } = await jwtVerify(token, getJwtSecret(), { algorithms: ['HS256'] });
      if (payload.iss || payload.aud) return null;
      return payload.role === role ? payload : null;
    } catch {
      return null;
    }
  }
}

/**
 * S4-02: an admin session is bound to one account AND one restaurant.
 *
 * The token carries the account id (`sub`), the restaurant id (`restaurant_id`),
 * the membership epoch (`tv`), and the account epoch (`atv`). Every request
 * re-reads the live account/membership status and both epochs, so disabling a
 * staff member, suspending a restaurant, a logout at one restaurant, or a
 * password change revokes the affected sessions immediately.
 */
export interface AdminSession {
  role: 'admin';
  accountId: string;
  tenantId: string;
  memberRole: 'owner' | 'staff';
}

export interface AdminSessionClaims {
  accountId: string;
  tenantId: string;
  membershipTokenVersion: number;
  accountTokenVersion: number;
}

export async function signAdminSession(claims: AdminSessionClaims): Promise<string> {
  return new SignJWT({
    role: 'admin',
    sub: claims.accountId,
    restaurant_id: claims.tenantId,
    tv: claims.membershipTokenVersion,
    atv: claims.accountTokenVersion,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(ROLE_AUDIENCE.admin)
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(getRoleSecret('admin'));
}

const UNAUTHORIZED = { success: false as const, error: 'Unauthorized' };
const UNAVAILABLE = { success: false as const, error: 'Service Unavailable', unavailable: true };

export interface RiderSession {
  id: string;
  name: string;
  phone: string;
}

export async function verifyAdminSession(): Promise<{
  success: boolean;
  error?: string;
  session?: AdminSession;
  unavailable?: boolean;
}> {
  const cookieStore = await cookies();
  // The legacy `admin_session` cookie is never read: the SaaS admin surface
  // only honours the account-bound __Host- session.
  const session = cookieStore.get('__Host-admin_session')?.value;

  if (!session) {
    return UNAUTHORIZED;
  }

  try {
    const payload = await verifyRoleToken(session, 'admin');
    if (!payload) {
      return UNAUTHORIZED;
    }

    // Tokens minted before S4-02 carry only role/token_version and are refused.
    const accountId = typeof payload.sub === 'string' ? payload.sub : null;
    const tokenTenantId = typeof payload.restaurant_id === 'string' ? payload.restaurant_id : null;
    const membershipEpoch = typeof payload.tv === 'number' ? payload.tv : null;
    const accountEpoch = typeof payload.atv === 'number' ? payload.atv : null;
    if (!accountId || !tokenTenantId || membershipEpoch === null || accountEpoch === null) {
      return UNAUTHORIZED;
    }

    // Tenant identity comes only from the proxy-set path header. Apex/unknown/
    // suspended requests fail closed: there is no deployment-tenant bridge in
    // the SaaS auth path.
    let tenant;
    try {
      tenant = await requireTenant();
    } catch (err) {
      if (err instanceof TenantResolutionError) return UNAUTHORIZED;
      throw err;
    }

    // A cookie minted at restaurant A can never act on restaurant B.
    if (tenant.id !== tokenTenantId) {
      return UNAUTHORIZED;
    }

    const { data: accountData, error: accountError } = await supabaseAdmin
      .from('accounts')
      .select('status, token_version')
      .eq('id', accountId)
      .maybeSingle();
    const account = accountData as { status: string; token_version: number } | null;

    if (accountError) {
      return UNAVAILABLE;
    }
    if (
      !account ||
      account.status !== 'active' ||
      (account.token_version ?? 0) !== accountEpoch
    ) {
      return UNAUTHORIZED;
    }

    const { data: memberData, error: memberError } = await tenantDb(tenant.id)
      .select('restaurant_members', 'role, status, token_version')
      .eq('account_id', accountId)
      .maybeSingle();
    const member = memberData as {
      role: string;
      status: string;
      token_version: number;
    } | null;

    if (memberError) {
      return UNAVAILABLE;
    }
    if (
      !member ||
      member.status !== 'active' ||
      (member.token_version ?? 0) !== membershipEpoch
    ) {
      return UNAUTHORIZED;
    }

    return {
      success: true,
      session: {
        role: 'admin',
        accountId,
        tenantId: tenant.id,
        memberRole: member.role === 'staff' ? 'staff' : 'owner',
      },
    };
  } catch {
    return UNAUTHORIZED;
  }
}

export async function getAdminSession(): Promise<AdminSession | null> {
  const result = await verifyAdminSession();
  return result.success ? result.session! : null;
}

export async function verifyRiderSession(): Promise<{ success: boolean; error?: string; session?: RiderSession; unavailable?: boolean }> {
  const cookieStore = await cookies();
  const session = cookieStore.get('rider_session')?.value;

  if (!session) {
    return { success: false, error: 'Unauthorized' };
  }

  // HUNT-H05: delegate to verifyRiderToken to check token_version and is_active in DB
  return verifyRiderToken(session);
}

/** Verify a rider JWT token directly (no cookie read). Use this for token-based auth. */
export async function verifyRiderToken(token: string): Promise<{ success: boolean; error?: string; session?: RiderSession; unavailable?: boolean }> {
  if (!token) {
    return { success: false, error: 'Unauthorized' };
  }

  try {
    const payload = await verifyRoleToken(token, 'rider');

    if (!payload) {
      return { success: false, error: 'Unauthorized' };
    }

    // BUG-011: session revocation — every verify checks the rider's token_version
    // epoch and is_active, so password reset / deactivation / logout invalidate
    // outstanding JWTs immediately (no 7-day residual validity).
    const { data: rider, error } = await supabaseAdmin
      .from('riders')
      .select('token_version, is_active')
      .eq('id', payload.id as string)
      .single();

    if (error) {
      // PGRST116 = no row returned by .single() → genuinely invalid token.
      // Any other read failure is transient: distinguishing it from an
      // invalid token keeps DB blips from tripping the dashboard logout streak.
      if ((error as { code?: string }).code !== 'PGRST116') {
        return { success: false, error: 'Service Unavailable', unavailable: true };
      }
      return { success: false, error: 'Unauthorized' };
    }
    if (!rider) return { success: false, error: 'Unauthorized' };
    if (rider.is_active === false) return { success: false, error: 'Unauthorized' };
    if ((rider.token_version ?? 0) !== ((payload.token_version as number | undefined) ?? 0)) {
      return { success: false, error: 'Unauthorized' };
    }

    return {
      success: true,
      session: {
        id: payload.id as string,
        name: payload.name as string,
        phone: payload.phone as string,
      },
    };
  } catch {
    return { success: false, error: 'Unauthorized' };
  }
}

export async function signRiderSession(payload: RiderSession, tokenVersion = 0): Promise<string> {
  const token = await new SignJWT({ ...payload, role: 'rider', token_version: tokenVersion })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(ROLE_AUDIENCE.rider)
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(getRoleSecret('rider'));
  return token;
}

/**
 * Re-sign a valid rider token for another 7 days.
 * Returns null if the current token is invalid/expired (force re-login).
 */
export async function refreshRiderToken(token: string): Promise<string | null> {
  if (!token) return null;
  try {
    const payload = await verifyRoleToken(token, 'rider');
    if (!payload) return null;
    return signRiderSession(
      {
        id: payload.id as string,
        name: payload.name as string,
        phone: payload.phone as string,
      },
      (payload.token_version as number | undefined) ?? 0
    );
  } catch {
    return null;
  }
}

export interface CustomerSession {
  phone: string;
  orderIds: string[];
  /**
   * VC-2.5: true only when this session was issued for a phone whose
   * ownership was actually proven (or a pre-existing proven session was
   * carried forward). Unverified sessions are guest capabilities scoped to
   * their orderIds; `phone` is empty because the claim was never proven.
   */
  phoneVerified: boolean;
}

export async function verifyCustomerSession(): Promise<{ success: boolean; error?: string; session?: CustomerSession }> {
  const cookieStore = await cookies();
  const session = cookieStore.get('customer_session')?.value;

  if (!session) {
    return { success: false, error: 'Unauthorized' };
  }

  try {
    const payload = await verifyRoleToken(session, 'customer');
    if (!payload) {
      return { success: false, error: 'Unauthorized' };
    }
    const orderIds = Array.isArray(payload.orderIds) ? (payload.orderIds as string[]) : [];
    return {
      success: true,
      session: {
        phone: typeof payload.phone === 'string' ? payload.phone : '',
        orderIds,
        // Sessions minted before VC-2.5 have no proof claim; never trust them
        // as phone-verified.
        phoneVerified: payload.phone_verified === true,
      },
    };
  } catch {
    return { success: false, error: 'Unauthorized' };
  }
}

const DEFAULT_CUSTOMER_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

export async function signCustomerSession(
  phone: string,
  orderIds: string[],
  phoneVerified = false,
  ttlSeconds: number = DEFAULT_CUSTOMER_SESSION_TTL_SECONDS
): Promise<string> {
  // jose treats a numeric expiration as an absolute UNIX timestamp, not a
  // relative duration. Convert the bounded TTL explicitly so recovery can mint
  // a 30-minute session while checkout keeps the seven-day default.
  const boundedTtl = Number.isFinite(ttlSeconds)
    ? Math.max(1, Math.floor(ttlSeconds))
    : DEFAULT_CUSTOMER_SESSION_TTL_SECONDS;
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ phone, orderIds, role: 'customer', phone_verified: phoneVerified })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(ROLE_AUDIENCE.customer)
    .setIssuedAt(now)
    .setExpirationTime(now + boundedTtl)
    .sign(getRoleSecret('customer'));
  return token;
}


