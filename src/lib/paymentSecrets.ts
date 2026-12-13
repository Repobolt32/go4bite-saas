import { sealSecret, unsealSecret } from '@/lib/sealedSecret';

/**
 * Tenant payment secrets at rest (S4-07).
 *
 * Razorpay key secrets and webhook secrets are sealed with AES-256-GCM using
 * `APP_ENCRYPTION_KEY` as the master key. The envelope is bound to the tenant
 * id and the field name through the key-derivation purpose, so a ciphertext
 * copied to another tenant row or swapped between fields fails to open.
 *
 * Missing master key, missing tenant, tampered envelope, or an envelope from
 * another tenant/field all fail closed: unseal returns null and callers treat
 * the tenant as not configured. Nothing here ever logs a plaintext secret.
 */
export type PaymentSecretField = 'key-secret' | 'webhook-secret';

const PURPOSE_PREFIX = 'payment-credentials:v1';

export class PaymentEncryptionError extends Error {
  constructor(message = 'APP_ENCRYPTION_KEY is not configured') {
    super(message);
    this.name = 'PaymentEncryptionError';
  }
}

function masterKey(): string | null {
  return process.env.APP_ENCRYPTION_KEY?.trim() || null;
}

function purposeFor(tenantId: string, field: PaymentSecretField): string {
  return `${PURPOSE_PREFIX}:${field}:${tenantId}`;
}

export function isPaymentEncryptionConfigured(): boolean {
  return masterKey() !== null;
}

/** Seal a payment secret for one tenant field. Throws when no master key exists. */
export function sealPaymentSecret(
  tenantId: string,
  field: PaymentSecretField,
  plaintext: string,
): string {
  if (typeof tenantId !== 'string' || tenantId.trim() === '') {
    throw new Error('A tenant id is required to seal a payment secret');
  }
  const key = masterKey();
  if (!key) throw new PaymentEncryptionError();
  return sealSecret(plaintext, purposeFor(tenantId, field), key);
}

/**
 * Unseal a payment secret for one tenant field. Returns null on a missing
 * master key, malformed/tampered envelope, or an envelope sealed for another
 * tenant/field. Never throws.
 */
export function unsealPaymentSecret(
  tenantId: string,
  field: PaymentSecretField,
  sealed: string | null | undefined,
): string | null {
  if (typeof tenantId !== 'string' || tenantId.trim() === '') return null;
  const key = masterKey();
  if (!key) return null;
  return unsealSecret(sealed, purposeFor(tenantId, field), key);
}
