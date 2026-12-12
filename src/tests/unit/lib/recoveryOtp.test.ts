import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  RECOVERY_OTP_TTL_SECONDS,
  RECOVERY_OTP_MAX_ATTEMPTS,
  RECOVERY_OTP_RESEND_COOLDOWN_SECONDS,
  RECOVERY_SESSION_TTL_SECONDS,
  RECOVERY_LOOKBACK_ORDERS,
  RECOVERY_LOOKBACK_DAYS,
  generateRecoveryOtp,
  hashRecoveryOtp,
  recoveryOtpMatches,
  isRecoveryOtpExpired,
  isRecoveryOtpEnabled,
  getRecoveryOtpTtlSeconds,
  getRecoveryOtpMaxAttempts,
  getRecoveryResendCooldownSeconds,
  getRecoverySessionTtlSeconds,
  getRecoveryLookbackOrders,
  getRecoveryLookbackDays,
  getRecoveryConfig,
} from '@/lib/recoveryOtp';

const TEST_SECRET = 'recovery-otp-test-secret-key-32ch!';
const OTHER_SECRET = 'another-recovery-secret-key-32ch!!';

const ENV_KEYS = [
  'RECOVERY_OTP_SECRET',
  'JWT_SECRET',
  'PICKUP_OTP_SECRET',
  'RECOVERY_OTP_ENABLED',
  'RECOVERY_OTP_TTL_SECONDS',
  'RECOVERY_OTP_MAX_ATTEMPTS',
  'RECOVERY_OTP_RESEND_COOLDOWN_SECONDS',
  'RECOVERY_SESSION_TTL_SECONDS',
  'RECOVERY_LOOKBACK_ORDERS',
  'RECOVERY_LOOKBACK_DAYS',
] as const;

