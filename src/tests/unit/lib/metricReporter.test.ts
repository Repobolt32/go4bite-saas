// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  DEFAULT_METRIC_SAMPLE_RATE,
  METRIC_ENDPOINT,
  parseSampleRate,
  sanitizeRoute,
  shouldSample,
} from '@/lib/metrics';
import {
  getViewportBucket,
  rateNavTransition,
  reportMetric,
  type MetricReportInput,
} from '@/lib/metricReporter';

const SAMPLE_INPUT: MetricReportInput = {
  route: '/admin/orders',
  metric: 'LCP',
  value: 1245.6,
  rating: 'good',
  navigationType: 'navigate',
};

const originalInnerWidth = window.innerWidth;

function setInnerWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
}

function beaconPayload(beacon: ReturnType<typeof vi.fn>): unknown {
  const raw = beacon.mock.calls[0][1];
  expect(typeof raw).toBe('string');
  return JSON.parse(raw as string);
}

describe('metric sampling configuration', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    setInnerWidth(originalInnerWidth);
  });

  it('parses a configurable 0..1 sample rate with a bounded default', () => {
    expect(DEFAULT_METRIC_SAMPLE_RATE).toBeGreaterThan(0);
    expect(DEFAULT_METRIC_SAMPLE_RATE).toBeLessThanOrEqual(1);
    expect(parseSampleRate(undefined)).toBe(DEFAULT_METRIC_SAMPLE_RATE);
    expect(parseSampleRate('')).toBe(DEFAULT_METRIC_SAMPLE_RATE);
    expect(parseSampleRate('0')).toBe(0);
    expect(parseSampleRate('0.35')).toBe(0.35);
    expect(parseSampleRate('1')).toBe(1);
    expect(parseSampleRate('not-a-number')).toBe(DEFAULT_METRIC_SAMPLE_RATE);
    expect(parseSampleRate('-0.2')).toBe(DEFAULT_METRIC_SAMPLE_RATE);
    expect(parseSampleRate('1.2')).toBe(DEFAULT_METRIC_SAMPLE_RATE);
  });

  it('makes deterministic sampling decisions per key and honors rate bounds', () => {
    expect(shouldSample('anything', 0)).toBe(false);
    expect(shouldSample('anything', 1)).toBe(true);

    const decisions = Array.from({ length: 40 }, (_, index) =>
      shouldSample(`stable-key-${index}`, 0.5),
    );
    expect(decisions.some((sampled) => sampled)).toBe(true);
    expect(decisions.some((sampled) => !sampled)).toBe(true);
    expect(
      Array.from({ length: 40 }, (_, index) => shouldSample(`stable-key-${index}`, 0.5)),
    ).toEqual(decisions);
  });

  it.each([
    ['/admin/orders', '/admin/orders'],
    ['/admin/orders/', '/admin/orders'],
    ['/checkout?phone=9876543210&token=secret#frag', '/checkout'],
    ['/track/9876543210', '/track/[phone]'],
    ['/track/9876543210?phone=9876543210', '/track/[phone]'],
    ['/track/order/ORDER-123?t=secret', '/track/order/[id]'],
    ['/t/token-123', '/t/[token]'],
    ['/rider/dashboard', '/rider/dashboard'],
    // Multi-tenant: the first segment is the tenant slug unless reserved.
    ['/demo/admin/orders', '/[tenant]/admin/orders'],
    ['/demo/admin/orders/?q=phone', '/[tenant]/admin/orders'],
    ['/demo', '/[tenant]'],
    ['/demo/', '/[tenant]'],
    ['/demo/checkout?phone=9876543210', '/[tenant]/checkout'],
    ['/demo/rider/dashboard', '/[tenant]/rider/dashboard'],
    ['/platform', '/platform'],
    ['/admin/orders/ORDER-123', '/admin/orders/[id]'],
  ])('sanitizes route %s to a PII-free template %s', (raw, expected) => {
    expect(sanitizeRoute(raw)).toBe(expected);
  });

  it('rejects routes that cannot be reduced to a safe template', () => {
    expect(sanitizeRoute('no-leading-slash')).toBeNull();
    expect(sanitizeRoute('/admin/user@example.com')).toBeNull();
    expect(sanitizeRoute(`/${'a'.repeat(140)}`)).toBeNull();
  });
});

