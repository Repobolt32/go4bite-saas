import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as OTPAuth from 'otpauth';
import {
  generateTotpSecret,
  buildTotpUri,
  validateTotpToken,
  generateRecoveryCodes,
  normalizeRecoveryCode,
  hashRecoveryCode,
  sealTotpSecret,
  unsealTotpSecret,
  getTotpEncryptionSecret,
} from '@/lib/totp';
import {
  signTotpChallenge,
  verifyTotpChallenge,
  TOTP_CHALLENGE_AUDIENCE,
} from '@/lib/totpChallenge';
import { verifyAdminSession } from '@/lib/auth';

const mockCookieStore = {
  get: vi.fn(),
  set: vi.fn(),
  delete: vi.fn(),
};

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => mockCookieStore),
}));

describe('TOTP core library (VC-3.3)', () => {
  const TEST_SECRET = 'totp-encryption-secret-must-be-long-enough-32!';
  const JWT_SECRET = 'super-secret-jwt-key-for-testing-1234';

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TOTP_ENCRYPTION_SECRET = TEST_SECRET;
    delete process.env.PICKUP_OTP_SECRET;
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.NEXT_PUBLIC_RESTO_NAME = 'Go4Bite';
  });

  describe('getTotpEncryptionSecret & precedence', () => {
    it('prefers TOTP_ENCRYPTION_SECRET over PICKUP_OTP_SECRET and JWT_SECRET', () => {
      process.env.TOTP_ENCRYPTION_SECRET = 'secret-totp';
      process.env.PICKUP_OTP_SECRET = 'secret-pickup';
      process.env.JWT_SECRET = 'secret-jwt';
      expect(getTotpEncryptionSecret()).toBe('secret-totp');
    });

    it('falls back to PICKUP_OTP_SECRET when TOTP_ENCRYPTION_SECRET is absent', () => {
      delete process.env.TOTP_ENCRYPTION_SECRET;
      process.env.PICKUP_OTP_SECRET = 'secret-pickup';
      process.env.JWT_SECRET = 'secret-jwt';
      expect(getTotpEncryptionSecret()).toBe('secret-pickup');
    });

    it('falls back to JWT_SECRET when other secrets are absent', () => {
      delete process.env.TOTP_ENCRYPTION_SECRET;
      delete process.env.PICKUP_OTP_SECRET;
      process.env.JWT_SECRET = 'secret-jwt';
      expect(getTotpEncryptionSecret()).toBe('secret-jwt');
    });

    it('throws when no encryption secret is configured', () => {
      delete process.env.TOTP_ENCRYPTION_SECRET;
      delete process.env.PICKUP_OTP_SECRET;
      delete process.env.JWT_SECRET;
      expect(() => getTotpEncryptionSecret()).toThrow('TOTP encryption secret is not configured');
    });
  });

  describe('generateTotpSecret & buildTotpUri', () => {
    it('generates a 32-character base32 secret representing 20 random bytes', () => {
      const secret = generateTotpSecret();
      expect(typeof secret).toBe('string');
      expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    });

    it('builds an otpauth:// URI containing issuer, label, secret, algorithm, digits, and period', () => {
      const secret = generateTotpSecret();
      const uri = buildTotpUri(secret);
      expect(uri).toContain('otpauth://totp/Go4Bite:owner?');
      expect(uri).toContain(`secret=${secret}`);
      expect(uri).toContain('issuer=Go4Bite');
      expect(uri).toContain('algorithm=SHA1');
      expect(uri).toContain('digits=6');
      expect(uri).toContain('period=30');
    });

    it('uses fallback issuer Restaurant when NEXT_PUBLIC_RESTO_NAME is not set', () => {
      delete process.env.NEXT_PUBLIC_RESTO_NAME;
      const secret = generateTotpSecret();
      const uri = buildTotpUri(secret);
      expect(uri).toContain('otpauth://totp/Restaurant:owner?');
      expect(uri).toContain('issuer=Restaurant');
    });
  });

  describe('validateTotpToken & anti-replay', () => {
    it('validates a newly generated token for current step with lastUsedStep = -1', () => {
      const secret = generateTotpSecret();
      const totp = new OTPAuth.TOTP({
        issuer: 'Go4Bite',
        label: 'owner',
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        secret: OTPAuth.Secret.fromBase32(secret),
      });
      const token = totp.generate();
      const currentStep = Math.floor(Date.now() / 1000 / 30);

      const result = validateTotpToken(secret, token, -1);
      expect(result.valid).toBe(true);
      expect(result.step).toBe(currentStep);
    });

    it('rejects a replayed token when candidateStep <= lastUsedStep', () => {
      const secret = generateTotpSecret();
      const totp = new OTPAuth.TOTP({
        issuer: 'Go4Bite',
        label: 'owner',
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        secret: OTPAuth.Secret.fromBase32(secret),
      });
      const token = totp.generate();
      const currentStep = Math.floor(Date.now() / 1000 / 30);

      // First validation succeeds
      const first = validateTotpToken(secret, token, -1);
      expect(first.valid).toBe(true);
      expect(first.step).toBe(currentStep);

      // Immediate second validation with lastUsedStep = currentStep fails (anti-replay!)
      const second = validateTotpToken(secret, token, currentStep);
      expect(second.valid).toBe(false);
      expect(second.step).toBeUndefined();
    });

    it('rejects a past token when candidateStep <= lastUsedStep', () => {
      const secret = generateTotpSecret();
      const totp = new OTPAuth.TOTP({
        issuer: 'Go4Bite',
        label: 'owner',
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        secret: OTPAuth.Secret.fromBase32(secret),
      });
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      // Token generated for currentStep
      const token = totp.generate();

      // If lastUsedStep is in the future relative to token (e.g. currentStep + 1)
      const res = validateTotpToken(secret, token, currentStep + 1);
      expect(res.valid).toBe(false);
    });

    it('accepts token within window (+1 step) if ahead of lastUsedStep', () => {
      const secret = generateTotpSecret();
      const totp = new OTPAuth.TOTP({
        issuer: 'Go4Bite',
        label: 'owner',
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        secret: OTPAuth.Secret.fromBase32(secret),
      });
      const currentStep = Math.floor(Date.now() / 1000 / 30);
      // Token for next step (delta = +1)
      const token = totp.generate({ timestamp: (currentStep + 1) * 30 * 1000 });

      const res = validateTotpToken(secret, token, currentStep - 1);
      expect(res.valid).toBe(true);
      expect(res.step).toBe(currentStep + 1);
    });

    it('rejects invalid or malformed tokens', () => {
      const secret = generateTotpSecret();
      expect(validateTotpToken(secret, '000000', -1).valid).toBe(false);
      expect(validateTotpToken(secret, 'invalid', -1).valid).toBe(false);
      expect(validateTotpToken(secret, '', -1).valid).toBe(false);
      expect(validateTotpToken(secret, null as unknown as string, -1).valid).toBe(false);
    });
  });

  describe('recovery codes generation, normalization & hashing', () => {
    it('generates 8 recovery codes formatted as XXXX-XXXX-XXXX-XXXX', () => {
      const codes = generateRecoveryCodes();
      expect(codes).toHaveLength(8);
      const unique = new Set(codes);
      expect(unique.size).toBe(8);

      for (const code of codes) {
        expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      }
    });

    it('normalizes recovery code by stripping hyphens/whitespace and converting to uppercase', () => {
      expect(normalizeRecoveryCode('abcd-ef01-2345-6789')).toBe('ABCDEF0123456789');
      expect(normalizeRecoveryCode(' ABCD  ef01 - 2345 - 6789 ')).toBe('ABCDEF0123456789');
      expect(normalizeRecoveryCode('')).toBe('');
    });

    it('hashRecoveryCode produces deterministic HMAC-SHA256 hex string matching normalized input', () => {
      const formatted = 'ABCD-EF01-2345-6789';
      const unformatted = 'abcdef0123456789';

      const hash1 = hashRecoveryCode(formatted);
      const hash2 = hashRecoveryCode(unformatted);

      expect(hash1).toMatch(/^[a-f0-9]{64}$/);
      expect(hash1).toBe(hash2);

      const differentHash = hashRecoveryCode('WXYZ-9999-8888-7777');
      expect(differentHash).not.toBe(hash1);
    });
  });

  describe('sealTotpSecret & unsealTotpSecret', () => {
    it('seals base32 secret and unseals to identical value', () => {
      const secret = generateTotpSecret();
      const sealed = sealTotpSecret(secret);
      expect(sealed.startsWith('v1.')).toBe(true);

      const unsealed = unsealTotpSecret(sealed);
      expect(unsealed).toBe(secret);
    });

    it('returns null when ciphertext is tampered or invalid', () => {
      expect(unsealTotpSecret('v1.invalid.payload')).toBeNull();
      expect(unsealTotpSecret('')).toBeNull();
      expect(unsealTotpSecret(null as unknown as string)).toBeNull();
    });
  });

  describe('totpChallenge token (VC-3.3)', () => {
    const TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    it('signs and verifies a valid challenge token', async () => {
      const token = await signTotpChallenge(TENANT_ID, 'account-1');
      expect(typeof token).toBe('string');

      const verification = await verifyTotpChallenge(token);
      expect(verification.valid).toBe(true);
      expect(verification.restaurantId).toBe(TENANT_ID);
      expect(verification.accountId).toBe('account-1');
    });

    it('has audience go4bite:admin-totp and is rejected by verifyAdminSession', async () => {
      const token = await signTotpChallenge(TENANT_ID, 'account-1');
      expect(TOTP_CHALLENGE_AUDIENCE).toBe('go4bite:admin-totp');

      // Set challenge token as admin session cookie
      mockCookieStore.get.mockImplementation((name: string) => {
        if (name === '__Host-admin_session') return { value: token };
        return undefined;
      });

      // verifyAdminSession expects audience 'go4bite:admin' and MUST reject the challenge token
      const sessionResult = await verifyAdminSession();
      expect(sessionResult.success).toBe(false);
      expect(sessionResult.error).toBe('Unauthorized');
    });

    it('rejects tampered challenge token', async () => {
      const token = await signTotpChallenge(TENANT_ID, 'account-1');
      const tampered = token.slice(0, -6) + 'abcdef';
      const verification = await verifyTotpChallenge(tampered);
      expect(verification.valid).toBe(false);
      expect(verification.error).toBe('Invalid or expired challenge token');
    });

    it('rejects empty or missing challenge token', async () => {
      const res = await verifyTotpChallenge('');
      expect(res.valid).toBe(false);
      expect(res.error).toBe('Challenge token is required');
    });
  });
});
