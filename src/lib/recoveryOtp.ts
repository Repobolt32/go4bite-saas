import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { envInt } from '@/lib/envNumber';

export const DEFAULT_RECOVERY_OTP_TTL_SECONDS = 300;
export const DEFAULT_RECOVERY_OTP_MAX_ATTEMPTS = 3;
export const DEFAULT_RECOVERY_OTP_RESEND_COOLDOWN_SECONDS = 60;
export const DEFAULT_RECOVERY_SESSION_TTL_SECONDS = 1800;
export const DEFAULT_RECOVERY_LOOKBACK_ORDERS = 20;
export const DEFAULT_RECOVERY_LOOKBACK_DAYS = 30;

export const RECOVERY_OTP_TTL_SECONDS = envInt(
  'RECOVERY_OTP_TTL_SECONDS',
  DEFAULT_RECOVERY_OTP_TTL_SECONDS,
);
export const RECOVERY_OTP_MAX_ATTEMPTS = envInt(
  'RECOVERY_OTP_MAX_ATTEMPTS',
  DEFAULT_RECOVERY_OTP_MAX_ATTEMPTS,
);
export const RECOVERY_OTP_RESEND_COOLDOWN_SECONDS = envInt(
  'RECOVERY_OTP_RESEND_COOLDOWN_SECONDS',
  DEFAULT_RECOVERY_OTP_RESEND_COOLDOWN_SECONDS,
);
export const RECOVERY_SESSION_TTL_SECONDS = envInt(
  'RECOVERY_SESSION_TTL_SECONDS',
  DEFAULT_RECOVERY_SESSION_TTL_SECONDS,
);
export const RECOVERY_LOOKBACK_ORDERS = envInt(
  'RECOVERY_LOOKBACK_ORDERS',
  DEFAULT_RECOVERY_LOOKBACK_ORDERS,
);
export const RECOVERY_LOOKBACK_DAYS = envInt(
  'RECOVERY_LOOKBACK_DAYS',
  DEFAULT_RECOVERY_LOOKBACK_DAYS,
);

export interface RecoveryConfig {
  enabled: boolean;
  otpTtlSeconds: number;
  maxAttempts: number;
  resendCooldownSeconds: number;
  sessionTtlSeconds: number;
  lookbackOrders: number;
  lookbackDays: number;
}

const MIN_SECRET_LENGTH = 32;
const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;

function getRecoveryOtpSecret(): string {
  const secret = process.env.RECOVERY_OTP_SECRET?.trim() ?? '';
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error('RECOVERY_OTP_SECRET must be at least 32 characters');
  }
  return secret;
}

export function isRecoveryOtpEnabled(): boolean {
  return process.env.RECOVERY_OTP_ENABLED === 'true';
}

export function getRecoveryOtpTtlSeconds(): number {
  return envInt('RECOVERY_OTP_TTL_SECONDS', DEFAULT_RECOVERY_OTP_TTL_SECONDS);
}

export function getRecoveryOtpMaxAttempts(): number {
  return envInt('RECOVERY_OTP_MAX_ATTEMPTS', DEFAULT_RECOVERY_OTP_MAX_ATTEMPTS);
}

export function getRecoveryResendCooldownSeconds(): number {
  return envInt(
    'RECOVERY_OTP_RESEND_COOLDOWN_SECONDS',
    DEFAULT_RECOVERY_OTP_RESEND_COOLDOWN_SECONDS,
  );
}

export function getRecoverySessionTtlSeconds(): number {
  return envInt('RECOVERY_SESSION_TTL_SECONDS', DEFAULT_RECOVERY_SESSION_TTL_SECONDS);
}

export function getRecoveryLookbackOrders(): number {
  return envInt('RECOVERY_LOOKBACK_ORDERS', DEFAULT_RECOVERY_LOOKBACK_ORDERS);
}

export function getRecoveryLookbackDays(): number {
  return envInt('RECOVERY_LOOKBACK_DAYS', DEFAULT_RECOVERY_LOOKBACK_DAYS);
}

export function getRecoveryConfig(): RecoveryConfig {
  return {
    enabled: isRecoveryOtpEnabled(),
    otpTtlSeconds: getRecoveryOtpTtlSeconds(),
    maxAttempts: getRecoveryOtpMaxAttempts(),
    resendCooldownSeconds: getRecoveryResendCooldownSeconds(),
    sessionTtlSeconds: getRecoverySessionTtlSeconds(),
    lookbackOrders: getRecoveryLookbackOrders(),
    lookbackDays: getRecoveryLookbackDays(),
  };
}

/** Generate a numeric recovery OTP of `length` digits (clamped to 4..10, default 6). */
export function generateRecoveryOtp(length = 6): string {
  const digits = Number.isFinite(length) ? Math.min(10, Math.max(4, Math.floor(length))) : 6;
  let out = '';
  for (let i = 0; i < digits; i += 1) {
    out += randomInt(0, 10).toString();
  }
  return out;
}

/** Compute an HMAC-SHA256 hex digest binding a recovery OTP to its row id and local phone. */
export function hashRecoveryOtp(id: string, phoneLocal: string, code: string): string {
  return createHmac('sha256', getRecoveryOtpSecret())
    .update(`${id}:${phoneLocal}:${code.trim()}`)
    .digest('hex');
}

/** Constant-time verification of a user-submitted recovery OTP against a stored SHA-256 HMAC hex hash. */
export function recoveryOtpMatches(
  id: string,
  phoneLocal: string,
  inputCode: string,
  storedHash: string,
): boolean {
  if (!id.trim() || !phoneLocal.trim() || !inputCode.trim() || !storedHash) {
    return false;
  }
  if (!HEX_SHA256_RE.test(storedHash)) {
    return false;
  }
  const expected = Buffer.from(hashRecoveryOtp(id, phoneLocal, inputCode), 'hex');
  const actual = Buffer.from(storedHash, 'hex');
  if (expected.length !== actual.length) {
    return false;
  }
  return timingSafeEqual(expected, actual);
}

/** Return true if `expiresAt` is missing, unparseable, or strictly earlier than `nowMs`. */
export function isRecoveryOtpExpired(
  expiresAt: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!expiresAt) return true;
  const expiresMs = Date.parse(expiresAt);
  if (Number.isNaN(expiresMs)) return true;
  return nowMs > expiresMs;
}
