import { SignJWT, jwtVerify } from 'jose';
import { getRoleSecret, JWT_ISSUER, ROLE_AUDIENCE } from './jwtSecrets';
import { normalizeTenantSlug } from './tenantSlug';

export interface TrackingTokenPayload {
  role: 'tracking';
  order_id: string;
  scope: 'track';
  restaurant_id?: string;
  [key: string]: unknown;
}

export async function signTrackingToken(
  orderId: string,
  restaurantId?: string | null
): Promise<string> {
  if (!orderId || typeof orderId !== 'string') {
    throw new Error('orderId must be a non-empty string');
  }

  const secret = getRoleSecret('tracking');
  const claims: TrackingTokenPayload = {
    role: 'tracking',
    order_id: orderId,
    scope: 'track',
  };
  if (typeof restaurantId === 'string' && restaurantId.trim()) {
    claims.restaurant_id = restaurantId.trim();
  }

  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(ROLE_AUDIENCE.tracking)
    .setIssuedAt()
    .setExpirationTime('30d')
    .sign(secret);
}

export async function verifyTrackingToken(
  token: string
): Promise<
  | { valid: true; orderId: string; restaurantId?: string }
  | { valid: false; error: string }
> {
  if (!token || typeof token !== 'string') {
    return { valid: false, error: 'Token is required' };
  }

  try {
    const secret = getRoleSecret('tracking');
    const { payload } = await jwtVerify(token, secret, {
      issuer: JWT_ISSUER,
      audience: ROLE_AUDIENCE.tracking,
    });

    if (
      payload.role !== 'tracking' ||
      payload.scope !== 'track' ||
      typeof payload.order_id !== 'string' ||
      !payload.order_id
    ) {
      return { valid: false, error: 'Invalid tracking token payload' };
    }

    const restaurantId =
      typeof payload.restaurant_id === 'string' && payload.restaurant_id.trim()
        ? payload.restaurant_id.trim()
        : undefined;

    return { valid: true, orderId: payload.order_id, restaurantId };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Invalid or expired tracking token',
    };
  }
}

const VALID_HOST_RE = /^[a-z0-9.-]+(?::\d{1,5})?$/i;

/**
 * Derives `https://<host>` (or `http://localhost...` for local dev) strictly from
 * request host headers. Returns null if the host header is missing or malformed.
 */
export function getRequestBaseUrl(requestHeaders: {
  get(name: string): string | null;
}): string | null {
  const rawForwarded = requestHeaders.get('x-forwarded-host');
  const rawHost = rawForwarded?.split(',')[0]?.trim() || requestHeaders.get('host')?.trim() || '';
  if (!rawHost || !VALID_HOST_RE.test(rawHost)) {
    return null;
  }

  const hostOnly = rawHost.split(':')[0].toLowerCase();
  const isLocal = hostOnly === 'localhost' || hostOnly === '127.0.0.1';
  const rawProto = requestHeaders.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const proto = isLocal
    ? rawProto === 'https'
      ? 'https'
      : 'http'
    : 'https';

  return `${proto}://${rawHost}`;
}

export function getTrackingBaseUrl(): string | null {
  if (process.env.NEXT_PUBLIC_RESTO_APP_URL) {
    const url = process.env.NEXT_PUBLIC_RESTO_APP_URL.trim().replace(/\/+$/, '');
    if (url.startsWith('http://') || url.startsWith('https://')) {
      return url;
    }
  }

  const allowedOrigins = process.env.NEXT_PUBLIC_ALLOWED_ORIGINS;
  if (allowedOrigins) {
    const origins = allowedOrigins.split(',').map((s) => s.trim());
    const httpsOrigin = origins.find((s) => s.startsWith('https://'));
    if (httpsOrigin) {
      return httpsOrigin.replace(/\/+$/, '');
    }
  }

  if (process.env.NODE_ENV !== 'production') {
    return 'http://localhost:3000';
  }

  return null;
}

export interface BuildTrackingUrlOptions {
  baseUrl?: string | null;
  slug?: string | null;
  tenantId?: string | null;
}

export async function buildTrackingUrl(
  orderId: string,
  options?: BuildTrackingUrlOptions
): Promise<string | null> {
  const baseUrl = (options?.baseUrl ?? getTrackingBaseUrl())?.replace(/\/+$/, '') || null;
  if (!baseUrl) return null;

  const hasSlugArg = options !== undefined && options.slug !== undefined;
  const slug = hasSlugArg ? normalizeTenantSlug(options.slug) : null;
  if (hasSlugArg && !slug) {
    return null;
  }

  const token = await signTrackingToken(orderId, options?.tenantId);
  return slug ? `${baseUrl}/${slug}/t/${token}` : `${baseUrl}/t/${token}`;
}
