import { describe, it, expect } from 'vitest';
import {
  RIDER_JOIN_CODE_LENGTH,
  RIDER_JOIN_CODE_TTL_MS,
  hashRiderJoinCode,
  isRiderJoinCodeFormat,
  mintRiderJoinCode,
  riderJoinCodeExpiresAt,
  riderJoinCodeHashMatches,
} from '@/lib/riderMembership';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

describe('rider membership join codes', () => {
  it('mints a six-digit, zero-padded code', () => {
    expect(mintRiderJoinCode(() => 42)).toBe('000042');
    expect(mintRiderJoinCode(() => 999_999)).toBe('999999');
    expect(mintRiderJoinCode()).toMatch(new RegExp(`^\\d{${RIDER_JOIN_CODE_LENGTH}}$`));
  });

  it('accepts only a six-digit code', () => {
    expect(isRiderJoinCodeFormat('012345')).toBe(true);
    expect(isRiderJoinCodeFormat(' 123456 ')).toBe(true);
    expect(isRiderJoinCodeFormat('12345')).toBe(false);
    expect(isRiderJoinCodeFormat('1234567')).toBe(false);
    expect(isRiderJoinCodeFormat('12a456')).toBe(false);
    expect(isRiderJoinCodeFormat('')).toBe(false);
  });

  it('hashes the code with the tenant bound in, never storing plaintext', () => {
    const code = '123456';
    const hashA = hashRiderJoinCode(code, TENANT_A);
    const hashB = hashRiderJoinCode(code, TENANT_B);

    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).not.toContain(code);
    expect(hashA).not.toBe(hashB);
    expect(riderJoinCodeHashMatches(hashA, hashA)).toBe(true);
    expect(riderJoinCodeHashMatches(hashA, hashB)).toBe(false);
  });

  it('expires ten minutes after minting', () => {
    const now = Date.parse('2026-12-11T10:00:00.000Z');
    expect(Date.parse(riderJoinCodeExpiresAt(now)) - now).toBe(RIDER_JOIN_CODE_TTL_MS);
    expect(RIDER_JOIN_CODE_TTL_MS).toBe(10 * 60 * 1000);
  });
});
