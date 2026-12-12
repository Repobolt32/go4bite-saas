import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getRecoveryCountryCode,
  normalizePhone,
  toRecoveryE164,
} from '@/lib/phone';

describe('phone normalization and E.164 formatting', () => {
  let savedCountryCode: string | undefined;

  beforeEach(() => {
    savedCountryCode = process.env.RECOVERY_PHONE_COUNTRY_CODE;
    delete process.env.RECOVERY_PHONE_COUNTRY_CODE;
  });

  afterEach(() => {
    if (savedCountryCode !== undefined) {
      process.env.RECOVERY_PHONE_COUNTRY_CODE = savedCountryCode;
    } else {
      delete process.env.RECOVERY_PHONE_COUNTRY_CODE;
    }
  });

  describe('getRecoveryCountryCode', () => {
    it('defaults to 91 when unset, blank, or non-digits', () => {
      expect(getRecoveryCountryCode()).toBe('91');

      process.env.RECOVERY_PHONE_COUNTRY_CODE = '   ';
      expect(getRecoveryCountryCode()).toBe('91');

      process.env.RECOVERY_PHONE_COUNTRY_CODE = '+';
      expect(getRecoveryCountryCode()).toBe('91');

      process.env.RECOVERY_PHONE_COUNTRY_CODE = 'abc';
      expect(getRecoveryCountryCode()).toBe('91');
    });

    it('strips a leading + and whitespace', () => {
      process.env.RECOVERY_PHONE_COUNTRY_CODE = ' +44 ';
      expect(getRecoveryCountryCode()).toBe('44');

      process.env.RECOVERY_PHONE_COUNTRY_CODE = '1';
      expect(getRecoveryCountryCode()).toBe('1');
    });
  });

  describe('normalizePhone', () => {
    it('normalizes +<cc>, <cc>, 0-prefixed, and bare 10-digit formats to 10 digits', () => {
      expect(normalizePhone('+919123456789')).toBe('9123456789');
      expect(normalizePhone('919123456789')).toBe('9123456789');
      expect(normalizePhone('09123456789')).toBe('9123456789');
      expect(normalizePhone('9123456789')).toBe('9123456789');
    });

    it('strips spaces, dashes, parentheses, and dots', () => {
      expect(normalizePhone('+91 91234-56789')).toBe('9123456789');
      expect(normalizePhone('+91 (912) 345.6789')).toBe('9123456789');
      expect(normalizePhone('091-234-56789')).toBe('9123456789');
      expect(normalizePhone('(912) 345-6789')).toBe('9123456789');
    });

    it('respects custom RECOVERY_PHONE_COUNTRY_CODE', () => {
      process.env.RECOVERY_PHONE_COUNTRY_CODE = '+1';
      expect(normalizePhone('+14155551234')).toBe('4155551234');
      expect(normalizePhone('14155551234')).toBe('4155551234');
      expect(normalizePhone('04155551234')).toBe('4155551234');
      expect(normalizePhone('4155551234')).toBe('4155551234');
      expect(normalizePhone('+919123456789')).toBeNull();
    });

    it('rejects non-strings, invalid lengths, letters, and mismatched country codes', () => {
      expect(normalizePhone(null)).toBeNull();
      expect(normalizePhone(undefined)).toBeNull();
      expect(normalizePhone(9123456789)).toBeNull();
      expect(normalizePhone('')).toBeNull();
      expect(normalizePhone('   ')).toBeNull();
      expect(normalizePhone('912345678')).toBeNull();
      expect(normalizePhone('91234567891')).toBeNull();
      expect(normalizePhone('91234abcde')).toBeNull();
      expect(normalizePhone('+449123456789')).toBeNull();
      expect(normalizePhone('+9109123456789')).toBeNull();
    });
  });

  describe('toRecoveryE164', () => {
    it('formats with default 91 country code', () => {
      expect(toRecoveryE164('9123456789')).toBe('+919123456789');
    });

    it('formats with custom RECOVERY_PHONE_COUNTRY_CODE', () => {
      process.env.RECOVERY_PHONE_COUNTRY_CODE = '1';
      expect(toRecoveryE164('4155551234')).toBe('+14155551234');

      process.env.RECOVERY_PHONE_COUNTRY_CODE = '+44';
      expect(toRecoveryE164('7911123456')).toBe('+447911123456');
    });
  });
});
