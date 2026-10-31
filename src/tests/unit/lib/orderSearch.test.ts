import { describe, it, expect } from 'vitest';
import {
  sanitizeOrderSearchQuery,
  buildOrderSearchOrClause,
  matchesOrderSearch,
} from '@/lib/orderSearch';

describe('sanitizeOrderSearchQuery', () => {
  it('should trim surrounding whitespace', () => {
    expect(sanitizeOrderSearchQuery('  999744989  ')).toBe('999744989');
  });

  it('should strip PostgREST .or() delimiters (commas and parens)', () => {
    expect(sanitizeOrderSearchQuery('999 ,(744')).toBe('999 744');
    expect(sanitizeOrderSearchQuery('a)b,c')).toBe('abc');
  });

  it('should return empty string for nullish or empty input', () => {
    expect(sanitizeOrderSearchQuery(null)).toBe('');
    expect(sanitizeOrderSearchQuery(undefined)).toBe('');
    expect(sanitizeOrderSearchQuery('')).toBe('');
    expect(sanitizeOrderSearchQuery('   ')).toBe('');
  });

  it('should cap length at 64 characters', () => {
    expect(sanitizeOrderSearchQuery('x'.repeat(100))).toHaveLength(64);
  });
});

describe('buildOrderSearchOrClause', () => {
  it('should build the phone/name/friendly_id ilike clause', () => {
    expect(buildOrderSearchOrClause('999')).toBe(
      'customer_phone.ilike.%999%,customer_name.ilike.%999%,friendly_id.ilike.%999%',
    );
  });

  it('should sanitize defensively so callers cannot corrupt the filter', () => {
    // Commas ARE the legitimate .or() separators — what matters is the
    // embedded user value carries no delimiters of its own.
    expect(buildOrderSearchOrClause('999 ,(744')).toBe(buildOrderSearchOrClause('999 744'));
    expect(buildOrderSearchOrClause('999 ,(744')).toContain('%999 744%');
    expect(buildOrderSearchOrClause('999 ,(744')).not.toContain('(744');
  });
});

describe('matchesOrderSearch', () => {
  const order = {
    customer_phone: '999744989',
    customer_name: 'Aarav Sharma',
    friendly_id: 'GR-1A2B3C',
  };

  it('should match everything when query is empty', () => {
    expect(matchesOrderSearch(order, '')).toBe(true);
    expect(matchesOrderSearch(order, null)).toBe(true);
  });

  it('should match phone, name, and friendly id case-insensitively', () => {
    expect(matchesOrderSearch(order, '999744')).toBe(true);
    expect(matchesOrderSearch(order, 'aarav')).toBe(true);
    expect(matchesOrderSearch(order, 'gr-1a2b')).toBe(true);
  });

  it('should reject non-matching rows (realtime prepend gate)', () => {
    expect(matchesOrderSearch(order, 'zzz-no-match')).toBe(false);
  });

  it('should tolerate null columns', () => {
    expect(
      matchesOrderSearch({ customer_phone: null, customer_name: null, friendly_id: null }, 'x'),
    ).toBe(false);
    expect(
      matchesOrderSearch({ customer_phone: null, customer_name: null, friendly_id: null }, ''),
    ).toBe(true);
  });
});
