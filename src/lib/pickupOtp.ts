import { randomInt, timingSafeEqual, createHmac, createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { envInt } from '@/lib/envNumber';

export const PICKUP_OTP_TTL_SECONDS = envInt('PICKUP_OTP_TTL_SECONDS', 180);
export const PICKUP_OTP_MAX_ATTEMPTS = envInt('PICKUP_OTP_MAX_ATTEMPTS', 3);
export const PICKUP_OTP_LOCKOUT_SECONDS = envInt('PICKUP_OTP_LOCKOUT_SECONDS', 300);
export const PICKUP_OTP_LENGTH = envInt('PICKUP_OTP_LENGTH', 4);

export function generateOtpCode(length: number = PICKUP_OTP_LENGTH): string {
  const digits = Math.min(10, Math.max(4, Math.floor(length)));
  let out = '';
  for (let i = 0; i < digits; i += 1) out += randomInt(0, 10).toString();
  return out;
}

export function otpExpiresAt(nowMs: number = Date.now()): string {
  return new Date(nowMs + PICKUP_OTP_TTL_SECONDS * 1000).toISOString();
}

export function isOtpExpired(expiresAt: string | null, nowMs: number = Date.now()): boolean {
  if (!expiresAt) return true;
  const t = new Date(expiresAt).getTime();
  if (Number.isNaN(t)) return true;
  return nowMs > t;
}

export function lockoutUntil(nowMs: number = Date.now()): string {
  return new Date(nowMs + PICKUP_OTP_LOCKOUT_SECONDS * 1000).toISOString();
}

export function isLockedOut(lockedUntil: string | null, nowMs: number = Date.now()): boolean {
  if (!lockedUntil) return false;
  const t = new Date(lockedUntil).getTime();
  if (Number.isNaN(t)) return false;
  return nowMs < t;
}

export function otpMatches(input: string, stored: string): boolean {
  if (!input || !stored) return false;
  const a = Buffer.from(input.trim());
  const b = Buffer.from(stored);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * VC-2.4a: pickup codes are short-lived bearer secrets. Persisting them in
 * plaintext means a DB dump/backup leak hands over active handovers. Store a
 * keyed hash (order id binds the code to its order) and keep an encrypted copy
 * only so the owner dashboard can display it.
 */
function otpKeyMaterial(): string {
  const secret = process.env.PICKUP_OTP_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error('PICKUP_OTP_SECRET or JWT_SECRET is required to protect pickup codes');
  return secret;
}

export function hashPickupOtp(code: string, orderId: string): string {
  return createHmac('sha256', otpKeyMaterial()).update(`${orderId}:${code.trim()}`).digest('hex');
}

export function isHashedPickupOtp(stored: string | null | undefined): boolean {
  return typeof stored === 'string' && /^[0-9a-f]{64}$/i.test(stored);
}

export function pickupOtpMatches(input: string, stored: string, orderId: string): boolean {
  if (!input || !stored) return false;
  const expected = Buffer.from(hashPickupOtp(input, orderId), 'hex');
  const actual = Buffer.from(stored, 'hex');
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

function encryptionKey(): Buffer {
  return createHash('sha256').update(`pickup-otp-enc:${otpKeyMaterial()}`).digest();
}

/** AES-256-GCM sealed code for the owner panel; never stored as plaintext. */
export function encryptPickupOtp(code: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function decryptPickupOtp(sealed: string | null | undefined): string | null {
  if (!sealed) return null;
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
