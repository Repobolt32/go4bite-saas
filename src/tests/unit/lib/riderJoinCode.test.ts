import { describe, it, expect } from 'vitest';
import {
  JOIN_CODE_TTL_MS,
  generateRiderJoinCode,
  hashRiderJoinCode,
  riderJoinCodeMatches,
} from '@/lib/riderJoinCode';

const TENANT_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const TENANT_B = 'bbbbbbbb-2222-4222-8222-222222222222';

describe('riderJoinCode', () => {
  it('generates a zero-padded six-digit code', () => {
    for (let i = 0; i < 50; i++) {
      expect(generateRiderJoinCode()).toMatch(/^\d{6}$/);
    }
  });

  it('uses a 10-minute TTL', () => {
    expect(JOIN_CODE_TTL_MS).toBe(10 * 60_000);
  });

  it('hashes deterministically and binds the tenant', () => {
    const code = '123456';
    const hash = hashRiderJoinCode(TENANT_A, code);

    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRiderJoinCode(TENANT_A, code)).toBe(hash);
    expect(hashRiderJoinCode(TENANT_B, code)).not.toBe(hash);
  });

  it('matches the stored hash for the same tenant and code', () => {
    const code = '042817';
    expect(riderJoinCodeMatches(TENANT_A, code, hashRiderJoinCode(TENANT_A, code))).toBe(true);
  });

  it('rejects a code from another tenant', () => {
    const code = '123456';
    expect(riderJoinCodeMatches(TENANT_B, code, hashRiderJoinCode(TENANT_A, code))).toBe(false);
  });

  it('rejects a wrong code and a malformed hash without throwing', () => {
    const hash = hashRiderJoinCode(TENANT_A, '123456');
    expect(riderJoinCodeMatches(TENANT_A, '654321', hash)).toBe(false);
    expect(riderJoinCodeMatches(TENANT_A, '123456', 'not-hex')).toBe(false);
  });
});
