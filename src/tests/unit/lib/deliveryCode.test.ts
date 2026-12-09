import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  generateDeliveryCode,
  hashDeliveryCode,
  buildDeliveryCode,
  decryptDeliveryCode,
  isDeliveryCodeFormat,
  isStoredDeliveryCodeFormat,
} from '@/lib/deliveryCode';
import { sealSecret } from '@/lib/sealedSecret';

const ORDER_A = '11111111-1111-4111-8111-111111111111';
const ORDER_B = '22222222-2222-4222-8222-222222222222';

describe('deliveryCode', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    process.env.DELIVERY_CODE_SECRET = 'delivery-secret-fixture-32-chars!!';
    process.env.PICKUP_OTP_SECRET = 'pickup-secret-fixture-32-chars!!!!';
    process.env.JWT_SECRET = 'jwt-secret-fixture-32-chars!!!!!!!';
  });

  afterEach(() => {
    process.env = { ...prevEnv };
  });

  it('generates 4 ASCII digits across 1,000 draws with high uniqueness and preserves leading zeros', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i += 1) {
      const code = generateDeliveryCode();
      expect(code).toMatch(/^\d{4}$/);
      seen.add(code);
    }
    expect(seen.size).toBeGreaterThan(900);
    expect(generateDeliveryCode(() => 42)).toBe('0042');
    expect(generateDeliveryCode(() => 0)).toBe('0000');
  });

  it('hashes deterministically in lowercase hex and binds to orderId and trimmed code', () => {
    const h1 = hashDeliveryCode('042042', ORDER_A);
    const h2 = hashDeliveryCode(' 042042 ', ORDER_A);
    const hOtherCode = hashDeliveryCode('042043', ORDER_A);
    const hOtherOrder = hashDeliveryCode('042042', ORDER_B);

    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(hOtherCode);
    expect(h1).not.toBe(hOtherOrder);
  });

  it('falls back through DELIVERY_CODE_SECRET -> PICKUP_OTP_SECRET -> JWT_SECRET and throws when all unset', () => {
    const hDelivery = hashDeliveryCode('123456', ORDER_A);

    delete process.env.DELIVERY_CODE_SECRET;
    const hPickup = hashDeliveryCode('123456', ORDER_A);
    expect(hPickup).not.toBe(hDelivery);

    delete process.env.PICKUP_OTP_SECRET;
    const hJwt = hashDeliveryCode('123456', ORDER_A);
    expect(hJwt).not.toBe(hPickup);

    delete process.env.JWT_SECRET;
    expect(() => hashDeliveryCode('123456', ORDER_A)).toThrow(/secret|configured/i);
    expect(() => buildDeliveryCode(ORDER_A)).toThrow(/secret|configured/i);
  });

  it('buildDeliveryCode and decryptDeliveryCode round-trip and return null on wrong purpose, tamper, or garbage', () => {
    const built = buildDeliveryCode(ORDER_A);
    expect(built.code).toMatch(/^\d{4}$/);
    expect(built.hash).toBe(hashDeliveryCode(built.code, ORDER_A));
    expect(decryptDeliveryCode(built.encrypted)).toBe(built.code);

    const wrongPurpose = sealSecret(built.code, 'pickup-otp-enc', process.env.DELIVERY_CODE_SECRET!);
    expect(decryptDeliveryCode(wrongPurpose)).toBeNull();
    expect(decryptDeliveryCode(`${built.encrypted}tamper`)).toBeNull();
    expect(decryptDeliveryCode('garbage')).toBeNull();
    expect(decryptDeliveryCode(null)).toBeNull();

    // Missing secret never throws to the tracker
    delete process.env.DELIVERY_CODE_SECRET;
    delete process.env.PICKUP_OTP_SECRET;
    delete process.env.JWT_SECRET;
    expect(decryptDeliveryCode(built.encrypted)).toBeNull();
  });

  it('isDeliveryCodeFormat accepts only trimmed 4-digit strings', () => {
    expect(isDeliveryCodeFormat('0123')).toBe(true);
    expect(isDeliveryCodeFormat(' 0123 ')).toBe(false);
    expect(isDeliveryCodeFormat('123')).toBe(false);
    expect(isDeliveryCodeFormat('12345')).toBe(false);
    expect(isDeliveryCodeFormat('1234a')).toBe(false);
    expect(isDeliveryCodeFormat(null)).toBe(false);
    expect(isDeliveryCodeFormat(1234)).toBe(false);
  });

  it('isStoredDeliveryCodeFormat accepts current 4-digit and legacy 6-digit codes', () => {
    expect(isStoredDeliveryCodeFormat('0123')).toBe(true);
    expect(isStoredDeliveryCodeFormat('000123')).toBe(true);
    expect(isStoredDeliveryCodeFormat('123')).toBe(false);
    expect(isStoredDeliveryCodeFormat('1234567')).toBe(false);
    expect(isStoredDeliveryCodeFormat(null)).toBe(false);
  });
});

