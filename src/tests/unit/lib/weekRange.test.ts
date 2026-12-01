import { describe, it, expect } from 'vitest';
import { getCurrentMonthRange } from '@/lib/weekRange';

describe('getCurrentMonthRange', () => {
  it('returns the IST calendar month for an instant inside the month', () => {
    const result = getCurrentMonthRange(new Date('2026-11-09T12:00:00+05:30'));

    expect(result).toEqual({
      monthStart: '2026-11-01',
      monthEnd: '2026-11-30',
      monthStartIso: '2026-10-31T18:30:00.000Z',
    });
  });

  it('rolls over at IST midnight, not UTC midnight', () => {
    const before = getCurrentMonthRange(new Date('2026-11-30T23:30:00+05:30'));
    const after = getCurrentMonthRange(new Date('2026-12-01T00:30:00+05:30'));

    expect(before.monthStart).toBe('2026-11-01');
    expect(before.monthEnd).toBe('2026-11-30');
    expect(after.monthStart).toBe('2026-12-01');
    expect(after.monthEnd).toBe('2026-12-31');
  });

  it('handles February in a leap year', () => {
    const result = getCurrentMonthRange(new Date('2028-02-15T12:00:00+05:30'));

    expect(result.monthEnd).toBe('2028-02-29');
  });
});
