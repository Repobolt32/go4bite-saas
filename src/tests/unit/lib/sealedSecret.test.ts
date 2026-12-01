import { describe, it, expect } from 'vitest';
import { sealSecret, unsealSecret } from '@/lib/sealedSecret';

const SECRET_A = 'unit-test-secret-alpha-32-chars-ok';
const SECRET_B = 'unit-test-secret-bravo-32-chars-ok';

describe('sealedSecret', () => {
  it('round-trips plaintext with matching purpose and secret in v1 base64url format', () => {
    const sealed = sealSecret('246810', 'delivery-code', SECRET_A);
    const parts = sealed.split('.');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('v1');
    for (const part of parts.slice(1)) {
      expect(part).toMatch(/^[A-Za-z0-9_-]+$/);
    }

    expect(unsealSecret(sealed, 'delivery-code', SECRET_A)).toBe('246810');
  });

  it('produces unique ciphertexts for identical plaintexts (fresh IV)', () => {
    const first = sealSecret('111222', 'delivery-code', SECRET_A);
    const second = sealSecret('111222', 'delivery-code', SECRET_A);
    expect(first).not.toBe(second);
    expect(unsealSecret(first, 'delivery-code', SECRET_A)).toBe('111222');
    expect(unsealSecret(second, 'delivery-code', SECRET_A)).toBe('111222');
  });

  it('rejects tampering of version, iv, auth tag, or ciphertext without throwing', () => {
    const sealed = sealSecret('909090', 'delivery-code', SECRET_A);
    const [ver, iv, tag, ct] = sealed.split('.');

    const flipFirstChar = (value: string) =>
      (value[0] === 'A' ? 'B' : 'A') + value.slice(1);

    expect(unsealSecret(`v2.${iv}.${tag}.${ct}`, 'delivery-code', SECRET_A)).toBeNull();
    expect(unsealSecret(`${ver}.${flipFirstChar(iv)}.${tag}.${ct}`, 'delivery-code', SECRET_A)).toBeNull();
    expect(unsealSecret(`${ver}.${iv}.${flipFirstChar(tag)}.${ct}`, 'delivery-code', SECRET_A)).toBeNull();
    expect(unsealSecret(`${ver}.${iv}.${tag}.${flipFirstChar(ct)}`, 'delivery-code', SECRET_A)).toBeNull();
  });

  it('rejects wrong purpose and wrong secret', () => {
    const sealed = sealSecret('123456', 'delivery-code', SECRET_A);
    expect(unsealSecret(sealed, 'pickup-otp-enc', SECRET_A)).toBeNull();
    expect(unsealSecret(sealed, 'delivery-code', SECRET_B)).toBeNull();
  });

  it('returns null cleanly on malformed strings and nullish inputs', () => {
    for (const bad of [null, undefined, '', 'not-sealed', 'v1.only.three', 'v1.bad!.tag.ct', 'v1.AA.BB.CC.DD']) {
      expect(unsealSecret(bad, 'delivery-code', SECRET_A)).toBeNull();
    }
  });
});

