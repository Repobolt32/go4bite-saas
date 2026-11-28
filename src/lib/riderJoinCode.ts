import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { getRiderJoinCodeSecret } from '@/lib/jwtSecrets';

export const JOIN_CODE_TTL_MS = 10 * 60_000;

/** Six-digit, zero-padded, cryptographically random join code. */
export function generateRiderJoinCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/** Tenant-bound HMAC so a code from A can never redeem B. */
export function hashRiderJoinCode(restaurantId: string, code: string): string {
  return createHmac('sha256', getRiderJoinCodeSecret())
    .update(`${restaurantId}:${code}`)
    .digest('hex');
}

export function riderJoinCodeMatches(restaurantId: string, code: string, storedHash: string): boolean {
  const candidate = Buffer.from(hashRiderJoinCode(restaurantId, code), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  if (candidate.length !== stored.length) return false;
  return timingSafeEqual(candidate, stored);
}
