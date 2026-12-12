import { cookies } from 'next/headers';
import { jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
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

export interface AdminSession {
  role: 'admin';
}

/**
 * P15: admin sessions carry a server-side epoch so password changes and
 * logout revoke every outstanding cookie. A missing table (pre-migration)
 * reads as version 0, matching tokens minted before the epoch existed.
 */
async function getAdminTokenVersion(): Promise<number> {
  try {
    const { data, error } = await supabaseAdmin
      .from('admin_session_state')
      .select('token_version')
      .eq('id', 'global')
      .single();
    if (error) return 0;
    return typeof data?.token_version === 'number' ? data.token_version : 0;
  } catch {
    return 0;
  }
}

export async function signAdminSession(tokenVersion?: number): Promise<string> {
  const version = tokenVersion ?? (await getAdminTokenVersion());
  return new SignJWT({ role: 'admin', token_version: version })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(ROLE_AUDIENCE.admin)
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(getRoleSecret('admin'));
}

export interface RiderSession {
  id: string;
  name: string;
  phone: string;
}

export async function verifyAdminSession(): Promise<{ success: boolean; error?: string; session?: AdminSession }> {
  const cookieStore = await cookies();
  const session = cookieStore.get('__Host-admin_session')?.value || cookieStore.get('admin_session')?.value;

  if (!session) {
    return { success: false, error: 'Unauthorized' };
  }

  try {
    const payload = await verifyRoleToken(session, 'admin');
    if (!payload) {
      return { success: false, error: 'Unauthorized' };
    }
    const currentVersion = await getAdminTokenVersion();
    const tokenVersion = typeof payload.token_version === 'number' ? payload.token_version : 0;
    if (tokenVersion !== currentVersion) {
      return { success: false, error: 'Unauthorized' };
    }
    return { success: true, session: { role: 'admin' } };
  } catch {
    return { success: false, error: 'Unauthorized' };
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


