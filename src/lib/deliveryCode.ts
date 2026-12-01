import { createHmac, randomInt } from 'node:crypto';
import { sealSecret, unsealSecret } from '@/lib/sealedSecret';

const DELIVERY_CODE_PURPOSE = 'delivery-code';
const DELIVERY_CODE_RE = /^\d{6}$/;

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

/** Returns true only for a trimmed 6-digit ASCII string. */
export function isDeliveryCodeFormat(value: unknown): value is string {
  return typeof value === 'string' && DELIVERY_CODE_RE.test(value);
}

/** Uniformly random 6-digit customer handover code, zero-padded. */
export function generateDeliveryCode(
  nextInt: (min: number, max: number) => number = randomInt,
): string {
  return String(nextInt(0, 1_000_000)).padStart(6, '0');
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
    return isDeliveryCodeFormat(code) ? code : null;
  } catch {
    return null;
  }
}

