import { describe, it, expect } from 'vitest';
import { parsePayoutWeekday, getNextPayoutDate, formatPayoutDate } from '@/lib/payout';

describe('parsePayoutWeekday', () => {
  it('defaults to Thursday (4) when unset', () => {
    expect(parsePayoutWeekday(undefined)).toBe(4);
    expect(parsePayoutWeekday('')).toBe(4);
  });
  it('accepts weekday names case-insensitively', () => {
    expect(parsePayoutWeekday('thursday')).toBe(4);
    expect(parsePayoutWeekday('Sunday')).toBe(0);
  });
  it('accepts numeric 0-6', () => {
    expect(parsePayoutWeekday('0')).toBe(0);
    expect(parsePayoutWeekday('6')).toBe(6);
  });
  it('falls back to Thursday on garbage', () => {
    expect(parsePayoutWeekday('funday')).toBe(4);
    expect(parsePayoutWeekday('9')).toBe(4);
  });
});

describe('getNextPayoutDate', () => {
  // 2026-05-25 06:00 UTC = Mon 25 May 11:30 IST
  it('returns the upcoming Thursday for a Monday', () => {
    expect(getNextPayoutDate(4, new Date('2026-05-25T06:00:00Z'))).toBe('2026-05-28');
  });
  it('rolls a full week when today is the payout day', () => {
    // 2026-05-28 06:00 UTC = Thu 28 May 11:30 IST
    expect(getNextPayoutDate(4, new Date('2026-05-28T06:00:00Z'))).toBe('2026-06-04');
  });
  it('is deterministic', () => {
    const d = new Date('2026-05-25T06:00:00Z');
    expect(getNextPayoutDate(4, d)).toBe(getNextPayoutDate(4, d));
  });
  it('is timezone-correct at the IST midnight boundary', () => {
    // Wed 27 May 2026 18:29:59 UTC = Wed 23:59:59 IST -> next Thursday is 28 May
    expect(getNextPayoutDate(4, new Date('2026-05-27T18:29:59Z'))).toBe('2026-05-28');
    // Wed 27 May 2026 18:30:00 UTC = Thu 00:00:00 IST -> already payout day -> roll to 4 June
    expect(getNextPayoutDate(4, new Date('2026-05-27T18:30:00Z'))).toBe('2026-06-04');
  });
});

describe('formatPayoutDate', () => {
  it('formats an IST date', () => {
    expect(formatPayoutDate('2026-05-28')).toContain('28');
    expect(formatPayoutDate('')).toBe('');
  });
});
