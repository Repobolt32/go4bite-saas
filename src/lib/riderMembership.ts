import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/** Join codes are six ASCII digits, shown to the owner once. */
export const RIDER_JOIN_CODE_LENGTH = 6;

/** A generated code is live for ten minutes. */
export const RIDER_JOIN_CODE_TTL_MS = 10 * 60 * 1000;

const JOIN_CODE_RE = new RegExp(`^\\d{${RIDER_JOIN_CODE_LENGTH}}$`);

/** Stable refusal when a rider already belongs to another tenant. */
export const RIDER_ALREADY_ACTIVE_ERROR =
  'You already belong to another restaurant. Disconnect from it first.';

/** Stable refusal when a rider still carries an order at this tenant. */
export const RIDER_HAS_ACTIVE_ORDER_ERROR =
  'You have an active order at this restaurant. Finish or reassign it before disconnecting.';

/** Stable refusal when there is no active membership to end. */
export const RIDER_NOT_MEMBER_ERROR = 'You are not an active rider at this restaurant.';

/** Stable refusal when a rider already holds an order at this tenant. */
export const RIDER_ACTIVE_ORDER_LIMIT_ERROR =
  'You already have an active order. Accept a second-order offer or complete it first.';

export interface ActiveRiderMembership {
  id: string;
  restaurantId: string;
}

interface RiderMembershipRow {
  id?: unknown;
  restaurant_id?: unknown;
  status?: unknown;
}

/**
 * Pick the rider's active membership out of a PostgREST embed. A rider has at
 * most one active membership (partial unique index); a disconnected row is
 * ignored. Returns null when there is no usable active row.
 */
export function pickActiveRiderMembership(value: unknown): ActiveRiderMembership | null {
  const rows = (Array.isArray(value) ? value : value ? [value] : []) as RiderMembershipRow[];
  const active = rows.find(
    (row) =>
      row &&
      row.status === 'active' &&
      typeof row.id === 'string' &&
      typeof row.restaurant_id === 'string'
  );
  if (!active) return null;
  return { id: active.id as string, restaurantId: active.restaurant_id as string };
}

/** Stable refusal for a wrong, expired, used, revoked, or other-tenant code. */
export const RIDER_JOIN_CODE_INVALID_ERROR =
  'That join code is invalid or has expired. Ask the owner for a new one.';

/**
 * A join code is a bearer secret. Keep only a tenant-bound HMAC so a database
 * dump cannot be replayed at the restaurant.
 */
function joinCodeKeyMaterial(): string {
  const secret =
    process.env.RIDER_JOIN_CODE_SECRET?.trim() ||
    process.env.PICKUP_OTP_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error('RIDER_JOIN_CODE_SECRET, PICKUP_OTP_SECRET or JWT_SECRET is required');
  }
  return secret;
}

/** Uniformly random six-digit join code, zero-padded. */
export function mintRiderJoinCode(nextInt: (min: number, max: number) => number = randomInt): string {
  return String(nextInt(0, 1_000_000)).padStart(RIDER_JOIN_CODE_LENGTH, '0');
}

/** True only for a trimmed six-digit ASCII string. */
export function isRiderJoinCodeFormat(value: unknown): value is string {
  return typeof value === 'string' && JOIN_CODE_RE.test(value.trim());
}

/** Tenant-bound lowercase hex HMAC-SHA256 over rider-join-code:v1:{tenant}:{code}. */
export function hashRiderJoinCode(code: string, restaurantId: string): string {
  return createHmac('sha256', joinCodeKeyMaterial())
    .update(`rider-join-code:v1:${restaurantId}:${code.trim()}`)
    .digest('hex');
}

/** Constant-time comparison of two hex HMACs. */
export function riderJoinCodeHashMatches(inputHash: string, storedHash: string): boolean {
  if (!inputHash || !storedHash) return false;
  const a = Buffer.from(inputHash, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** ISO instant ten minutes from `nowMs`. */
export function riderJoinCodeExpiresAt(nowMs: number = Date.now()): string {
  return new Date(nowMs + RIDER_JOIN_CODE_TTL_MS).toISOString();
}
