import { SignJWT, jwtVerify } from 'jose';
import { JWT_ISSUER, getRoleSecret } from '@/lib/jwtSecrets';

export const TOTP_CHALLENGE_AUDIENCE = 'go4bite:admin-totp';

export async function signTotpChallenge(restaurantId: string): Promise<string> {
  if (!restaurantId) {
    throw new Error('restaurantId is required for TOTP challenge');
  }
  return new SignJWT({ role: 'admin', stage: 'totp', pv: true, restaurant_id: restaurantId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(TOTP_CHALLENGE_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(getRoleSecret('admin'));
}

export async function verifyTotpChallenge(
  token: string
): Promise<{ valid: boolean; restaurantId?: string; error?: string }> {
  if (!token || typeof token !== 'string') {
    return { valid: false, error: 'Challenge token is required' };
  }
  try {
    const { payload } = await jwtVerify(token, getRoleSecret('admin'), {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: TOTP_CHALLENGE_AUDIENCE,
    });
    if (
      payload.role !== 'admin' ||
      payload.stage !== 'totp' ||
      payload.pv !== true ||
      typeof payload.restaurant_id !== 'string' ||
      !payload.restaurant_id
    ) {
      return { valid: false, error: 'Invalid challenge claims' };
    }
    return { valid: true, restaurantId: payload.restaurant_id };
  } catch {
    return { valid: false, error: 'Invalid or expired challenge token' };
  }
}
