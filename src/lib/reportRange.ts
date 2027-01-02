export const REPORT_MAX_DAYS = 90;
export const REPORT_DEFAULT_DAYS = 7;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseCalendarDateUtcMs(dateStr: string): number | null {
  const match = DATE_RE.exec(dateStr);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const dt = new Date(utcMs);
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
}

function formatUtcMsAsDate(utcMs: number): string {
  return new Date(utcMs).toISOString().slice(0, 10);
}

/**
 * Returns the IST (UTC+5:30) calendar date (YYYY-MM-DD) for the given instant.
 */
export function getTodayIstDate(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return ist.toISOString().slice(0, 10);
}

/**
 * Returns the default inclusive 7-day report range ending today (IST).
 */
export function getDefaultReportRange(now: Date = new Date()): { start: string; end: string } {
  const end = getTodayIstDate(now);
  const endUtcMs = parseCalendarDateUtcMs(end)!;
  const start = formatUtcMsAsDate(endUtcMs - (REPORT_DEFAULT_DAYS - 1) * DAY_MS);
  return { start, end };
}

/**
 * Validates and normalizes a requested IST report range.
 * Inverted pairs are swapped; missing, malformed, future-ended, or >90-day
 * ranges fall back to the default 7-day range.
 */
export function resolveReportRange(
  input?: { start?: string; end?: string },
  now: Date = new Date(),
): { start: string; end: string } {
  if (!input?.start || !input?.end) {
    return getDefaultReportRange(now);
  }

  let startMs = parseCalendarDateUtcMs(input.start);
  let endMs = parseCalendarDateUtcMs(input.end);
  if (startMs === null || endMs === null) {
    return getDefaultReportRange(now);
  }

  let start = input.start;
  let end = input.end;
  if (startMs > endMs) {
    [start, end] = [end, start];
    [startMs, endMs] = [endMs, startMs];
  }

  const todayIst = getTodayIstDate(now);
  if (end > todayIst) {
    return getDefaultReportRange(now);
  }

  const inclusiveDays = Math.round((endMs - startMs) / DAY_MS) + 1;
  if (inclusiveDays > REPORT_MAX_DAYS) {
    return getDefaultReportRange(now);
  }

  return { start, end };
}

/**
 * Computes UTC ISO bounds for an inclusive IST calendar date range:
 * startIso is inclusive (>= start 00:00:00+05:30),
 * endExclusiveIso is exclusive (< (end + 1 day) 00:00:00+05:30).
 */
export function getIstDayBoundsUtc(
  start: string,
  end: string,
): { startIso: string; endExclusiveIso: string } {
  const endUtcMs = parseCalendarDateUtcMs(end);
  if (parseCalendarDateUtcMs(start) === null || endUtcMs === null) {
    throw new Error(`Invalid IST date range: ${start}..${end}`);
  }
  const nextDay = formatUtcMsAsDate(endUtcMs + DAY_MS);
  return {
    startIso: new Date(`${start}T00:00:00+05:30`).toISOString(),
    endExclusiveIso: new Date(`${nextDay}T00:00:00+05:30`).toISOString(),
  };
}

/**
 * Enumerates every IST calendar date in [start, end] in ascending order.
 */
export function enumerateReportDates(start: string, end: string): string[] {
  const startUtcMs = parseCalendarDateUtcMs(start);
  const endUtcMs = parseCalendarDateUtcMs(end);
  if (startUtcMs === null || endUtcMs === null || startUtcMs > endUtcMs) {
    return [];
  }
  const dates: string[] = [];
  for (let ms = startUtcMs; ms <= endUtcMs; ms += DAY_MS) {
    dates.push(formatUtcMsAsDate(ms));
  }
  return dates;
}

const rangeHeadingFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/**
 * Formats an IST date range heading in en-IN (Asia/Kolkata).
 * Returns a single date when start === end, or empty string if invalid.
 */
export function formatReportRangeHeading(start: string, end: string): string {
  if (parseCalendarDateUtcMs(start) === null || parseCalendarDateUtcMs(end) === null) {
    return '';
  }
  const startDate = new Date(`${start}T00:00:00+05:30`);
  const endDate = new Date(`${end}T00:00:00+05:30`);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return '';
  }
  const startLabel = rangeHeadingFormatter.format(startDate);
  if (start === end) {
    return startLabel;
  }
  const endLabel = rangeHeadingFormatter.format(endDate);
  return `${startLabel} \u2013 ${endLabel}`;
}

/**
 * Converts a validated IST calendar date string (YYYY-MM-DD) to a Date
 * anchored at IST midnight (00:00:00+05:30). Returns undefined if invalid.
 */
export function istDateStringToDate(dateStr: string): Date | undefined {
  if (parseCalendarDateUtcMs(dateStr) === null) {
    return undefined;
  }
  const date = new Date(`${dateStr}T00:00:00+05:30`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * Converts a Date instant to its IST calendar date string (YYYY-MM-DD).
 * Returns empty string for invalid Date instances.
 */
export function dateToIstDateString(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return getTodayIstDate(date);
}
