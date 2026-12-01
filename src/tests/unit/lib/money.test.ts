import { describe, it, expect } from 'vitest';
import { formatINR } from '@/lib/money';

describe('formatINR', () => {
  it('formats zero correctly', () => {
    expect(formatINR(0)).toBe('₹0');
    expect(formatINR(0.0)).toBe('₹0');
  });

  it('formats whole numbers without trailing .00', () => {
    expect(formatINR(100)).toBe('₹100');
    expect(formatINR(1500)).toBe('₹1500');
  });

  it('formats decimals with two decimal places', () => {
    expect(formatINR(100.5)).toBe('₹100.50');
    expect(formatINR(100.55)).toBe('₹100.55');
    expect(formatINR(100.555)).toBe('₹100.56');
    expect(formatINR(100.554)).toBe('₹100.55');
  });

  it('handles invalid numbers safely by returning ₹0', () => {
    expect(formatINR(NaN)).toBe('₹0');
    expect(formatINR(Infinity)).toBe('₹0');
    expect(formatINR(-Infinity)).toBe('₹0');
  });
});
