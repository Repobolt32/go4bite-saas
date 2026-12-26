// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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

describe('perf navigation diagnostic reporting', () => {
  beforeEach(() => {
    performance.clearMarks();
    performance.clearMeasures();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports a sampled PII-free nav-transition payload via beacon', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    const beacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon: beacon });

    markNavClick('/track/9876543210?phone=9876543210');
    const duration = measureNavTransition('/track/9876543210?phone=9876543210');

    expect(typeof duration).toBe('number');
    expect(beacon).toHaveBeenCalledTimes(1);
    expect(beacon.mock.calls[0][0]).toBe('/api/metric');
    const body = beacon.mock.calls[0][1] as string;
    expect(body).not.toContain('9876543210');
    expect(JSON.parse(body)).toEqual({
      route: '/track/[phone]',
      metric: 'NAV_TRANSITION',
      value: duration,
      rating: duration <= 1000 ? 'good' : duration <= 3000 ? 'needs-improvement' : 'poor',
      navigationType: 'navigate',
      viewport: 'desktop',
    });
  });

  it('normalizes a tenant-scoped navigation destination before reporting', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    const beacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon: beacon });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    markNavClick('/secret-bistro/admin/orders');
    const duration = measureNavTransition('/secret-bistro/admin/orders');

    expect(typeof duration).toBe('number');
    const body = beacon.mock.calls[0][1] as string;
    expect(body).not.toContain('secret-bistro');
    expect(JSON.parse(body)).toMatchObject({
      route: '/[tenant]/admin/orders',
      metric: 'NAV_TRANSITION',
    });
  });
});

