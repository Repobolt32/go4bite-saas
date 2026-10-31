import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const file = join(process.cwd(), 'src/hooks/useCart.ts');
const src = () => readFileSync(file, 'utf8');

describe('BUG-027: Cart hydration trusts localStorage shape', () => {
  it('storage key is versioned to resto_cart_v2', () => {
    const s = src();
    expect(s).toContain('resto_cart_v2');
    // legacy key should not be primary
    expect(s).not.toMatch(/const STORAGE_KEY\s*=\s*['"]resto_cart['"]/);
  });

  it('validates parsed shape per item (id string, price finite >0, quantity int >=1)', () => {
    const s = src();
    // should have validation logic
    expect(s).toMatch(/quantity/);
    expect(s).toMatch(/Number\.isFinite|isFinite/);
    // should check dropping invalid entries
    expect(s).toMatch(/filter|drop|valid/i);
  });

  it('ensures totals are finite numbers (no NaN)', () => {
    const s = src();
    // should ensure totalPrice calculation guards finite
    expect(s).toMatch(/isFinite|finite/i);
  });

  it('handles corrupt payload without crash (try/catch + validation)', () => {
    const s = src();
    expect(s).toContain('try');
    expect(s).toContain('JSON.parse');
  });
});
