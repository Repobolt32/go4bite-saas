import { SignJWT, jwtVerify } from 'jose';
import { getRoleSecret, JWT_ISSUER, ROLE_AUDIENCE } from './jwtSecrets';
import { getTrackingBaseUrl } from './trackingToken';

export const RAPIDO_DROP_TTL_SECONDS = 1800;

export interface RapidoDropToken {
  token: string;
  expiresAt: string;
}

export interface RapidoDropOrder {
  order_status?: string | null;
  rider_id?: string | null;
  deleted_at?: string | null;
  rapido_booked_at?: string | null;
}

/** Eligible for a Rapido drop link: preparing/ready with no rider assigned. */
export function isRapidoDropEligible(order: RapidoDropOrder): boolean {
  if (order.deleted_at) return false;
  if (order.rider_id) return false;
  return order.order_status === 'preparing' || order.order_status === 'ready';
}

export async function signRapidoDropToken(
  orderId: string,
  restaurantId: string,
): Promise<RapidoDropToken> {
  if (!orderId || typeof orderId !== 'string' || !orderId.trim()) {
    throw new Error('orderId must be a non-empty string');
  }
  if (!restaurantId || typeof restaurantId !== 'string' || !restaurantId.trim()) {
    throw new Error('restaurantId must be a non-empty string');
  }

  const secret = getRoleSecret('rapido-drop');
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiresAtSeconds = nowSeconds + RAPIDO_DROP_TTL_SECONDS;

  const token = await new SignJWT({
    role: 'rapido-drop',
    scope: 'rapido-drop',
    order_id: orderId.trim(),
    restaurant_id: restaurantId.trim(),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(ROLE_AUDIENCE['rapido-drop'])
    .setIssuedAt(nowSeconds)
    .setExpirationTime(expiresAtSeconds)
    .sign(secret);

  return {
    token,
    expiresAt: new Date(expiresAtSeconds * 1000).toISOString(),
  };
}

export async function verifyRapidoDropToken(
  token: string,
): Promise<
  | { valid: true; orderId: string; restaurantId: string }
  | { valid: false; error: string }
> {
  if (!token || typeof token !== 'string') {
    return { valid: false, error: 'Token is required' };
  }

  try {
    const secret = getRoleSecret('rapido-drop');
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: ROLE_AUDIENCE['rapido-drop'],
    });

    if (
      payload.role !== 'rapido-drop' ||
      payload.scope !== 'rapido-drop' ||
      typeof payload.order_id !== 'string' ||
      !payload.order_id.trim() ||
      typeof payload.restaurant_id !== 'string' ||
      !payload.restaurant_id.trim()
    ) {
      return { valid: false, error: 'Invalid rapido drop token payload' };
    }

    return {
      valid: true,
      orderId: payload.order_id.trim(),
      restaurantId: payload.restaurant_id.trim(),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Invalid or expired rapido drop token',
    };
  }
}

export function getRapidoDropBaseUrl(): string | null {
  return getTrackingBaseUrl();
}
