import { SignJWT, jwtVerify } from 'jose';
import { JWT_ISSUER, getRoleSecret } from '@/lib/jwtSecrets';

export const TOTP_CHALLENGE_AUDIENCE = 'go4bite:admin-totp';

/**
 * S4-02: the second-factor challenge is bound to the account AND the
 * restaurant. A challenge minted at restaurant A is rejected on restaurant B's
 * path, and it can only ever finish the login for the account that passed the
 * password step.
 */
export async function signTotpChallenge(
  restaurantId: string,
  accountId: string
): Promise<string> {
  if (!restaurantId || !accountId) {
    throw new Error('restaurantId and accountId are required for TOTP challenge');
  }
  return new SignJWT({
    role: 'admin',
    stage: 'totp',
    pv: true,
    restaurant_id: restaurantId,
    sub: accountId,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience(TOTP_CHALLENGE_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(getRoleSecret('admin'));
}

export async function verifyTotpChallenge(token: string): Promise<{
  valid: boolean;
  restaurantId?: string;
  accountId?: string;
  error?: string;
}> {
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
      !payload.restaurant_id ||
      typeof payload.sub !== 'string' ||
      !payload.sub
    ) {
      return { valid: false, error: 'Invalid challenge claims' };
    }
    return {
      valid: true,
      restaurantId: payload.restaurant_id,
      accountId: payload.sub,
    };
  } catch {
    return { valid: false, error: 'Invalid or expired challenge token' };
  }
}
