import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getClientIp } from '@/lib/clientIp';

function headersOf(map: Record<string, string>) {
  return { get: (name: string) => map[name.toLowerCase()] ?? null };
}

describe('getClientIp (BUG-008)', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('uses the edge-set x-real-ip on Vercel', () => {
    process.env.VERCEL = '1';
    const ip = getClientIp(
      headersOf({
        'x-real-ip': '203.0.113.9',
        'x-forwarded-for': '1.2.3.4, 5.6.7.8',
      })
    );
    expect(ip).toBe('203.0.113.9');
  });

  it('maps forged x-forwarded-for rotation to ONE conservative bucket (no x-real-ip, non-Vercel)', () => {
    const ips = new Set<string>();
    for (let i = 0; i < 50; i++) {
      ips.add(
        getClientIp(headersOf({ 'x-forwarded-for': `10.0.0.${i}, 192.168.1.1` }))
      );
    }
    expect(ips.size).toBe(1);
    expect(ips.has('untrusted')).toBe(true);
  });

  it('ignores x-forwarded-for even on Vercel when x-real-ip is absent', () => {
    process.env.VERCEL = '1';
    const ip = getClientIp(
      headersOf({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' })
    );
    expect(ip).toBe('untrusted');
  });

  it('falls back to the shared untrusted bucket when no trusted IP exists', () => {
    const ip = getClientIp(headersOf({}));
    expect(ip).toBe('untrusted');
  });

  it('non-Vercel with x-real-ip still maps to the untrusted bucket (header only trusted on the platform)', () => {
    const ip = getClientIp(headersOf({ 'x-real-ip': '203.0.113.9' }));
    expect(ip).toBe('untrusted');
  });

  it('HUNT-M01: trusts x-real-ip off-Vercel when TRUST_PROXY is enabled', () => {
    process.env.TRUST_PROXY = '1';
    const ip = getClientIp(headersOf({ 'x-real-ip': '203.0.113.9' }));
    expect(ip).toBe('203.0.113.9');
  });
});
