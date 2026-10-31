import { describe, it, expect } from 'vitest';
import {
  generateOtpCode, isOtpExpired, otpMatches, otpExpiresAt,
  isLockedOut, lockoutUntil, PICKUP_OTP_LENGTH,
} from '@/lib/pickupOtp';

describe('pickupOtp', () => {
  it('generates a numeric code of configured length', () => {
    const code = generateOtpCode();
    expect(code).toHaveLength(PICKUP_OTP_LENGTH);
    expect(/^[0-9]+$/.test(code)).toBe(true);
  });
  it('expires only after the TTL', () => {
    const now = Date.now();
    const exp = otpExpiresAt(now);
    expect(isOtpExpired(exp, now)).toBe(false);
    expect(isOtpExpired(exp, now + 10 * 60_000)).toBe(true);
  });
  it('treats null expiry as expired', () => {
    expect(isOtpExpired(null)).toBe(true);
  });
  it('matches exactly, rejecting wrong/empty', () => {
    expect(otpMatches('123456', '123456')).toBe(true);
    expect(otpMatches('123456', '123457')).toBe(false);
    expect(otpMatches('', '123456')).toBe(false);
  });
  it('honours lockout windows', () => {
    const now = Date.now();
    expect(isLockedOut(lockoutUntil(now), now)).toBe(true);
    expect(isLockedOut(lockoutUntil(now), now + 60 * 60_000)).toBe(false);
    expect(isLockedOut(null)).toBe(false);
  });
});
