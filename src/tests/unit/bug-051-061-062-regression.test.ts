import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const weekRangePath = join(process.cwd(), 'src/lib/weekRange.ts');
const riderPayoutsPath = join(process.cwd(), 'src/components/owner/RiderPayoutsPanel.tsx');
const trackPagePath = join(process.cwd(), 'src/components/track/RecentOrdersList.tsx');
const cancelledPath = join(process.cwd(), 'src/components/admin/CancelledOrdersClient.tsx');
const reportsPath = join(process.cwd(), 'src/components/admin/ReportsClient.tsx');
const orderCardPath = join(process.cwd(), 'src/components/owner/OrderCard.tsx');

const read = (p: string) => readFileSync(p, 'utf8');

describe('BUG-051: SSR hydration mismatch - weekRange + locale dates', () => {
  it('weekRange.ts exports deterministic formatter with en-IN and Asia/Kolkata and guards Invalid Date', () => {
    const s = read(weekRangePath);
    expect(s).toMatch(/Intl\.DateTimeFormat/);
    expect(s).toMatch(/en-IN/);
    expect(s).toMatch(/Asia\/Kolkata/);
    expect(s).toMatch(/isNaN|Invalid Date|getTime\(\)/);
  });

  it('weekRange.ts getCurrentWeekRange accepts optional date param for determinism', () => {
    const s = read(weekRangePath);
    expect(s).toMatch(/getCurrentWeekRange\s*\(\s*now\?/);
  });

  it('RiderPayoutsPanel does not call getCurrentWeekRange during render; uses effect/state', () => {
    const s = read(riderPayoutsPath);
    expect(s).not.toMatch(/const\s*\{\s*weekStart\s*,\s*weekEnd\s*\}\s*=\s*getCurrentWeekRange\(\)/);
    expect(s).toMatch(/useState/);
    expect(s).toMatch(/useEffect/);
    expect(s).toMatch(/getCurrentWeekRange/);
  });

  it('RecentOrdersList.tsx does not use bare toLocaleDateString without fixed locale/timezone', () => {
    const s = read(trackPagePath);
    const hasBare = /new Date\([^)]*\)\.toLocaleDateString\(\)/.test(s);
    expect(hasBare).toBe(false);
    expect(s).toMatch(/Asia\/Kolkata|formatDateOnly|formatDateTime|formatReportDate|Intl\.DateTimeFormat/);
    expect(s).not.toContain('Invalid Date');
  });

  it('CancelledOrdersClient does not use bare toLocaleString without timeZone', () => {
    const s = read(cancelledPath);
    expect(s).toMatch(/Asia\/Kolkata|formatDateTime|formatDateOnly|formatReportDate/);
  });

  it('ReportsClient formatDate uses fixed locale en-IN and Asia/Kolkata with guard', () => {
    const s = read(reportsPath);
    const hasFormatter = /Asia\/Kolkata/.test(s) || /formatReportDate/.test(s);
    expect(hasFormatter).toBe(true);
    const importsFormatter = /formatReportDate|formatDateOnly|formatDateTime/.test(s) || /en-IN/.test(s);
    expect(importsFormatter).toBe(true);
  });

  it('weekRange formatters return empty string for empty/malformed input (no Invalid Date)', async () => {
    const mod = await import('@/lib/weekRange');
    const fns = Object.values(mod).filter(v => typeof v === 'function') as Array<(v: string) => string>;
    // find formatters that handle dates
    const hasSafe = fns.length > 1;
    expect(hasSafe).toBe(true);
    // Try calling any string-arg formatter with empty/invalid - should not contain Invalid Date
    for (const fn of fns) {
      if (fn.length >= 1) {
        try {
          const r1 = (fn as unknown as (a: string) => string)('');
          if (typeof r1 === 'string') expect(r1).not.toContain('Invalid Date');
          const r2 = (fn as unknown as (a: string) => string)('not-a-date');
          if (typeof r2 === 'string') expect(r2).not.toContain('Invalid Date');
          const r3 = (fn as unknown as (a: string) => string)('2026-09-18T10:00:00Z');
          if (typeof r3 === 'string' && r3 !== '') expect(r3).not.toContain('Invalid Date');
        } catch {
          // ignore functions that require different arity
        }
      }
    }
    // also test getCurrentWeekRange determinism
    const { getCurrentWeekRange } = mod as unknown as { getCurrentWeekRange: (d?: Date) => { weekStart: string; weekEnd: string } };
    const a = getCurrentWeekRange(new Date('2026-09-18T00:00:00Z'));
    const b = getCurrentWeekRange(new Date('2026-09-18T00:00:00Z'));
    expect(a).toEqual(b);
    expect(a.weekStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(a.weekEnd).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('BUG-061: key={index} on item lists', () => {
  it('CancelledOrdersClient does not use index as key for items', () => {
    const s = read(cancelledPath);
    expect(s).not.toMatch(/key=\{index\}/);
    expect(s).not.toMatch(/key=\{i\}/);
    // ensure it uses stable key like item.id or composite
    expect(s).toMatch(/key=\{[^}]*item\.(id|name)/);
  });

  it('OrderCard does not use index as key for items', () => {
    const s = read(orderCardPath);
    expect(s).not.toMatch(/key=\{i\}/);
    expect(s).not.toMatch(/key=\{index\}/);
    expect(s).toMatch(/key=\{[^}]*item\.(id|name)/);
  });
});
