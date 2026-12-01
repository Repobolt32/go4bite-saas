import { describe, it, expect, vi } from 'vitest';
import { formatWebVital, handleWebVital, TRACKED_WEB_VITALS, type WebVitalMetric } from '@/app/web-vitals';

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
});

