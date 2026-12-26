import { isValidDeliveryAddress } from '@/lib/deliveryAddress';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  isValidUUID,
  getRestoCoordinates,
  isValidMenuItemId,
  isValidPhone,
  isValidQuantity,
  isValidLatLng,
} from '@/lib/validation';

describe('isValidUUID', () => {
  it('should return true for valid UUID v4', () => {
    expect(isValidUUID('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
  });

  it('should return true for valid UUID with uppercase', () => {
    expect(isValidUUID('550E8400-E29B-41D4-A716-446655440000')).toBe(true);
  });

  it('should return true for valid UUID with mixed case', () => {
    expect(isValidUUID('550E8400-e29b-41D4-A716-446655440000')).toBe(true);
  });

  it('should return false for empty string', () => {
    expect(isValidUUID('')).toBe(false);
  });

  it('should return false for non-UUID string', () => {
    expect(isValidUUID('not-a-uuid')).toBe(false);
  });

  it('should return false for partial UUID', () => {
    expect(isValidUUID('550e8400-e29b-41d4-a716')).toBe(false);
  });

  it('should return false for invalid characters', () => {
    expect(isValidUUID('550e8400-e29b-41d4-a716-44665544000g')).toBe(false);
  });

  it('should return false for UUID with extra segment', () => {
    expect(isValidUUID('550e8400-e29b-41d4-a716-446655440000-extra')).toBe(false);
  });

  it('should return false for UUID with wrong hex digit count', () => {
    expect(isValidUUID('550e840-e29b-41d4-a716-446655440000')).toBe(false);
  });

  it('should return false for plain number string', () => {
    expect(isValidUUID('12345678')).toBe(false);
  });
});

describe('isValidMenuItemId', () => {
  it('should return true for valid slug', () => {
    expect(isValidMenuItemId('paneer-tikka')).toBe(true);
    expect(isValidMenuItemId('butter-chicken-123')).toBe(true);
    expect(isValidMenuItemId('garlic_naan')).toBe(true);
  });

  it('should return true for valid UUID', () => {
    expect(isValidMenuItemId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
  });

  it('should return false for empty or non-string values', () => {
    expect(isValidMenuItemId('')).toBe(false);
    expect(isValidMenuItemId(null as unknown as string)).toBe(false);
    expect(isValidMenuItemId(undefined as unknown as string)).toBe(false);
  });

  it('should return false for spaces or special characters', () => {
    expect(isValidMenuItemId('paneer tikka')).toBe(false);
    expect(isValidMenuItemId('butter-chicken!')).toBe(false);
    expect(isValidMenuItemId('garlic-naan;')).toBe(false);
    expect(isValidMenuItemId('"garlic-naan"')).toBe(false);
  });
});

import { readFileSync } from 'fs';
import { resolve } from 'path';

describe('QOL-11: action files should not duplicate isValidUUID', () => {
  const actionFiles = [
    'src/app/actions/ownerActions.ts',
    'src/app/actions/riderActions.ts',
    'src/app/actions/adminActions.ts',
    'src/app/actions/offerActions.ts',
    'src/app/actions/trackActions.ts',
  ];

  it.each(actionFiles)('%s should import isValidUUID from @/lib/validation, not define locally', (file) => {
    const content = readFileSync(resolve(process.cwd(), file), 'utf-8');
    const hasLocalDef = /function\s+isValidUUID\s*\(/.test(content);
    expect(hasLocalDef).toBe(false);
  });
});

describe('getRestoCoordinates', () => {
  let originalLat: string | undefined;
  let originalLng: string | undefined;

  beforeEach(() => {
    originalLat = process.env.NEXT_PUBLIC_RESTO_LAT;
    originalLng = process.env.NEXT_PUBLIC_RESTO_LNG;
  });

  afterEach(() => {
    process.env.NEXT_PUBLIC_RESTO_LAT = originalLat;
    process.env.NEXT_PUBLIC_RESTO_LNG = originalLng;
  });

  it('should return coordinates from env vars', () => {
    process.env.NEXT_PUBLIC_RESTO_LAT = '24.79';
    process.env.NEXT_PUBLIC_RESTO_LNG = '85.01';
    const result = getRestoCoordinates();
    expect(result.lat).toBe(24.79);
    expect(result.lng).toBe(85.01);
  });

  it('should return negative coordinates', () => {
    process.env.NEXT_PUBLIC_RESTO_LAT = '-33.86';
    process.env.NEXT_PUBLIC_RESTO_LNG = '151.20';
    const result = getRestoCoordinates();
    expect(result.lat).toBe(-33.86);
    expect(result.lng).toBe(151.20);
  });

  it('should throw when LAT is missing', () => {
    delete process.env.NEXT_PUBLIC_RESTO_LAT;
    process.env.NEXT_PUBLIC_RESTO_LNG = '85.01';
    expect(() => getRestoCoordinates()).toThrow('CRITICAL: Restaurant coordinates');
  });

  it('should throw when LNG is missing', () => {
    process.env.NEXT_PUBLIC_RESTO_LAT = '24.79';
    delete process.env.NEXT_PUBLIC_RESTO_LNG;
    expect(() => getRestoCoordinates()).toThrow('CRITICAL: Restaurant coordinates');
  });

  it('should throw when both are missing', () => {
    delete process.env.NEXT_PUBLIC_RESTO_LAT;
    delete process.env.NEXT_PUBLIC_RESTO_LNG;
    expect(() => getRestoCoordinates()).toThrow('CRITICAL: Restaurant coordinates');
  });

  it('should throw when LAT is not a valid number', () => {
    process.env.NEXT_PUBLIC_RESTO_LAT = 'abc';
    process.env.NEXT_PUBLIC_RESTO_LNG = '85.01';
    expect(() => getRestoCoordinates()).toThrow('not valid numbers');
  });

  it('should throw when LNG is not a valid number', () => {
    process.env.NEXT_PUBLIC_RESTO_LAT = '24.79';
    process.env.NEXT_PUBLIC_RESTO_LNG = 'xyz';
    expect(() => getRestoCoordinates()).toThrow('not valid numbers');
  });
});

describe('HUNT-H01: isValidPhone', () => {
  it('should return true for valid 10-digit Indian phone numbers', () => {
    expect(isValidPhone('9876543210')).toBe(true);
    expect(isValidPhone('1234567890')).toBe(true);
  });

  it('should return false for invalid phone formats', () => {
    expect(isValidPhone('0')).toBe(false);
    expect(isValidPhone('12345')).toBe(false);
    expect(isValidPhone('98765432101')).toBe(false);
    expect(isValidPhone('abcdefghij')).toBe(false);
    expect(isValidPhone('+919999988888')).toBe(false);
    expect(isValidPhone('')).toBe(false);
    expect(isValidPhone(null as unknown as string)).toBe(false);
  });
});

describe('HUNT-H02: isValidDeliveryAddress', () => {
  it('should return true for valid addresses (5 to 500 chars)', () => {
    expect(isValidDeliveryAddress('123 Main St, Apt 4B')).toBe(true);
  });

  it('should return false for blank or whitespace-only addresses', () => {
    expect(isValidDeliveryAddress('')).toBe(false);
    expect(isValidDeliveryAddress('    ')).toBe(false);
    expect(isValidDeliveryAddress('ab')).toBe(false);
    expect(isValidDeliveryAddress(null as unknown as string)).toBe(false);
  });

  it('should return false for overly long addresses (> 500 chars)', () => {
    expect(isValidDeliveryAddress('a'.repeat(501))).toBe(false);
  });
});

describe('HUNT-H03: isValidQuantity', () => {
  it('should return true for integers 1..20', () => {
    expect(isValidQuantity(1)).toBe(true);
    expect(isValidQuantity(10)).toBe(true);
    expect(isValidQuantity(20)).toBe(true);
  });

  it('should return false for NaN, Infinity, floats, <=0, >20, or non-numbers', () => {
    expect(isValidQuantity(0)).toBe(false);
    expect(isValidQuantity(-1)).toBe(false);
    expect(isValidQuantity(21)).toBe(false);
    expect(isValidQuantity(1.5)).toBe(false);
    expect(isValidQuantity(NaN)).toBe(false);
    expect(isValidQuantity(Infinity)).toBe(false);
    expect(isValidQuantity(-Infinity)).toBe(false);
    expect(isValidQuantity('1' as unknown as number)).toBe(false);
    expect(isValidQuantity(null as unknown as number)).toBe(false);
  });
});

describe('HUNT-H04: isValidLatLng', () => {
  it('should return true for valid coordinates', () => {
    expect(isValidLatLng(24.79, 85.01)).toBe(true);
    expect(isValidLatLng(0, 0)).toBe(true);
    expect(isValidLatLng(-90, -180)).toBe(true);
    expect(isValidLatLng(90, 180)).toBe(true);
  });

  it('should return false for NaN, Infinity, out-of-range, or non-numbers', () => {
    expect(isValidLatLng(NaN, 85.01)).toBe(false);
    expect(isValidLatLng(24.79, NaN)).toBe(false);
    expect(isValidLatLng(Infinity, 85.01)).toBe(false);
    expect(isValidLatLng(91, 0)).toBe(false);
    expect(isValidLatLng(-91, 0)).toBe(false);
    expect(isValidLatLng(0, 181)).toBe(false);
    expect(isValidLatLng(0, -181)).toBe(false);
    expect(isValidLatLng(999, 999)).toBe(false);
    expect(isValidLatLng(null, 0)).toBe(false);
  });
});
