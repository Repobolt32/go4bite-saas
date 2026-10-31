import { describe, it, expect } from 'vitest';
import { getCheckoutIdempotencyKey, clearCheckoutIdempotencyKey } from '@/lib/checkoutIdempotency';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => { map.clear(); },
    key: () => null,
    get length() { return map.size; },
  } as Storage;
}

describe('checkout idempotency key (P9)', () => {
  it('reuses one key for the same cart fingerprint', () => {
    const storage = memoryStorage();
    const first = getCheckoutIdempotencyKey('cart-a', storage);
    const second = getCheckoutIdempotencyKey('cart-a', storage);
    expect(second).toBe(first);
    expect(first).toBeTruthy();
  });

  it('issues a new key when the cart/address changes', () => {
    const storage = memoryStorage();
    const first = getCheckoutIdempotencyKey('cart-a', storage);
    const second = getCheckoutIdempotencyKey('cart-b', storage);
    expect(second).not.toBe(first);
  });

  it('rotates after success or an abandoned attempt', () => {
    const storage = memoryStorage();
    const first = getCheckoutIdempotencyKey('cart-a', storage);
    clearCheckoutIdempotencyKey(storage);
    const second = getCheckoutIdempotencyKey('cart-a', storage);
    expect(second).not.toBe(first);
  });

  it('recovers from corrupted storage instead of throwing', () => {
    const storage = memoryStorage();
    storage.setItem('go4bite.checkout.idempotency.v1', '{not-json');
    const key = getCheckoutIdempotencyKey('cart-a', storage);
    expect(key).toBeTruthy();
    expect(getCheckoutIdempotencyKey('cart-a', storage)).toBe(key);
  });

  it('still returns a key when storage is unavailable', () => {
    const first = getCheckoutIdempotencyKey('cart-a', null);
    const second = getCheckoutIdempotencyKey('cart-a', null);
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(() => clearCheckoutIdempotencyKey(null)).not.toThrow();
  });
});
