import { describe, it, expect } from 'vitest';
import {
  REPORT_DEFAULT_DAYS,
  REPORT_MAX_DAYS,
  getDefaultReportRange,
  getIstDayBoundsUtc,
  getTodayIstDate,
  resolveReportRange,
  enumerateReportDates,
  formatReportRangeHeading,
  istDateStringToDate,
  dateToIstDateString,
} from '@/lib/reportRange';

const NOW = new Date('2027-01-01T20:00:00.000Z'); // 2027-01-02 01:30 IST

describe('reportRange', () => {
  it('defaults to inclusive 7-day range ending today in IST', () => {
    expect(REPORT_DEFAULT_DAYS).toBe(7);
    expect(REPORT_MAX_DAYS).toBe(90);
    expect(getTodayIstDate(NOW)).toBe('2027-01-02');
    expect(getDefaultReportRange(NOW)).toEqual({ start: '2026-12-27', end: '2027-01-02' });
  });

  it('swaps inverted ranges', () => {
    expect(resolveReportRange({ start: '2026-12-31', end: '2026-12-20' }, NOW)).toEqual({
      start: '2026-12-20',
      end: '2026-12-31',
    });
  });

  it('falls back to default for malformed, future-ended or >90 day ranges', () => {
    const def = getDefaultReportRange(NOW);
    expect(resolveReportRange({ start: '2026-02-30', end: '2026-03-01' }, NOW)).toEqual(def);
    expect(resolveReportRange({ start: '2026-12-31', end: '2027-01-03' }, NOW)).toEqual(def);
    expect(resolveReportRange({ start: '2026-10-01', end: '2027-01-02' }, NOW)).toEqual(def);
    expect(resolveReportRange({}, NOW)).toEqual(def);
    expect(resolveReportRange({ start: '2027-01-02', end: '2027-01-02' }, NOW)).toEqual({
      start: '2027-01-02',
      end: '2027-01-02',
    });
  });

  it('accepts exactly 90 inclusive days', () => {
    expect(
      resolveReportRange({ start: '2026-10-05', end: '2027-01-02' }, NOW),
    ).toEqual({ start: '2026-10-05', end: '2027-01-02' });
    expect(
      resolveReportRange({ start: '2026-10-04', end: '2027-01-02' }, NOW),
    ).toEqual(getDefaultReportRange(NOW));
  });

  it('computes IST day bounds in UTC', () => {
    expect(getIstDayBoundsUtc('2027-01-01', '2027-01-01')).toEqual({
      startIso: '2026-12-31T18:30:00.000Z',
      endExclusiveIso: '2027-01-01T18:30:00.000Z',
    });
    expect(() => getIstDayBoundsUtc('bad', '2027-01-01')).toThrow();
  });

  it('enumerates inclusive IST dates and formats headings', () => {
    expect(enumerateReportDates('2027-01-01', '2027-01-03')).toEqual([
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
    expect(enumerateReportDates('2027-01-03', '2027-01-01')).toEqual([]);
    expect(formatReportRangeHeading('bad', '2027-01-01')).toBe('');
    expect(formatReportRangeHeading('2027-01-01', '2027-01-01')).toContain('2027');
    expect(formatReportRangeHeading('2027-01-01', '2027-01-02')).toContain('–');
  });

  it('converts between date strings and IST-midnight Dates', () => {
    const date = istDateStringToDate('2027-01-01');
    expect(date?.toISOString()).toBe('2026-12-31T18:30:00.000Z');
    expect(istDateStringToDate('nope')).toBeUndefined();
    expect(dateToIstDateString(date!)).toBe('2027-01-01');
    expect(dateToIstDateString(new Date('invalid'))).toBe('');
  });
});
