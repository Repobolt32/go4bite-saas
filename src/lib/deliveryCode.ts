import { createHmac, randomInt } from 'node:crypto';
import { sealSecret, unsealSecret } from '@/lib/sealedSecret';

const DELIVERY_CODE_PURPOSE = 'delivery-code';
export const DELIVERY_CODE_LENGTH = 4;
/**
 * Orders minted before the 4-digit rollout keep their 6-digit code until they
 * settle, so a deploy never locks a customer or rider out of an in-flight order.
 */
export const LEGACY_DELIVERY_CODE_LENGTH = 6;
const DELIVERY_CODE_RE = new RegExp(`^\\d{${DELIVERY_CODE_LENGTH}}$`);
const STORED_DELIVERY_CODE_RE = new RegExp(
  `^(?:\\d{${DELIVERY_CODE_LENGTH}}|\\d{${LEGACY_DELIVERY_CODE_LENGTH}})$`,
);

function deliveryCodeKeyMaterial(): string {
  const secret =
    process.env.DELIVERY_CODE_SECRET?.trim() ||
    process.env.PICKUP_OTP_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error('Delivery code secret is not configured');
  }
  return secret;
}

/** Returns true only for a trimmed 4-digit ASCII string. */
export function isDeliveryCodeFormat(value: unknown): value is string {
  return typeof value === 'string' && DELIVERY_CODE_RE.test(value);
}

/**
 * Stored-code check: current 4-digit codes plus 6-digit legacy codes minted
 * before the rollout, so orders in flight at deploy remain verifiable.
 */
export function isStoredDeliveryCodeFormat(value: unknown): value is string {
  return typeof value === 'string' && STORED_DELIVERY_CODE_RE.test(value);
}

/** Uniformly random 4-digit customer handover code, zero-padded. */
export function generateDeliveryCode(
  nextInt: (min: number, max: number) => number = randomInt,
): string {
  return String(nextInt(0, 10_000)).padStart(DELIVERY_CODE_LENGTH, '0');
}

/** Order-bound lowercase hex HMAC-SHA256 over delivery-code:v1:{orderId}:{code}. */
export function hashDeliveryCode(code: string, orderId: string): string {
  return createHmac('sha256', deliveryCodeKeyMaterial())
    .update(`delivery-code:v1:${orderId}:${code.trim()}`)
    .digest('hex');
}

/** Generates a handover code along with its HMAC hash and AES-256-GCM sealed copy. */
export function buildDeliveryCode(orderId: string): {
  code: string;
  hash: string;
  encrypted: string;
} {
  const secret = deliveryCodeKeyMaterial();
  const code = generateDeliveryCode();
  const hash = createHmac('sha256', secret)
    .update(`delivery-code:v1:${orderId}:${code}`)
    .digest('hex');
  const encrypted = sealSecret(code, DELIVERY_CODE_PURPOSE, secret);
  return { code, hash, encrypted };
}

/** Unseals a stored delivery code for customer display; returns null on any failure. */
export function decryptDeliveryCode(encrypted: string | null | undefined): string | null {
  if (!encrypted) return null;
  try {
    const code = unsealSecret(encrypted, DELIVERY_CODE_PURPOSE, deliveryCodeKeyMaterial());
    return isStoredDeliveryCodeFormat(code) ? code : null;
  } catch {
    return null;
  }
}

