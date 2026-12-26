import { describe, it, expect, vi, afterEach } from 'vitest';
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { formatWebVital, handleWebVital, TRACKED_WEB_VITALS, WebVitals, type WebVitalMetric } from '@/app/web-vitals';
import { markNavClick } from '@/lib/perf';

const navMock = vi.hoisted(() => ({
  pathname: '/admin/orders',
  report: null as ((metric: unknown) => void) | null,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navMock.pathname,
}));

vi.mock('next/web-vitals', () => ({
  useReportWebVitals: (callback: (metric: unknown) => void) => {
    navMock.report = callback;
  },
}));

/**
 * The jsdom project test environment exposes a minimal `performance` without
 * the User Timing API; the component's navigation effect needs it.
 */
function createPerformanceStub() {
  let now = 1000;
  type Entry = {
    name: string;
    entryType: 'mark' | 'measure';
    startTime: number;
    duration: number;
  };
  const entries: Entry[] = [];
  const clearByType = (entryType: Entry['entryType'], name?: string) => {
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i].entryType === entryType && (!name || entries[i].name === name)) {
        entries.splice(i, 1);
      }
    }
  };
  return {
    now: () => {
      now += 5;
      return now;
    },
    mark: (name: string) => {
      entries.push({ name, entryType: 'mark', startTime: now, duration: 0 });
    },
    clearMarks: (name?: string) => clearByType('mark', name),
    measure: (name: string, startMark?: string) => {
      now += 10;
      const startEntry = startMark
        ? [...entries].reverse().find((entry) => entry.entryType === 'mark' && entry.name === startMark)
        : undefined;
      const start = startEntry ? startEntry.startTime : 0;
      entries.push({
        name,
        entryType: 'measure',
        startTime: start,
        duration: Math.max(0, now - start),
      });
    },
    clearMeasures: (name?: string) => clearByType('measure', name),
    getEntriesByName: (name: string) => entries.filter((entry) => entry.name === name),
  };
}

describe('WebVitals Telemetry (Step 0)', () => {
  it('covers core web vitals LCP, INP, CLS, FCP, TTFB', () => {
    expect(TRACKED_WEB_VITALS).toContain('LCP');
    expect(TRACKED_WEB_VITALS).toContain('INP');
    expect(TRACKED_WEB_VITALS).toContain('CLS');
    expect(TRACKED_WEB_VITALS).toContain('FCP');
    expect(TRACKED_WEB_VITALS).toContain('TTFB');
  });

  it('formats millisecond metrics correctly with ratings', () => {
    const lcpMetric: WebVitalMetric = {
      id: 'v1-12345',
      name: 'LCP',
      value: 1245.6,
      rating: 'good',
      delta: 1245.6,
      navigationType: 'navigate',
    };

    expect(formatWebVital(lcpMetric)).toBe('[web-vitals] LCP: 1246ms (good)');
  });

  it('formats unitless CLS metric with 3 decimal precision', () => {
    const clsMetric: WebVitalMetric = {
      id: 'v1-67890',
      name: 'CLS',
      value: 0.0423,
      rating: 'good',
      delta: 0.0423,
      navigationType: 'navigate',
    };

    expect(formatWebVital(clsMetric)).toBe('[web-vitals] CLS: 0.042 (good)');
  });

  it('logs payload shape to console correctly', () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const metric: WebVitalMetric = {
      id: 'v1-999',
      name: 'TTFB',
      value: 120.3,
      rating: 'good',
      delta: 120.3,
    };

    handleWebVital(metric);

    expect(consoleSpy).toHaveBeenCalledWith('[web-vitals] TTFB: 120ms (good)');
    consoleSpy.mockRestore();
  });

  describe('diagnostic reporting', () => {
    afterEach(() => {
      cleanup();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('reports a sampled PII-free web-vital payload for the current route via beacon', () => {
      vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
      const beacon = vi.fn(() => true);
      vi.stubGlobal('navigator', { sendBeacon: beacon });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const metric: WebVitalMetric = {
        id: 'v1-123',
        name: 'TTFB',
        value: 120.3,
        rating: 'good',
        delta: 120.3,
        navigationType: 'reload',
      };

      handleWebVital(metric, '/track/9876543210?phone=9876543210&token=secret');

      expect(logSpy).toHaveBeenCalledWith('[web-vitals] TTFB: 120ms (good)');
      expect(beacon).toHaveBeenCalledTimes(1);
      expect(beacon.mock.calls[0][0]).toBe('/api/metric');
      const body = beacon.mock.calls[0][1] as string;
      expect(body).not.toContain('9876543210');
      expect(body).not.toContain('secret');
      expect(JSON.parse(body)).toEqual({
        route: '/track/[phone]',
        metric: 'TTFB',
        value: 120.3,
        rating: 'good',
        navigationType: 'reload',
        viewport: 'desktop',
      });
    });

    it('normalizes tenant-scoped routes without leaking the slug or query', () => {
      vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
      const beacon = vi.fn(() => true);
      vi.stubGlobal('navigator', { sendBeacon: beacon });
      vi.spyOn(console, 'log').mockImplementation(() => {});

      handleWebVital(
        {
          id: 'tenant-1',
          name: 'LCP',
          value: 800,
          rating: 'good',
          delta: 800,
          navigationType: 'navigate',
        },
        '/secret-bistro/admin/orders?q=9876543210',
      );

      expect(beacon).toHaveBeenCalledTimes(1);
      const body = beacon.mock.calls[0][1] as string;
      expect(body).not.toContain('secret-bistro');
      expect(body).not.toContain('9876543210');
      expect(JSON.parse(body)).toMatchObject({
        route: '/[tenant]/admin/orders',
        metric: 'LCP',
      });
    });

    it('reports web vitals from the mounted component with the current pathname', () => {
      vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
      const beacon = vi.fn(() => true);
      vi.stubGlobal('navigator', { sendBeacon: beacon });
      vi.spyOn(console, 'log').mockImplementation(() => {});
      navMock.pathname = '/admin/orders';

      render(createElement(WebVitals));
      expect(navMock.report).not.toBeNull();
      navMock.report!({
        id: 'mounted-1',
        name: 'LCP',
        value: 1245.6,
        rating: 'good',
        delta: 1245.6,
        navigationType: 'navigate',
      });

      expect(beacon).toHaveBeenCalledTimes(1);
      expect(JSON.parse(beacon.mock.calls[0][1] as string)).toEqual({
        route: '/admin/orders',
        metric: 'LCP',
        value: 1245.6,
        rating: 'good',
        navigationType: 'navigate',
        viewport: 'desktop',
      });
    });

    it('reports a nav transition when the mounted component pathname changes', () => {
      vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
      const beacon = vi.fn(() => true);
      vi.stubGlobal('navigator', { sendBeacon: beacon });
      vi.stubGlobal('performance', createPerformanceStub());
      vi.spyOn(console, 'log').mockImplementation(() => {});
      navMock.pathname = '/admin/orders';

      const { rerender } = render(createElement(WebVitals));
      expect(beacon).not.toHaveBeenCalled();

      markNavClick('/admin/menu');
      navMock.pathname = '/admin/menu';
      rerender(createElement(WebVitals));

      expect(beacon).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(beacon.mock.calls[0][1] as string);
      expect(payload).toMatchObject({
        route: '/admin/menu',
        metric: 'NAV_TRANSITION',
        navigationType: 'navigate',
        viewport: 'desktop',
      });
      expect(typeof payload.value).toBe('number');
    });
  });
});

