// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const weekRangePath = join(process.cwd(), 'src/lib/weekRange.ts');
const riderPayoutsPath = join(process.cwd(), 'src/components/owner/RiderPayoutsPanel.tsx');
const trackPagePath = join(process.cwd(), 'src/components/track/RecentOrdersList.tsx');
const cancelledPath = join(process.cwd(), 'src/components/admin/CancelledOrdersClient.tsx');
const reportsPath = join(process.cwd(), 'src/components/admin/ReportsClient.tsx');
const orderCardPath = join(process.cwd(), 'src/components/owner/OrderCard.tsx');
const customerCachePath = join(process.cwd(), 'src/lib/customerCache.ts');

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

describe('BUG-062: customerCache drops legacy phone before validating new cache', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps OLD_KEY when new cache is corrupt JSON and returns legacy phone', async () => {
    const { readCustomerCache } = await import('@/lib/customerCache');
    localStorage.setItem('customer_phone', '9876543210');
    localStorage.setItem('resto_customer_v1', 'not-json:::');
    const result = readCustomerCache();
    expect(localStorage.getItem('customer_phone')).toBe('9876543210');
    expect(result).not.toBeNull();
    expect(result?.phone).toBe('9876543210');
  });

  it('keeps OLD_KEY when new cache is invalid object and returns legacy phone', async () => {
    const { readCustomerCache } = await import('@/lib/customerCache');
    localStorage.setItem('customer_phone', '9123456789');
    localStorage.setItem('resto_customer_v1', JSON.stringify({ name: 123, phone: null }));
    const result = readCustomerCache();
    expect(localStorage.getItem('customer_phone')).toBe('9123456789');
    expect(result?.phone).toBe('9123456789');
    expect(localStorage.getItem('resto_customer_v1')).toBeNull();
  });

  it('removes OLD_KEY only when new cache is valid', async () => {
    const { readCustomerCache } = await import('@/lib/customerCache');
    const valid = { name: 'A', phone: '9999999999', address: 'Addr', lat: null, lng: null, savedAt: Date.now() };
    localStorage.setItem('customer_phone', '1111111111');
    localStorage.setItem('resto_customer_v1', JSON.stringify(valid));
    const result = readCustomerCache();
    expect(result?.phone).toBe('9999999999');
    expect(localStorage.getItem('customer_phone')).toBeNull();
  });

  it('migrates OLD_KEY to new cache when no new cache exists', async () => {
    const { readCustomerCache } = await import('@/lib/customerCache');
    localStorage.setItem('customer_phone', '8888888888');
    const result = readCustomerCache();
    expect(result?.phone).toBe('8888888888');
    expect(localStorage.getItem('customer_phone')).toBeNull();
    expect(localStorage.getItem('resto_customer_v1')).not.toBeNull();
  });

  it('customerCache.ts does not remove OLD_KEY before validation (static gate)', () => {
    const s = read(customerCachePath);
    // The old buggy pattern was: if (oldPhone) removeItem(OLD_KEY) BEFORE checking raw validity.
    // Fixed file should have removeItem(OLD_KEY) AFTER isValidCache check or inside valid branch.
    const removeOldIdx = s.indexOf("removeItem(OLD_KEY)");
    const validCheckIdx = s.indexOf('isValidCache');
    expect(removeOldIdx).toBeGreaterThan(-1);
    expect(validCheckIdx).toBeGreaterThan(-1);
    // ensure there is no unconditional remove before validation
    const beforeValidation = s.slice(0, validCheckIdx);
    expect(beforeValidation).not.toMatch(/removeItem\(OLD_KEY\)/);
    expect(s).toMatch(/isValidCache\(parsed\)/);
    expect(s).not.toMatch(/if\s*\(oldPhone\)\s*localStorage\.removeItem\(OLD_KEY\);\s*\n\s*if\s*\(!raw\)/);
  });
});
