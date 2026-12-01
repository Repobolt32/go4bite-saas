import { describe, it, expect } from 'vitest';
import { validatePasswordPolicy } from '@/lib/passwordPolicy';

describe('passwordPolicy', () => {
  describe('length boundaries', () => {
    it('rejects passwords with fewer than 12 characters', () => {
      const res = validatePasswordPolicy('Abc1234567!');
      expect(res.valid).toBe(false);
      expect(res.code).toBe('TOO_SHORT');
      expect(res.error).toBe('Password must be at least 12 characters long');
    });

    it('accepts passwords with exactly 12 characters', () => {
      const res = validatePasswordPolicy('Abc1234567!x');
      expect(res.valid).toBe(true);
      expect(res.error).toBeUndefined();
    });

    it('accepts passwords with exactly 128 characters', () => {
      const res = validatePasswordPolicy('a'.repeat(64) + 'b'.repeat(64));
      expect(res.valid).toBe(true);
    });

    it('rejects passwords with more than 128 characters', () => {
      const res = validatePasswordPolicy('a'.repeat(65) + 'b'.repeat(65));
      expect(res.valid).toBe(false);
      expect(res.code).toBe('TOO_LONG');
      expect(res.error).toBe('Password must not exceed 128 characters');
    });
  });

  describe('unicode code points handling', () => {
    it('counts emojis by unicode code points rather than utf-16 code units', () => {
      // 11 emojis = 11 code points (even though .length is 22) -> rejected as TOO_SHORT
      const short11 = '🍕🍔🍟🌭🍿🥞🧇🥐🥖🥨🧀';
      expect(short11.length).toBe(22);
      const res11 = validatePasswordPolicy(short11);
      expect(res11.valid).toBe(false);
      expect(res11.code).toBe('TOO_SHORT');

      // 12 distinct emojis = 12 code points -> valid
      const exact12 = '🍕🍔🍟🌭🍿🥞🧇🥐🥖🥨🧀🥪';
      const res12 = validatePasswordPolicy(exact12);
      expect(res12.valid).toBe(true);
    });
  });

  describe('same as current password', () => {
    it('rejects new password if identical to current password', () => {
      const res = validatePasswordPolicy('CorrectHorseBatteryStaple1', {
        currentPassword: 'CorrectHorseBatteryStaple1',
      });
      expect(res.valid).toBe(false);
      expect(res.code).toBe('SAME_AS_CURRENT');
      expect(res.error).toBe('New password cannot be the same as current password');
    });

    it('allows new password when current password differs', () => {
      const res = validatePasswordPolicy('CorrectHorseBatteryStaple1', {
        currentPassword: 'CorrectHorseBatteryStaple2',
      });
      expect(res.valid).toBe(true);
    });
  });

  describe('identifier inclusion', () => {
    it('rejects password containing username, name, or phone case-insensitively (>= 3 chars)', () => {
      const resName = validatePasswordPolicy('MySecretAlexP@ssw0rd', {
        identifiers: ['Alex'],
      });
      expect(resName.valid).toBe(false);
      expect(resName.code).toBe('CONTAINS_IDENTIFIER');
      expect(resName.error).toBe(
        'Password must not contain your name, phone number, or username'
      );

      const resPhone = validatePasswordPolicy('pass98765432word', {
        identifiers: ['98765432'],
      });
      expect(resPhone.valid).toBe(false);
      expect(resPhone.code).toBe('CONTAINS_IDENTIFIER');
    });

    it('ignores identifiers shorter than 3 characters', () => {
      const res = validatePasswordPolicy('MySecretP@ssw0rd', {
        identifiers: ['my', 'a', '', '  '],
      });
      expect(res.valid).toBe(true);
    });

    it('trims whitespace on identifiers before length check', () => {
      const res = validatePasswordPolicy('MySecretP@ssw0rd', {
        identifiers: ['  ab  '],
      });
      expect(res.valid).toBe(true);
    });
  });

  describe('repeated characters', () => {
    it('rejects passwords consisting of a single repeated character', () => {
      const resAscii = validatePasswordPolicy('aaaaaaaaaaaa');
      expect(resAscii.valid).toBe(false);
      expect(resAscii.code).toBe('REPEATED_CHARS');
      expect(resAscii.error).toBe('Password cannot consist of a single repeated character');

      const resUnicode = validatePasswordPolicy('🚀'.repeat(12));
      expect(resUnicode.valid).toBe(false);
      expect(resUnicode.code).toBe('REPEATED_CHARS');
    });

    it('accepts passwords with multiple distinct characters', () => {
      const res = validatePasswordPolicy('aaaaaaaaaaab');
      expect(res.valid).toBe(true);
    });
  });

  describe('common password blacklist', () => {
    it('rejects common passwords from static blacklist', () => {
      const blacklisted = [
        'password1234',
        '123456789012',
        'administrator',
        'qwertyuiopas',
        'letmein12345',
        'changeme1234',
        'admin12345678',
      ];

      for (const pass of blacklisted) {
        const res = validatePasswordPolicy(pass);
        expect(res.valid).toBe(false);
        expect(res.code).toBe('COMMON_PASSWORD');
        expect(res.error).toBe('Password is too common or easily guessed');
      }
    });

    it('rejects common passwords regardless of case', () => {
      const res = validatePasswordPolicy('PASSWORD1234');
      expect(res.valid).toBe(false);
      expect(res.code).toBe('COMMON_PASSWORD');
    });
  });

  describe('valid passwords', () => {
    it('accepts long passphrases without requiring special characters or numbers', () => {
      const res = validatePasswordPolicy('correct horse battery staple');
      expect(res.valid).toBe(true);
    });

    it('accepts valid complex passwords', () => {
      const res = validatePasswordPolicy('Tr0ub4dor&3SecurePass!');
      expect(res.valid).toBe(true);
      expect(res.error).toBeUndefined();
    });
  });
});
