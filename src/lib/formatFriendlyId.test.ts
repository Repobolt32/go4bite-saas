import { describe, it, expect } from 'vitest';
import { formatFriendlyId } from '@/lib/formatFriendlyId';

describe('formatFriendlyId', () => {
  it('keeps production #GR- IDs with a single #', () => {
    expect(formatFriendlyId('#GR-1234', 'abcdefgh-1234')).toBe('#GR-1234');
  });
  it('adds # when friendly_id lacks it', () => {
    expect(formatFriendlyId('GR-1234', 'abcdefgh-1234')).toBe('#GR-1234');
  });
  it('collapses ## to single #', () => {
    expect(formatFriendlyId('##GR-1234', 'abcdefgh-1234')).toBe('#GR-1234');
  });
  it('falls back to #<id.slice(0,8)> when friendly_id null', () => {
    expect(formatFriendlyId(null, 'abcdefgh-1234')).toBe('#abcdefgh');
  });
  it('falls back when friendly_id undefined or empty', () => {
    expect(formatFriendlyId(undefined, 'abcdefgh-1234')).toBe('#abcdefgh');
    expect(formatFriendlyId('', 'abcdefgh-1234')).toBe('#abcdefgh');
    expect(formatFriendlyId('   ', 'abcdefgh-1234')).toBe('#abcdefgh');
  });
  it('never assumes GR- format', () => {
    expect(formatFriendlyId('#1001', 'xyz-99999')).toBe('#1001');
    expect(formatFriendlyId('1001', 'xyz-99999')).toBe('#1001');
  });
});
