import { describe, it, expect } from 'vitest';
import { formatFriendlyId } from '@/lib/formatFriendlyId';

const samples: Array<[string | null | undefined, string]> = [
  ['#GR-1234', 'abcdefgh-1234'],
  ['GR-1234', 'abcdefgh-1234'],
  ['##GR-1234', 'abcdefgh-1234'],
  ['###GR-1234', 'abcdefgh-1234'],
  [null, 'abcdefgh-1234'],
  [undefined, 'abcdefgh-1234'],
  ['', 'abcdefgh-1234'],
  ['#1001', 'xyz-99999'],
  ['1001', 'xyz-99999'],
];

describe('order ID display never renders ##', () => {
  it.each(samples)('formatFriendlyId(%s, %s) has no double-hash', (friendly, id) => {
    expect(formatFriendlyId(friendly, id)).not.toContain('##');
  });

  it('formatted IDs render with exactly one leading #', () => {
    for (const [friendly, id] of samples) {
      expect(formatFriendlyId(friendly, id)).toMatch(/^#[^#]*$/);
    }
  });
});
