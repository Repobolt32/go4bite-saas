// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { markNavClick, measureNavTransition } from '@/lib/perf';

describe('perf navigation timing', () => {
  beforeEach(() => {
    performance.clearMarks();
    performance.clearMeasures();
  });

  it('marks nav click and measures elapsed time', () => {
    markNavClick('/admin/orders');
    expect(performance.getEntriesByName('nav-click:/admin/orders').length).toBe(1);
    expect(performance.getEntriesByName('nav-click').length).toBe(1);

    const duration = measureNavTransition('/admin/orders');
    expect(typeof duration).toBe('number');
    expect(duration).toBeGreaterThanOrEqual(0);

    // Cleans up marks
    expect(performance.getEntriesByName('nav-click:/admin/orders').length).toBe(0);
  });

  it('returns null when no mark exists', () => {
    const duration = measureNavTransition('/unknown');
    expect(duration).toBeNull();
  });

  it('handles fallback to generic nav-click if specific destination mark missing', () => {
    markNavClick();
    expect(performance.getEntriesByName('nav-click').length).toBe(1);

    const duration = measureNavTransition('/admin/menu');
    expect(typeof duration).toBe('number');
    expect(duration).toBeGreaterThanOrEqual(0);
  });
});

