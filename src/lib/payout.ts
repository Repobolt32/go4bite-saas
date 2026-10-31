// Rider "Next payout" weekday is display-only (Spec Part C). No payout engine,
// no ledger. Weekday is env-driven; default Thursday (Zomato precedent).
export const WEEKDAY_NAMES = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
] as const;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function parsePayoutWeekday(raw: string | undefined): number {
  if (!raw) return 4;
  const v = raw.trim().toLowerCase();
  const byName = WEEKDAY_NAMES.findIndex((n) => n.toLowerCase() === v);
  if (byName >= 0) return byName;
  const n = Number(v);
  if (Number.isInteger(n) && n >= 0 && n <= 6) return n;
  return 4;
}

export function getPayoutWeekday(): number {
  return parsePayoutWeekday(process.env.NEXT_PUBLIC_PAYOUT_WEEKDAY);
}

export function getNextPayoutDate(weekday: number, now?: Date): string {
  const base = now ?? new Date();
  const indiaTime = new Date(base.getTime() + IST_OFFSET_MS);
  const current = indiaTime.getUTCDay();
  let delta = (weekday - current + 7) % 7;
  if (!delta) delta = 7; // strictly future
  const target = new Date(indiaTime);
  target.setUTCDate(target.getUTCDate() + delta);
  return target.toISOString().split('T')[0];
}

export function formatPayoutDate(dateStr: string): string {
  if (!dateStr) return '';
  const d = new Date(`${dateStr}T00:00:00+05:30`);
  if (isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'short',
  }).format(d);
}