describe('metricReporter', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setInnerWidth(originalInnerWidth);
  });

  it('prefers sendBeacon and sends only allowed PII-free fields to the same-origin endpoint', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    const beacon = vi.fn(() => true);
    const fetchMock = vi.fn();
    vi.stubGlobal('navigator', { sendBeacon: beacon });
    vi.stubGlobal('fetch', fetchMock);
    setInnerWidth(390);

    const withExtraPii = {
      ...SAMPLE_INPUT,
      route: '/track/9876543210?phone=9876543210&token=secret#frag',
      phone: '9876543210',
      email: 'owner@example.com',
    } as unknown as MetricReportInput;

    expect(reportMetric(withExtraPii)).toBe(true);

    expect(beacon).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(beacon.mock.calls[0][0]).toBe(METRIC_ENDPOINT);
    const body = beacon.mock.calls[0][1] as string;
    expect(body).not.toContain('9876543210');
    expect(body).not.toContain('secret');
    expect(body).not.toContain('owner@example.com');
    expect(beaconPayload(beacon)).toEqual({
      route: '/track/[phone]',
      metric: 'LCP',
      value: 1245.6,
      rating: 'good',
      navigationType: 'navigate',
      viewport: 'mobile',
    });
    expect(Object.keys(beaconPayload(beacon) as object).sort()).toEqual([
      'metric',
      'navigationType',
      'rating',
      'route',
      'value',
      'viewport',
    ]);
  });

  it('normalizes tenant-scoped routes before sending', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    const beacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon: beacon });

    expect(
      reportMetric(
        { ...SAMPLE_INPUT, route: '/demo/admin/orders?q=9876543210' },
        'tenant-key',
      ),
    ).toBe(true);
    expect(beaconPayload(beacon)).toMatchObject({
      route: '/[tenant]/admin/orders',
    });
  });

  it.each<[number, 'mobile' | 'tablet' | 'desktop']>([
    [375, 'mobile'],
    [768, 'tablet'],
    [1023, 'tablet'],
    [1024, 'desktop'],
    [1440, 'desktop'],
  ])('buckets viewport width %i as %s', (width, expected) => {
    setInnerWidth(width);
    expect(getViewportBucket()).toBe(expected);
  });

  it('falls back to keepalive fetch when sendBeacon declines the payload', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    const beacon = vi.fn(() => false);
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('navigator', { sendBeacon: beacon });
    vi.stubGlobal('fetch', fetchMock);

    expect(reportMetric({ ...SAMPLE_INPUT, route: '/checkout?phone=999' }, 'fetch-key')).toBe(true);

    expect(beacon).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(METRIC_ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.keepalive).toBe(true);
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(String(init.body))).toEqual({
      route: '/checkout',
      metric: 'LCP',
      value: 1245.6,
      rating: 'good',
      navigationType: 'navigate',
      viewport: 'desktop',
    });
  });

  it('falls back to keepalive fetch when sendBeacon throws', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('navigator', {
      sendBeacon: vi.fn(() => {
        throw new Error('beacon blocked');
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(() => reportMetric(SAMPLE_INPUT, 'throw-key')).not.toThrow();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
  });

  it('uses fetch when sendBeacon is unavailable', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('fetch', fetchMock);

    expect(reportMetric(SAMPLE_INPUT, 'no-beacon-key')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails silently when the endpoint is unavailable and schedules no retries', async () => {
    vi.useFakeTimers();
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    const fetchMock = vi.fn(() => Promise.reject(new Error('endpoint unavailable')));
    vi.stubGlobal('navigator', { sendBeacon: vi.fn(() => false) });
    vi.stubGlobal('fetch', fetchMock);

    expect(() => reportMetric(SAMPLE_INPUT, 'unavailable-key')).not.toThrow();
    await vi.runAllTimersAsync();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fails silently when fetch throws synchronously', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('fetch', vi.fn(() => {
      throw new Error('network stack down');
    }));

    expect(() => reportMetric(SAMPLE_INPUT, 'sync-fail-key')).not.toThrow();
  });

  it('honors sample rate 0 by reporting nothing', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '0');
    const beacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon: beacon });

    expect(reportMetric(SAMPLE_INPUT, 'skip-key')).toBe(false);
    expect(beacon).not.toHaveBeenCalled();
  });

  it('uses the configured sample rate and deterministic key decisions', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '0.5');
    const beacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon: beacon });

    const expected = shouldSample('deterministic-key', 0.5);
    expect(reportMetric(SAMPLE_INPUT, 'deterministic-key')).toBe(expected);
    expect(beacon).toHaveBeenCalledTimes(expected ? 1 : 0);
  });

  it('drops invalid samples before any network call', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    const beacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon: beacon });

    expect(reportMetric({ ...SAMPLE_INPUT, metric: 'NOT_A_METRIC' }, 'bad-metric')).toBe(false);
    expect(reportMetric({ ...SAMPLE_INPUT, rating: 'bogus' }, 'bad-rating')).toBe(false);
    expect(reportMetric({ ...SAMPLE_INPUT, value: -1 }, 'bad-value')).toBe(false);
    expect(reportMetric({ ...SAMPLE_INPUT, route: 'no-leading-slash' }, 'bad-route')).toBe(false);
    expect(beacon).not.toHaveBeenCalled();
  });

  it('rates nav transitions into good / needs-improvement / poor', () => {
    expect(rateNavTransition(0)).toBe('good');
    expect(rateNavTransition(1000)).toBe('good');
    expect(rateNavTransition(1001)).toBe('needs-improvement');
    expect(rateNavTransition(3000)).toBe('needs-improvement');
    expect(rateNavTransition(3001)).toBe('poor');
  });

  it('normalizes unknown navigation types to navigate without dropping the sample', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE', '1');
    const beacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon: beacon });

    expect(
      reportMetric({ ...SAMPLE_INPUT, navigationType: 'future-type' }, 'nav-type-key'),
    ).toBe(true);
    expect((beaconPayload(beacon) as { navigationType: string }).navigationType).toBe('navigate');
  });
});
