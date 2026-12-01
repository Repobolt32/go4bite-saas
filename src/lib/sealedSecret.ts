import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const SEALED_VERSION = 'v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const BASE64URL_OPT_RE = /^[A-Za-z0-9_-]*$/;

function derivePurposeKey(purpose: string, secret: string): Buffer {
  return createHash('sha256').update(`${purpose}:${secret}`).digest();
}

/**
 * Seals a plaintext value with AES-256-GCM using a key derived from `secret`
 * and `purpose`, returning `v1.<iv>.<tag>.<ciphertext>` in base64url.
 */
export function sealSecret(plaintext: string, purpose: string, secret: string): string {
  if (!purpose || !secret) {
    throw new Error('Purpose and secret are required to seal secret');
  }
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv('aes-256-gcm', derivePurposeKey(purpose, secret), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SEALED_VERSION}.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

/**
 * Unseals a `v1` AES-256-GCM payload for the expected `purpose` and `secret`.
 * Returns `null` on missing, malformed, tampered, or mismatched inputs.
 */
export function unsealSecret(
  sealed: string | null | undefined,
  purpose: string,
  secret: string,
): string | null {
  if (!sealed || typeof sealed !== 'string' || !purpose || !secret) return null;
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== SEALED_VERSION) return null;
  if (!BASE64URL_RE.test(parts[1]) || !BASE64URL_RE.test(parts[2]) || !BASE64URL_OPT_RE.test(parts[3])) {
    return null;
  }

  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    if (iv.length !== IV_LENGTH_BYTES || tag.length !== AUTH_TAG_LENGTH_BYTES) {
      return null;
    }

    const decipher = createDecipheriv('aes-256-gcm', derivePurposeKey(purpose, secret), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

