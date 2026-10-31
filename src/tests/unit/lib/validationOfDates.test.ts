import { describe, it, expect } from 'vitest';
import { isMondayDate } from '@/lib/weekRange';

describe('isMondayDate', () => {
  it('accepts a Monday', () => expect(isMondayDate('2026-09-28')).toBe(true));
  it('rejects non-Monday', () => expect(isMondayDate('2026-09-29')).toBe(false));
  it('rejects malformed', () => expect(isMondayDate('2026-9-9')).toBe(false));
});
