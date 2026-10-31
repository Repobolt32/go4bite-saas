// BUG-008: rate-limit keys must derive from the TRUSTED platform IP only.
// Vercel's edge sets `x-real-ip` (trusted); `x-forwarded-for` is client-
// controlled (leftmost entry spoofable) and is IGNORED everywhere. Off-platform
// (self-host/local), no forwarded header is trustworthy — every request maps to
// one conservative shared bucket instead of a per-attacker bucket.

const UNTRUSTED_BUCKET = 'untrusted';

function isOnVercel(): boolean {
  return process.env.VERCEL === '1' || typeof process.env.VERCEL_ENV === 'string';
}

function isProxyTrusted(): boolean {
  return process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
}

export interface ClientIpConfigStatus {
  trusted: boolean;
  degraded: boolean;
  reason?: string;
}

/**
 * VC-6.2: off-platform production with TRUST_PROXY unset silently collapses
 * every client into one bucket, which disables per-client throttling and lets
 * one attacker exhaust the shared budget. Surface it at startup and on
 * /api/health instead of failing quietly.
 */
export function getClientIpConfigStatus(): ClientIpConfigStatus {
  if (isOnVercel() || isProxyTrusted()) return { trusted: true, degraded: false };
  if (process.env.NODE_ENV === 'production') {
    return {
      trusted: false,
      degraded: true,
      reason:
        'Off-Vercel deployment with TRUST_PROXY unset: all clients share one rate-limit bucket. ' +
        'Set TRUST_PROXY=1 and have your reverse proxy overwrite x-real-ip or cf-connecting-ip.',
    };
  }
  return { trusted: false, degraded: false };
}

export function getClientIp(headers: { get(name: string): string | null }): string {
  if (isOnVercel() || isProxyTrusted()) {
    const realIp = headers.get('x-real-ip') || headers.get('cf-connecting-ip');
    if (realIp && realIp.trim()) return realIp.trim();
  }

  return UNTRUSTED_BUCKET;
}
