// @vitest-environment node
/**
 * VC-6.2 â€” off-platform deployments must not collapse every client into one
 * attacker-controlled (or shared) bucket, and the misconfiguration must be
 * visible at startup/health instead of failing silently.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/razorpayCredentials', () => ({
  getDeploymentTenantId: vi.fn().mockResolvedValue('tenant-1'),
  resolveRazorpayCredentials: vi.fn().mockResolvedValue({ webhookSecret: 'whsec_test' }),
}));
vi.mock('@/lib/webhookEventLedger', () => ({
  claimWebhookEvent: vi.fn().mockResolvedValue('claimed'),
}));
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: vi.fn(), rpc: vi.fn() } }));

import { getClientIp, getClientIpConfigStatus } from '@/lib/clientIp';
import { GET as health } from '@/app/api/health/route';
import { POST as webhookPost } from '@/app/api/webhook/razorpay/route';

function fakeRequest(ip: string, forwardedFor: string) {
  return {
    headers: new Headers({ 'x-real-ip': ip, 'x-forwarded-for': forwardedFor }),
    text: async () => '{}',
  } as unknown as import('next/server').NextRequest;
}

describe('VC-6.2 trusted client IP configuration', () => {
  const ORIGINAL = { ...process.env };

  beforeEach(() => {
    process.env = { ...ORIGINAL };
    vi.stubEnv('NODE_ENV', 'production');
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    delete process.env.TRUST_PROXY;
    process.env.CRON_SECRET = 'cron-secret';
  });

  afterEach(() => {
    process.env = { ...ORIGINAL };
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('flags off-Vercel production without TRUST_PROXY as degraded with actionable guidance', () => {
    const status = getClientIpConfigStatus();
    expect(status.trusted).toBe(false);
    expect(status.degraded).toBe(true);
    expect(status.reason ?? '').toMatch(/TRUST_PROXY/);
  });

  it('health reports the IP-bucket misconfiguration and returns 503', async () => {
    const res = await health();
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.status).toBe('degraded');
    expect(body.checks.ipBuckets.degraded).toBe(true);
    expect(body.checks.ipBuckets.reason ?? '').toMatch(/TRUST_PROXY/);
  });

  it('startup register() raises an actionable alert for the misconfiguration', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { register } = await import('@/instrumentation');
    await register();
    expect(errSpy.mock.calls.flat().join(' ')).toMatch(/TRUST_PROXY/);
  });

  it('TRUST_PROXY=1 trusts the platform header and ignores spoofed x-forwarded-for', () => {
    process.env.TRUST_PROXY = '1';
    expect(getClientIpConfigStatus()).toMatchObject({ trusted: true, degraded: false });

    const first = getClientIp(fakeRequest('203.0.113.5', '6.6.6.6').headers);
    const spoofed = getClientIp(fakeRequest('203.0.113.5', '9.9.9.9').headers);
    const other = getClientIp(fakeRequest('198.51.100.7', '9.9.9.9').headers);
    expect(first).toBe('203.0.113.5');
    expect(spoofed).toBe(first);
    expect(other).not.toBe(first);
  });

  it('caps a trusted client on its own bucket even when x-forwarded-for rotates (31 webhook calls)', async () => {
    process.env.TRUST_PROXY = '1';
    const ip = '203.0.113.88';
    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) {
      const res = await webhookPost(fakeRequest(ip, `10.0.0.${i}`));
      statuses.push(res.status);
    }
    // Calls 1..30 pass the limiter (and stop at the missing signature); the
    // 31st is refused before any credentials/DB work.
    expect(statuses.slice(0, 30).every((s) => s !== 429)).toBe(true);
    expect(statuses[30]).toBe(429);

    const otherRes = await webhookPost(fakeRequest('198.51.100.99', '10.0.0.1'));
    expect(otherRes.status).not.toBe(429);
  });

  it('marks the config trusted on Vercel without TRUST_PROXY', () => {
    process.env.VERCEL = '1';
    expect(getClientIpConfigStatus()).toMatchObject({ trusted: true, degraded: false });
  });
});

