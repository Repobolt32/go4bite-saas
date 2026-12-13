import { cookies } from 'next/headers';
import { jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { getTenantSlugFromHeaders, requireTenant, TenantResolutionError } from '@/lib/tenant';
import {
  JWT_ISSUER,
  PLATFORM_SESSION_COOKIE,
  ROLE_AUDIENCE,
  getJwtSecret,
  getRoleSecret,
  type SessionRole,
} from '@/lib/jwtSecrets';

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

/**
 * S4-04: a rider session is bound to the restaurant it was minted at and to the
 * rider's membership epoch at that restaurant. `tenantId` / `membershipEpoch`
 * are null on a pre-membership identity token (login before joining) and on
 * legacy tokens minted before the tenant-bound cutover.
 */
export interface RiderSession {
  id: string;
  name: string;
  phone: string;
  tenantId?: string | null;
  membershipEpoch?: number | null;
  /** The global rider identity epoch (riders.token_version). */
  tokenVersion?: number;
}

/** The active membership a strict rider action is authorised against. */
export interface RiderMembershipSummary {
  id: string;
  restaurantId: string;
  epoch: number;
}

export type RiderMembershipResult =
  | {
      success: true;
      session: RiderSession;
      tenantId: string;
      membership: RiderMembershipSummary;
    }
  | { success: false; error: string; unavailable?: boolean };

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

/**
 * S4-06: platform operator identity.
 *
 * Platform authority is deliberately disjoint from tenant admin authority:
 * different audience (`go4bite:platform`), different signing key
 * (`JWT_PLATFORM_SECRET` / HKDF), different cookie (`__Host-platform_session`),
 * and a separate revocation epoch (`platform_admins.token_version`). A token
 * minted for one role can therefore never verify for the other.
 */
export interface PlatformSession {
  role: 'platform';
  accountId: string;
  tokenVersion: number;
}

export async function signPlatformSession(claims: {
  accountId: string;
  tokenVersion: number;
}): Promise<string> {
  return new SignJWT({
    role: 'platform',
    sub: claims.accountId,
    tv: claims.tokenVersion,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(ROLE_AUDIENCE.platform)
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(getRoleSecret('platform'));
}

export async function verifyPlatformSession(): Promise<{
  success: boolean;
  error?: string;
  session?: PlatformSession;
  unavailable?: boolean;
}> {
  const cookieStore = await cookies();
  const token = cookieStore.get(PLATFORM_SESSION_COOKIE)?.value;
  if (!token) {
    return UNAUTHORIZED;
  }

  try {
    // The platform audience/key means an admin (or rider/customer) token never
    // verifies here, even if it were copied into the platform cookie.
    const payload = await verifyRoleToken(token, 'platform');
    if (!payload) {
      return UNAUTHORIZED;
    }

    const accountId = typeof payload.sub === 'string' ? payload.sub : null;
    const tokenVersion = typeof payload.tv === 'number' ? payload.tv : null;
    if (!accountId || tokenVersion === null) {
      return UNAUTHORIZED;
    }

    // Disabling the account revokes platform access even if the admin row
    // survives. Read failures are transient, not an auth decision.
    const { data: accountData, error: accountError } = await supabaseAdmin
      .from('accounts')
      .select('status')
      .eq('id', accountId)
      .maybeSingle();
    if (accountError) {
      return UNAVAILABLE;
    }
    const account = accountData as { status: string } | null;
    if (!account || account.status !== 'active') {
      return UNAUTHORIZED;
    }

    const { data: adminData, error: adminError } = await supabaseAdmin
      .from('platform_admins')
      .select('token_version')
      .eq('account_id', accountId)
      .maybeSingle();
    if (adminError) {
      return UNAVAILABLE;
    }
    const admin = adminData as { token_version: number } | null;
    if (!admin || (admin.token_version ?? 0) !== tokenVersion) {
      return UNAUTHORIZED;
    }

    return {
      success: true,
      session: { role: 'platform', accountId, tokenVersion },
    };
  } catch {
    return UNAUTHORIZED;
  }
}

export async function getPlatformSession(): Promise<PlatformSession | null> {
  const result = await verifyPlatformSession();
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

    // S4-04: the restaurant claim and membership epoch are parsed here but are
    // not required for identity-only reads (the dashboard and join flow). The
    // strict `requireRiderMembership()` gate below is what delivery, location,
    // and settlement actions use.
    return {
      success: true,
      session: {
        id: payload.id as string,
        name: payload.name as string,
        phone: payload.phone as string,
        tenantId: typeof payload.restaurant_id === 'string' ? payload.restaurant_id : null,
        membershipEpoch:
          typeof payload.mtv === 'number' ? (payload.mtv as number) : null,
        tokenVersion: (payload.token_version as number | undefined) ?? 0,
      },
    };
  } catch {
    return { success: false, error: 'Unauthorized' };
  }
}

/**
 * S4-04: the strict seam for delivery, location, and settlement actions. A
 * rider token only authorises those actions when it is bound to the request
 * tenant and its membership epoch still matches an active membership.
 *
 * A request with no slug (the apex rider location route, or the universal app)
 * uses the token's restaurant claim as the tenant source, per decision 6. A
 * slug-routed request must match the claim exactly.
 */
export async function requireRiderMembership(token: string): Promise<RiderMembershipResult> {
  const verified = await verifyRiderToken(token);
  if (!verified.success || !verified.session) {
    return { success: false, error: verified.error ?? 'Unauthorized', unavailable: verified.unavailable };
  }
  return requireRiderMembershipForSession(verified.session);
}

/** Cookie-backed variant for rider reads that do not carry a Bearer token. */
export async function requireRiderMembershipFromCookie(): Promise<RiderMembershipResult> {
  const cookieStore = await cookies();
  const token = cookieStore.get('rider_session')?.value;
  if (!token) return { success: false, error: 'Unauthorized' };
  return requireRiderMembership(token);
}

async function requireRiderMembershipForSession(
  session: RiderSession
): Promise<RiderMembershipResult> {
  const tenantId = session.tenantId;
  const epoch = session.membershipEpoch;
  if (!tenantId || typeof epoch !== 'number') {
    // A pre-membership identity token may redeem a join code but never act.
    return { success: false, error: 'Unauthorized' };
  }

  try {
    const requestSlug = await getTenantSlugFromHeaders();
    if (requestSlug) {
      const requestTenant = await requireTenant();
      if (requestTenant.id !== tenantId) {
        return { success: false, error: 'Unauthorized' };
      }
    }
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return { success: false, error: 'Unauthorized' };
    }
    return { success: false, error: 'Service Unavailable', unavailable: true };
  }

  // The membership row is tenant-owned, so the read goes through the gatekeeper.
  const { data, error } = await tenantDb(tenantId)
    .select('rider_memberships', 'id, restaurant_id, status, membership_epoch')
    .eq('rider_id', session.id)
    .maybeSingle();

  if (error) {
    return { success: false, error: 'Service Unavailable', unavailable: true };
  }

  const row = data as
    | { id?: unknown; restaurant_id?: unknown; status?: unknown; membership_epoch?: unknown }
    | null;

  if (
    !row ||
    row.status !== 'active' ||
    typeof row.id !== 'string' ||
    typeof row.restaurant_id !== 'string' ||
    typeof row.membership_epoch !== 'number' ||
    row.membership_epoch !== epoch
  ) {
    return { success: false, error: 'Unauthorized' };
  }

  return {
    success: true,
    session,
    tenantId,
    membership: {
      id: row.id,
      restaurantId: row.restaurant_id,
      epoch: row.membership_epoch,
    },
  };
}

/**
 * Re-mint an already-verified rider token with the tenant/membership claims
 * returned by join-code redemption or disconnect. Used by the membership
 * actions so the client never keeps a stale `mtv`.
 */
export async function reissueRiderSession(
  session: RiderSession,
  tenantId: string | null,
  membershipEpoch: number | null
): Promise<string> {
  return signRiderSession(
    {
      id: session.id,
      name: session.name,
      phone: session.phone,
      tenantId,
      membershipEpoch,
    },
    session.tokenVersion ?? 0
  );
}

export async function signRiderSession(payload: RiderSession, tokenVersion = 0): Promise<string> {
  const token = await new SignJWT({
    id: payload.id,
    name: payload.name,
    phone: payload.phone,
    role: 'rider',
    token_version: tokenVersion,
    // S4-04: tenant and membership-epoch claims. They are null only on a
    // pre-membership identity token.
    restaurant_id: payload.tenantId ?? null,
    mtv: payload.membershipEpoch ?? null,
  })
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
        // S4-04: a refresh must not downgrade a tenant-bound token.
        tenantId: typeof payload.restaurant_id === 'string' ? payload.restaurant_id : null,
        membershipEpoch: typeof payload.mtv === 'number' ? (payload.mtv as number) : null,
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
  /**
   * S4-05: the restaurant this order capability was minted at. A slug-routed
   * verification requires it to equal the path tenant; null/absent on legacy
   * apex sessions minted before the tenant claim existed.
   */
  tenantId?: string | null;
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
    const tenantId =
      typeof payload.restaurant_id === 'string' && payload.restaurant_id.trim()
        ? payload.restaurant_id
        : null;

    // S4-05: a customer order capability is bound to the restaurant where it
    // was minted. On a slug-routed request the token tenant must equal the path
    // tenant; a missing or different claim fails closed. An apex request has no
    // path tenant (legacy single-restaurant bridge) and keeps its old behaviour.
    let requestSlug: string | null = null;
    try {
      requestSlug = await getTenantSlugFromHeaders();
    } catch {
      // No Next.js request scope: treat as apex, like getRequestTenant().
      requestSlug = null;
    }
    if (requestSlug) {
      let pathTenantId: string;
      try {
        pathTenantId = (await requireTenant()).id;
      } catch {
        return { success: false, error: 'Unauthorized' };
      }
      if (!tenantId || tenantId !== pathTenantId) {
        return { success: false, error: 'Unauthorized' };
      }
    }

    return {
      success: true,
      session: {
        phone: typeof payload.phone === 'string' ? payload.phone : '',
        orderIds,
        // Sessions minted before VC-2.5 have no proof claim; never trust them
        // as phone-verified.
        phoneVerified: payload.phone_verified === true,
        tenantId,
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
  ttlSeconds: number = DEFAULT_CUSTOMER_SESSION_TTL_SECONDS,
  tenantId: string | null = null
): Promise<string> {
  // jose treats a numeric expiration as an absolute UNIX timestamp, not a
  // relative duration. Convert the bounded TTL explicitly so recovery can mint
  // a 30-minute session while checkout keeps the seven-day default.
  const boundedTtl = Number.isFinite(ttlSeconds)
    ? Math.max(1, Math.floor(ttlSeconds))
    : DEFAULT_CUSTOMER_SESSION_TTL_SECONDS;
  const now = Math.floor(Date.now() / 1000);
  const claims: JWTPayload = { phone, orderIds, role: 'customer', phone_verified: phoneVerified };
  // S4-05: bind the order capability to the restaurant it was minted at. Only
  // omitted when the caller has no tenant (legacy apex bridge, tests).
  if (typeof tenantId === 'string' && tenantId.trim()) {
    claims.restaurant_id = tenantId;
  }
  const token = await new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(ROLE_AUDIENCE.customer)
    .setIssuedAt(now)
    .setExpirationTime(now + boundedTtl)
    .sign(getRoleSecret('customer'));
  return token;
}


