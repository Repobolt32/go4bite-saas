import { hkdfSync } from 'node:crypto';

export type SessionRole = 'admin' | 'platform' | 'rider' | 'customer' | 'tracking' | 'rapido-drop';

export const JWT_ISSUER = 'go4bite';

/**
 * Session cookies are host-only (`__Host-`) and role-specific. The proxy and
 * the auth module must agree on the exact names, so they live here.
 */
export const ADMIN_SESSION_COOKIE = '__Host-admin_session';
export const PLATFORM_SESSION_COOKIE = '__Host-platform_session';

export const ROLE_AUDIENCE: Record<SessionRole, string> = {
  admin: 'go4bite:admin',
  // S4-06: platform operator sessions are a separate audience and key, so a
  // tenant admin token can never be replayed on the platform surface (or vice
  // versa).
  platform: 'go4bite:platform',
  rider: 'go4bite:rider',
  customer: 'go4bite:customer',
  tracking: 'go4bite:tracking',
  'rapido-drop': 'go4bite:rapido-drop',
};

const ROLE_SECRET_ENV: Record<SessionRole, string> = {
  admin: 'JWT_ADMIN_SECRET',
  platform: 'JWT_PLATFORM_SECRET',
  rider: 'JWT_RIDER_SECRET',
  customer: 'JWT_CUSTOMER_SECRET',
  tracking: 'JWT_TRACKING_SECRET',
  'rapido-drop': 'JWT_RAPIDO_DROP_SECRET',
};

// Audit 2026-11: a guessable JWT_SECRET is fatal in production — customer
// tokens are freely obtainable (any order), enabling an offline dictionary
// attack whose result derives the admin/rider keys via HKDF. Enforce minimum
// length and reject known placeholder values; non-production is exempt so
// dev servers, E2E and CI builds keep working.
const INSECURE_JWT_SECRETS = new Set([
  'your-super-secret-jwt-key',
  'change-me',
  'changeme',
  'password',
  'secret',
  'test-secret',
  'ci-build-placeholder-jwt-secret-key-must-be-long-enough',
]);

function assertJwtSecretStrength(envVar: string, secret: string): void {
  if (process.env.NODE_ENV !== 'production') return;
  if (secret.length < 32) {
    throw new Error(
      `${envVar} is too weak for production (min 32 chars). Generate one: openssl rand -base64 32`
    );
  }
  if (INSECURE_JWT_SECRETS.has(secret.trim())) {
    throw new Error(`${envVar} is a known placeholder; set a unique 32+ char secret in production`);
  }
}

export function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }
  assertJwtSecretStrength('JWT_SECRET', secret);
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
  if (override) {
    assertJwtSecretStrength(ROLE_SECRET_ENV[role], override);
    return new TextEncoder().encode(override);
  }
  const encoder = new TextEncoder();
  return new Uint8Array(
    hkdfSync('sha256', getJwtSecret(), encoder.encode('go4bite-jwt-v2'), encoder.encode(`go4bite:${role}`), 32)
  );
}
