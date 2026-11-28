import { hkdfSync } from 'node:crypto';

export type SessionRole = 'admin' | 'rider' | 'customer';

export const JWT_ISSUER = 'go4bite';

export const ROLE_AUDIENCE: Record<SessionRole, string> = {
  admin: 'go4bite:admin',
  rider: 'go4bite:rider',
  customer: 'go4bite:customer',
};

const ROLE_SECRET_ENV: Record<SessionRole, string> = {
  admin: 'JWT_ADMIN_SECRET',
  rider: 'JWT_RIDER_SECRET',
  customer: 'JWT_CUSTOMER_SECRET',
};

export function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }
  // TextEncoder (not Buffer): jose's webapi build does `instanceof Uint8Array`,
  // and Buffer polyfills in non-node runtimes (jsdom tests, edge) yield a
  // Uint8Array from a different realm that fails that check.
  return new TextEncoder().encode(secret);
}

/**
 * VC-2.2: each role gets its own signing key. Operators can set
 * JWT_ADMIN_SECRET / JWT_RIDER_SECRET / JWT_CUSTOMER_SECRET so a leak of one
 * role's secret cannot mint the others; otherwise HKDF derives a distinct
 * key per role from JWT_SECRET.
 *
 * Shared by the session signer (auth.ts) and the admin proxy verifier so the
 * two sides can never derive different keys.
 */
export function getRoleSecret(role: SessionRole): Uint8Array {
  const override = process.env[ROLE_SECRET_ENV[role]];
  if (override) return new TextEncoder().encode(override);
  const encoder = new TextEncoder();
  return new Uint8Array(
    hkdfSync('sha256', getJwtSecret(), encoder.encode('go4bite-jwt-v2'), encoder.encode(`go4bite:${role}`), 32)
  );
}

/**
 * HMAC key for rider join codes. Never reuse the rider JWT secret directly, so
 * a leaked code hash cannot be turned into a signing key (or vice versa).
 */
export function getRiderJoinCodeSecret(): Uint8Array {
  const override = process.env.RIDER_JOIN_CODE_SECRET;
  if (override) return new TextEncoder().encode(override);
  const encoder = new TextEncoder();
  return new Uint8Array(
    hkdfSync(
      'sha256',
      getJwtSecret(),
      encoder.encode('go4bite-rider-join-code-v1'),
      encoder.encode('rider-join-code'),
      32
    )
  );
}
