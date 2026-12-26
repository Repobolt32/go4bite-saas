import { describe, it, expect, vi, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/metric/route';
import { METRIC_ENDPOINT, type MetricPayload } from '@/lib/metrics';

const VALID_PAYLOAD: MetricPayload = {
  route: '/admin/orders',
  metric: 'LCP',
  value: 1245.6,
  rating: 'good',
  navigationType: 'navigate',
  viewport: 'desktop',
};

function post(body: unknown): NextRequest {
  return new NextRequest(`http://localhost${METRIC_ENDPOINT}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function loggedPayloads(logSpy: ReturnType<typeof vi.spyOn>): unknown[] {
  return logSpy.mock.calls.map((args) => {
    const line = String(args[0]);
    return JSON.parse(line.replace(/^\[metric\]\s*/, ''));
  });
}

describe('POST /api/metric', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('accepts a valid payload and logs only the normalized sample server-side', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const res = await POST(post(VALID_PAYLOAD));

    expect(res.status).toBe(204);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(loggedPayloads(logSpy)).toEqual([VALID_PAYLOAD]);
    expect(Object.keys(loggedPayloads(logSpy)[0] as object).sort()).toEqual([
      'metric',
      'navigationType',
      'rating',
      'route',
      'value',
      'viewport',
    ]);
  });

  it('accepts canonical dynamic route templates without leaking path params', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const payload: MetricPayload = {
      ...VALID_PAYLOAD,
      route: '/track/[phone]',
      metric: 'TTFB',
      value: 120.3,
      navigationType: 'reload',
      viewport: 'mobile',
    };

    const res = await POST(post(payload));

    expect(res.status).toBe(204);
    expect(loggedPayloads(logSpy)).toEqual([payload]);
  });

  it('accepts tenant-normalized canonical routes', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const tenantAdmin: MetricPayload = {
      ...VALID_PAYLOAD,
      route: '/[tenant]/admin/orders',
    };
    const tenantRoot: MetricPayload = {
      ...VALID_PAYLOAD,
      route: '/[tenant]',
      metric: 'FCP',
    };

    expect((await POST(post(tenantAdmin))).status).toBe(204);
    expect((await POST(post(tenantRoot))).status).toBe(204);
    expect(loggedPayloads(logSpy)).toEqual([tenantAdmin, tenantRoot]);
  });

  it.each<[string, unknown]>([
    ['non-JSON body', '{not json'],
    ['empty body', ''],
    ['array body', [VALID_PAYLOAD]],
    ['null body', null],
    ['missing field', { ...VALID_PAYLOAD, route: undefined }],
    ['extra PII field', { ...VALID_PAYLOAD, phone: '9876543210' }],
    ['query string in route', { ...VALID_PAYLOAD, route: '/admin/orders?phone=9876543210' }],
    ['hash in route', { ...VALID_PAYLOAD, route: '/admin/orders#frag' }],
    ['raw phone path', { ...VALID_PAYLOAD, route: '/track/9876543210' }],
    ['raw token path', { ...VALID_PAYLOAD, route: '/t/abc123' }],
    ['raw tenant path', { ...VALID_PAYLOAD, route: '/demo/admin/orders' }],
    ['unknown metric', { ...VALID_PAYLOAD, metric: 'PHONE_9876543210' }],
    ['unknown rating', { ...VALID_PAYLOAD, rating: '9876543210' }],
    ['unknown navigation type', { ...VALID_PAYLOAD, navigationType: '9876543210' }],
    ['precise viewport', { ...VALID_PAYLOAD, viewport: '375x812' }],
    ['negative value', { ...VALID_PAYLOAD, value: -1 }],
    ['non-numeric value', { ...VALID_PAYLOAD, value: '9876543210' }],
    [
      'non-finite value',
      JSON.stringify({ ...VALID_PAYLOAD, value: null }).replace('"value":null', '"value":1e309'),
    ],
    ['huge body', `${JSON.stringify(VALID_PAYLOAD)}${' '.repeat(2048)}`],
  ])('rejects malformed payloads: %s', async (_label, body) => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const res = await POST(post(body));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'Invalid metric payload',
    });
    expect(logSpy).not.toHaveBeenCalled();
  });
});
