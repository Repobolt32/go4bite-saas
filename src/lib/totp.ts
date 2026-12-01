import * as OTPAuth from 'otpauth';
import { createHmac } from 'node:crypto';
import { sealSecret, unsealSecret } from '@/lib/sealedSecret';

const TOTP_PURPOSE = 'totp';
const RECOVERY_CODE_PURPOSE = 'recovery-code:v1';

export function getTotpEncryptionSecret(): string {
  const secret =
    process.env.TOTP_ENCRYPTION_SECRET?.trim() ||
    process.env.PICKUP_OTP_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error('TOTP encryption secret is not configured');
  }
  return secret;
}

export function generateTotpSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

export function buildTotpUri(base32Secret: string, issuerName?: string): string {
  const issuer = issuerName?.trim() || process.env.NEXT_PUBLIC_RESTO_NAME?.trim() || 'Restaurant';
  const label = 'owner';
  const totp = new OTPAuth.TOTP({
    issuer,
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(base32Secret.trim().toUpperCase()),
  });
  return totp.toString();
}

export function validateTotpToken(
  base32Secret: string,
  token: string,
  lastUsedStep: number,
  issuerName?: string
): { valid: boolean; step?: number } {
  if (!token || typeof token !== 'string') {
    return { valid: false };
  }
  const cleanToken = token.trim();
  const issuer = issuerName?.trim() || process.env.NEXT_PUBLIC_RESTO_NAME?.trim() || 'Restaurant';
  const label = 'owner';

  try {
    const totp = new OTPAuth.TOTP({
      issuer,
      label,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(base32Secret.trim().toUpperCase()),
    });

    const delta = totp.validate({ token: cleanToken, window: 1 });
    if (delta === null) {
      return { valid: false };
    }

    const currentStep = Math.floor(Date.now() / 1000 / 30);
    const candidateStep = currentStep + delta;

    if (candidateStep <= lastUsedStep) {
      return { valid: false };
    }

    return { valid: true, step: candidateStep };
  } catch {
    return { valid: false };
  }
}

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = new OTPAuth.Secret({ size: 10 }).base32;
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`.toUpperCase();
    codes.push(formatted);
  }
  return codes;
}

export function normalizeRecoveryCode(code: string): string {
  return (code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function hashRecoveryCode(code: string): string {
  const normalized = normalizeRecoveryCode(code);
  const secret = getTotpEncryptionSecret();
  return createHmac('sha256', secret)
    .update(`${RECOVERY_CODE_PURPOSE}:${normalized}`)
    .digest('hex');
}

export function sealTotpSecret(base32Secret: string): string {
  const secret = getTotpEncryptionSecret();
  return sealSecret(base32Secret, TOTP_PURPOSE, secret);
}

export function unsealTotpSecret(sealed: string): string | null {
  const secret = getTotpEncryptionSecret();
  return unsealSecret(sealed, TOTP_PURPOSE, secret);
}
