export function getCurrentWeekRange(now?: Date): { weekStart: string; weekEnd: string } {
  const base = now ?? new Date();
  const indiaTime = new Date(base.getTime() + 5.5 * 60 * 60 * 1000);
  const dayOfWeek = indiaTime.getUTCDay();
  const daysSinceMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const monday = new Date(indiaTime);
  monday.setUTCDate(monday.getUTCDate() - daysSinceMonday);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);

  const fmt = (d: Date) => d.toISOString().split('T')[0];
  return { weekStart: fmt(monday), weekEnd: fmt(sunday) };
}

export function formatDateOnly(value: string | null | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }).format(d);
}

export function formatReportDate(dateStr: string | null | undefined): string {
  if (!dateStr) return '';
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' }).format(d);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isMondayDate(dateStr: string): boolean {
  if (!DATE_RE.test(dateStr)) return false;
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay() === 1;
}

export function getCurrentMonthRange(now?: Date): {
  monthStart: string;
  monthEnd: string;
  monthStartIso: string;
} {
  const base = now ?? new Date();
  const indiaTime = new Date(base.getTime() + 5.5 * 60 * 60 * 1000);
  const year = indiaTime.getUTCFullYear();
  const month = indiaTime.getUTCMonth();
  const start = new Date(Date.UTC(year, month, 1));
  const end = new Date(Date.UTC(year, month + 1, 0));

  const fmt = (d: Date) => d.toISOString().split('T')[0];
  const monthStart = fmt(start);

  return {
    monthStart,
    monthEnd: fmt(end),
    monthStartIso: new Date(`${monthStart}T00:00:00+05:30`).toISOString(),
  };
}