describe('recoveryOtp', () => {
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.RECOVERY_OTP_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key];
      } else {
        delete process.env[key];
      }
    }
    vi.resetModules();
  });

  describe('generateRecoveryOtp', () => {
    it('generates a 6-digit numeric string by default', () => {
      const otp = generateRecoveryOtp();
      expect(otp).toMatch(/^\d{6}$/);
    });

    it('respects custom length and clamps within [4, 10]', () => {
      expect(generateRecoveryOtp(4)).toMatch(/^\d{4}$/);
      expect(generateRecoveryOtp(8)).toMatch(/^\d{8}$/);
      expect(generateRecoveryOtp(10)).toMatch(/^\d{10}$/);
      expect(generateRecoveryOtp(2)).toMatch(/^\d{4}$/);
      expect(generateRecoveryOtp(14)).toMatch(/^\d{10}$/);
    });

    it('produces non-constant values across repeated calls', () => {
      const samples = new Set(Array.from({ length: 10 }, () => generateRecoveryOtp()));
      expect(samples.size).toBeGreaterThan(1);
    });
  });

  describe('hashRecoveryOtp', () => {
    it('returns a 64-char lowercase hex digest and never equals plaintext code', () => {
      const code = '482913';
      const digest = hashRecoveryOtp('otp-row-1', '9000000001', code);
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
      expect(digest).not.toBe(code);
      expect(digest).not.toContain(code);
    });

    it('is deterministic and trims surrounding whitespace from code', () => {
      const a = hashRecoveryOtp('otp-row-1', '9000000001', '123456');
      const b = hashRecoveryOtp('otp-row-1', '9000000001', ' 123456 ');
      expect(a).toBe(b);
    });

    it('differs across id, phoneLocal, code, and secret', () => {
      const base = hashRecoveryOtp('otp-row-1', '9000000001', '123456');
      expect(hashRecoveryOtp('otp-row-2', '9000000001', '123456')).not.toBe(base);
      expect(hashRecoveryOtp('otp-row-1', '9000000002', '123456')).not.toBe(base);
      expect(hashRecoveryOtp('otp-row-1', '9000000001', '654321')).not.toBe(base);

      process.env.RECOVERY_OTP_SECRET = OTHER_SECRET;
      expect(hashRecoveryOtp('otp-row-1', '9000000001', '123456')).not.toBe(base);
    });
  });

  describe('recoveryOtpMatches', () => {
    it('returns true for an exact match and trimmed input', () => {
      const hash = hashRecoveryOtp('otp-row-1', '9000000001', '739104');
      expect(recoveryOtpMatches('otp-row-1', '9000000001', '739104', hash)).toBe(true);
      expect(recoveryOtpMatches('otp-row-1', '9000000001', ' 739104 ', hash)).toBe(true);
      expect(recoveryOtpMatches('otp-row-1', '9000000001', '739104', hash.toUpperCase())).toBe(true);
    });

    it('returns false for wrong code, wrong id, or wrong phoneLocal', () => {
      const hash = hashRecoveryOtp('otp-row-1', '9000000001', '739104');
      expect(recoveryOtpMatches('otp-row-1', '9000000001', '739105', hash)).toBe(false);
      expect(recoveryOtpMatches('otp-row-2', '9000000001', '739104', hash)).toBe(false);
      expect(recoveryOtpMatches('otp-row-1', '9000000002', '739104', hash)).toBe(false);
    });

    it('returns false for empty inputs or malformed/non-hex stored hashes', () => {
      const hash = hashRecoveryOtp('otp-row-1', '9000000001', '739104');
      expect(recoveryOtpMatches('', '9000000001', '739104', hash)).toBe(false);
      expect(recoveryOtpMatches('   ', '9000000001', '739104', hash)).toBe(false);
      expect(recoveryOtpMatches('otp-row-1', '', '739104', hash)).toBe(false);
      expect(recoveryOtpMatches('otp-row-1', '   ', '739104', hash)).toBe(false);
      expect(recoveryOtpMatches('otp-row-1', '9000000001', '', hash)).toBe(false);
      expect(recoveryOtpMatches('otp-row-1', '9000000001', '   ', hash)).toBe(false);
      expect(recoveryOtpMatches('otp-row-1', '9000000001', '739104', '')).toBe(false);
      expect(recoveryOtpMatches('otp-row-1', '9000000001', '739104', 'not-a-hex-hash')).toBe(false);
      expect(recoveryOtpMatches('otp-row-1', '9000000001', '739104', 'a'.repeat(63))).toBe(false);
      expect(recoveryOtpMatches('otp-row-1', '9000000001', '739104', 'a'.repeat(65))).toBe(false);
      expect(recoveryOtpMatches('otp-row-1', '9000000001', '739104', 'g'.repeat(64))).toBe(false);
    });
  });

  describe('RECOVERY_OTP_SECRET validation (no fallback)', () => {
    it('does not throw at module import time when RECOVERY_OTP_SECRET is unset', async () => {
      delete process.env.RECOVERY_OTP_SECRET;
      vi.resetModules();
      const mod = await import('@/lib/recoveryOtp');
      expect(mod.RECOVERY_OTP_TTL_SECONDS).toBe(300);
    });

    it('throws when RECOVERY_OTP_SECRET is missing', () => {
      delete process.env.RECOVERY_OTP_SECRET;
      expect(() => hashRecoveryOtp('otp-row-1', '9000000001', '123456')).toThrow(/RECOVERY_OTP_SECRET/);
    });

    it('throws when RECOVERY_OTP_SECRET is shorter than 32 characters or whitespace-only', () => {
      process.env.RECOVERY_OTP_SECRET = 'short-secret-31-chars-123456789';
      expect(() => hashRecoveryOtp('otp-row-1', '9000000001', '123456')).toThrow(/RECOVERY_OTP_SECRET/);

      process.env.RECOVERY_OTP_SECRET = ' '.repeat(40);
      expect(() => hashRecoveryOtp('otp-row-1', '9000000001', '123456')).toThrow(/RECOVERY_OTP_SECRET/);
    });

    it('does NOT fall back to JWT_SECRET or PICKUP_OTP_SECRET when RECOVERY_OTP_SECRET is missing', () => {
      delete process.env.RECOVERY_OTP_SECRET;
      process.env.JWT_SECRET = 'fallback-jwt-secret-that-is-definitely-over-32-chars!';
      process.env.PICKUP_OTP_SECRET = 'fallback-pickup-secret-that-is-over-32-chars!';

      expect(() => hashRecoveryOtp('otp-row-1', '9000000001', '123456')).toThrow(/RECOVERY_OTP_SECRET/);

      const fakeHash = 'a'.repeat(64);
      expect(() => recoveryOtpMatches('otp-row-1', '9000000001', '123456', fakeHash)).toThrow(
        /RECOVERY_OTP_SECRET/,
      );
    });

    it('accepts a 32-character secret', () => {
      process.env.RECOVERY_OTP_SECRET = 'x'.repeat(32);
      expect(hashRecoveryOtp('otp-row-1', '9000000001', '123456')).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('env configuration and expiry helpers', () => {
    it('exports expected default constants and default getter values', () => {
      expect(RECOVERY_OTP_TTL_SECONDS).toBe(300);
      expect(RECOVERY_OTP_MAX_ATTEMPTS).toBe(3);
      expect(RECOVERY_OTP_RESEND_COOLDOWN_SECONDS).toBe(60);
      expect(RECOVERY_SESSION_TTL_SECONDS).toBe(1800);
      expect(RECOVERY_LOOKBACK_ORDERS).toBe(20);
      expect(RECOVERY_LOOKBACK_DAYS).toBe(30);

      expect(isRecoveryOtpEnabled()).toBe(false);
      expect(getRecoveryOtpTtlSeconds()).toBe(300);
      expect(getRecoveryOtpMaxAttempts()).toBe(3);
      expect(getRecoveryResendCooldownSeconds()).toBe(60);
      expect(getRecoverySessionTtlSeconds()).toBe(1800);
      expect(getRecoveryLookbackOrders()).toBe(20);
      expect(getRecoveryLookbackDays()).toBe(30);
      expect(getRecoveryConfig()).toEqual({
        enabled: false,
        otpTtlSeconds: 300,
        maxAttempts: 3,
        resendCooldownSeconds: 60,
        sessionTtlSeconds: 1800,
        lookbackOrders: 20,
        lookbackDays: 30,
      });
    });

    it('reflects runtime env overrides for TTLs, attempts, lookback, and enabled flag', () => {
      process.env.RECOVERY_OTP_ENABLED = 'true';
      process.env.RECOVERY_OTP_TTL_SECONDS = '420';
      process.env.RECOVERY_OTP_MAX_ATTEMPTS = '5';
      process.env.RECOVERY_OTP_RESEND_COOLDOWN_SECONDS = '90';
      process.env.RECOVERY_SESSION_TTL_SECONDS = '900';
      process.env.RECOVERY_LOOKBACK_ORDERS = '15';
      process.env.RECOVERY_LOOKBACK_DAYS = '14';

      expect(isRecoveryOtpEnabled()).toBe(true);
      expect(getRecoveryOtpTtlSeconds()).toBe(420);
      expect(getRecoveryOtpMaxAttempts()).toBe(5);
      expect(getRecoveryResendCooldownSeconds()).toBe(90);
      expect(getRecoverySessionTtlSeconds()).toBe(900);
      expect(getRecoveryLookbackOrders()).toBe(15);
      expect(getRecoveryLookbackDays()).toBe(14);
      expect(getRecoveryConfig()).toEqual({
        enabled: true,
        otpTtlSeconds: 420,
        maxAttempts: 5,
        resendCooldownSeconds: 90,
        sessionTtlSeconds: 900,
        lookbackOrders: 15,
        lookbackDays: 14,
      });
    });

    it('treats non-"true" RECOVERY_OTP_ENABLED and invalid numeric env values safely', () => {
      process.env.RECOVERY_OTP_ENABLED = 'false';
      expect(isRecoveryOtpEnabled()).toBe(false);
      process.env.RECOVERY_OTP_ENABLED = '1';
      expect(isRecoveryOtpEnabled()).toBe(false);

      process.env.RECOVERY_OTP_TTL_SECONDS = 'abc';
      process.env.RECOVERY_OTP_MAX_ATTEMPTS = '-2';
      process.env.RECOVERY_SESSION_TTL_SECONDS = '';
      expect(getRecoveryOtpTtlSeconds()).toBe(300);
      expect(getRecoveryOtpMaxAttempts()).toBe(3);
      expect(getRecoverySessionTtlSeconds()).toBe(1800);
    });

    it('evaluates isRecoveryOtpExpired accurately for null, invalid, future, and past timestamps', () => {
      const now = Date.UTC(2026, 11, 2, 12, 0, 0);
      expect(isRecoveryOtpExpired(null, now)).toBe(true);
      expect(isRecoveryOtpExpired(undefined, now)).toBe(true);
      expect(isRecoveryOtpExpired('', now)).toBe(true);
      expect(isRecoveryOtpExpired('not-a-timestamp', now)).toBe(true);

      const future = new Date(now + 60_000).toISOString();
      const exact = new Date(now).toISOString();
      const past = new Date(now - 1).toISOString();

      expect(isRecoveryOtpExpired(future, now)).toBe(false);
      expect(isRecoveryOtpExpired(exact, now)).toBe(false);
      expect(isRecoveryOtpExpired(past, now)).toBe(true);
    });
  });
});
