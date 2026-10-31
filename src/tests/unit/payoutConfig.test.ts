import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const src = readFileSync(join(process.cwd(), 'src/lib/payout.ts'), 'utf8');

describe('payout weekday is env-driven (Spec Part C)', () => {
  it('reads the weekday from the env var', () => {
    expect(src).toMatch(/process\.env\.NEXT_PUBLIC_PAYOUT_WEEKDAY/);
  });
  it('formats in IST', () => {
    expect(src).toMatch(/Intl\.DateTimeFormat/);
    expect(src).toMatch(/Asia\/Kolkata/);
  });
  it('does not branch on a hardcoded weekday other than the Thursday default', () => {
    // The only numeric weekday literal allowed is the fallback default (4).
    const numericWeekdays = src.match(/===\s*[0-6]\b/g) ?? [];
    expect(numericWeekdays).toEqual([]);
  });
});
